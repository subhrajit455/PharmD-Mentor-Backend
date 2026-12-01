const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const OtpChallenge = require('../models/OtpChallenge');
const College = require('../models/College');
const AuditLog = require('../models/AuditLog');
const { protect, authorize } = require('../middleware/auth');
const {
  normalizeIndianPhone,
  generateNumericOtp,
  hashOtp,
  verifyOtpHash,
  sendOtpSms
} = require('../services/sms.service');
const {
  uploadProfileImageToVaisBucket,
  deleteFileFromVaisBucket
} = require('../services/vaisBucket.service');

const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const ALLOWED_AVATAR_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif'
]);

const VALID_ROLES = ['STUDENT', 'TEACHER', 'COLLEGE_ADMIN', 'SUPER_ADMIN'];
const OTP_EXPIRY_MS = 5 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 30 * 1000;
const OTP_RATE_WINDOW_MS = 15 * 60 * 1000;
const OTP_MAX_SENDS_PER_WINDOW = 5;

let userIndexesVerified = false;
async function ensureSparseUserIndexes() {
  if (userIndexesVerified) return;
  try {
    const indexes = await User.collection.indexes();
    const emailIdx = indexes.find((idx) => idx.name === 'email_1');
    if (emailIdx && !emailIdx.sparse) {
      await User.collection.dropIndex('email_1');
    }
    await User.syncIndexes();
    userIndexesVerified = true;
  } catch (err) {
    // Non-fatal; log sanitized note for operator visibility
    console.warn('[Auth] Deferred sparse index verification notice:', err.message);
  }
}

function formatAuthUser(user, collegeOverride = {}) {
  const cleanName = typeof user.name === 'string' ? user.name.trim() : '';
  return {
    id: user._id,
    name: cleanName || 'Pharm.D Scholar',
    email: user.email || '',
    phone: user.phone || '',
    phoneVerified: Boolean(user.phoneVerified),
    authProvider: user.authProvider || 'PASSWORD',
    needsProfileSetup: !cleanName || cleanName === 'Pharm.D Scholar',
    role: user.role,
    collegeId: collegeOverride.collegeId || user.collegeId,
    collegeName: collegeOverride.collegeName || user.collegeName,
    department: user.department,
    degreeProgram: user.degreeProgram,
    academicYear: user.academicYear,
    batchName: user.batchName,
    streakDays: user.streakDays,
    xpPoints: user.xpPoints,
    avatarUrl: user.avatarUrl,
    isPremium: Boolean(user.isPremium),
    subscriptionPlan: user.subscriptionPlan || 'FREE',
    subscriptionStatus: user.subscriptionStatus || 'INACTIVE',
    subscriptionExpiresAt: user.subscriptionExpiresAt || null,
    approvalStatus: user.approvalStatus || 'APPROVED',
    rejectionReason: user.rejectionReason || '',
    createdAt: user.createdAt || null
  };
}

async function resolveCollegeMeta(collegeId) {
  if (!collegeId) return null;
  const targetCollege = await College.findOne({
    $or: [{ collegeId }, { slug: collegeId }]
  });
  if (!targetCollege) return null;
  return {
    collegeId: targetCollege.collegeId,
    collegeName: targetCollege.name
  };
}

const generateToken = (id) => {
  return jwt.sign({ id }, process.env.JWT_SECRET || 'pharmd_jwt_secret', {
    expiresIn: '30d'
  });
};

// @route   POST /api/auth/otp/send
// @desc    Send a 6-digit OTP to an Indian mobile number for unified login or account creation
router.post('/otp/send', async (req, res) => {
  try {
    const requestedRole = VALID_ROLES.includes(req.body?.role) ? req.body.role : 'STUDENT';
    if (requestedRole === 'SUPER_ADMIN') {
      return res.status(403).json({
        success: false,
        message: 'Mobile OTP is only enabled for Student and Faculty portals. Please sign in with email and password.'
      });
    }

    const parsed = normalizeIndianPhone(req.body?.phone);
    if (!parsed.valid) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const now = new Date();

    const latestChallenge = await OtpChallenge.findOne({ phone: parsed.e164 }).sort({ createdAt: -1 });
    let nextSendCount = 1;
    let nextWindowStart = now;

    if (latestChallenge) {
      if (!latestChallenge.consumedAt && latestChallenge.resendAvailableAt > now) {
        const waitSec = Math.ceil((latestChallenge.resendAvailableAt.getTime() - now.getTime()) / 1000);
        return res.status(429).json({
          success: false,
          message: `Please wait ${waitSec}s before requesting a new OTP.`,
          retryAfterSeconds: waitSec
        });
      }

      const windowElapsed = now.getTime() - new Date(latestChallenge.windowStartAt || latestChallenge.createdAt).getTime();
      if (windowElapsed < OTP_RATE_WINDOW_MS) {
        if ((latestChallenge.sendCount || 1) >= OTP_MAX_SENDS_PER_WINDOW) {
          return res.status(429).json({
            success: false,
            message: 'Too many OTP requests for this mobile number. Please try again in 15 minutes.',
            retryAfterSeconds: Math.ceil((OTP_RATE_WINDOW_MS - windowElapsed) / 1000)
          });
        }
        nextSendCount = (latestChallenge.sendCount || 1) + 1;
        nextWindowStart = latestChallenge.windowStartAt || latestChallenge.createdAt;
      }
    }

    const otp = generateNumericOtp(6);
    const otpHash = hashOtp(parsed.e164, otp);
    const expiryMinutes = Math.round(OTP_EXPIRY_MS / 60000);

    const smsResult = await sendOtpSms({
      phone: parsed.e164,
      local10: parsed.local10,
      otp,
      expiryMinutes
    });

    await OtpChallenge.updateMany(
      { phone: parsed.e164, consumedAt: null },
      { $set: { consumedAt: now } }
    );

    await OtpChallenge.create({
      phone: parsed.e164,
      role: requestedRole,
      otpHash,
      expiresAt: new Date(now.getTime() + OTP_EXPIRY_MS),
      resendAvailableAt: new Date(now.getTime() + OTP_RESEND_COOLDOWN_MS),
      attempts: 0,
      maxAttempts: 5,
      sendCount: nextSendCount,
      windowStartAt: nextWindowStart
    });

    return res.json({
      success: true,
      phone: parsed.e164,
      maskedPhone: parsed.masked,
      expiresInSeconds: Math.round(OTP_EXPIRY_MS / 1000),
      resendAfterSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
      deliveryChannel: smsResult.channel,
      ...(smsResult.previewOtp ? { devOtpPreview: smsResult.previewOtp } : {})
    });
  } catch (error) {
    console.error('[Auth OTP Send Error]:', error.message);
    return res.status(500).json({ success: false, message: error.message || 'Unable to send OTP right now.' });
  }
});

// @route   POST /api/auth/otp/verify
// @desc    Verify OTP and either log in existing user or create a new verified student user in the same flow
router.post('/otp/verify', async (req, res) => {
  try {
    const requestedRole = VALID_ROLES.includes(req.body?.role) ? req.body.role : 'STUDENT';
    if (requestedRole === 'SUPER_ADMIN') {
      return res.status(403).json({
        success: false,
        message: 'Mobile OTP is only enabled for Student and Faculty portals. Please sign in with email and password.'
      });
    }

    const parsed = normalizeIndianPhone(req.body?.phone);
    if (!parsed.valid) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const cleanOtp = String(req.body?.otp || '').replace(/\D/g, '');
    if (!/^\d{6}$/.test(cleanOtp)) {
      return res.status(400).json({ success: false, message: 'Enter the 6-digit OTP code sent to your mobile number.' });
    }

    const now = new Date();
    const challenge = await OtpChallenge.findOne({ phone: parsed.e164, consumedAt: null }).sort({ createdAt: -1 });
    if (!challenge || challenge.expiresAt <= now) {
      return res.status(400).json({ success: false, message: 'OTP has expired or was not requested. Please request a new code.' });
    }

    if ((challenge.attempts || 0) >= (challenge.maxAttempts || 5)) {
      return res.status(429).json({ success: false, message: 'Too many invalid OTP attempts. Please request a new OTP.' });
    }

    const isValid = verifyOtpHash(parsed.e164, cleanOtp, challenge.otpHash);
    if (!isValid) {
      await OtpChallenge.updateOne({ _id: challenge._id }, { $inc: { attempts: 1 } });
      const remaining = Math.max(0, (challenge.maxAttempts || 5) - ((challenge.attempts || 0) + 1));
      return res.status(401).json({
        success: false,
        message: remaining > 0
          ? `Incorrect OTP. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
          : 'Incorrect OTP. Maximum attempts reached; request a new OTP.'
      });
    }

    const consumed = await OtpChallenge.findOneAndUpdate(
      { _id: challenge._id, consumedAt: null },
      { $set: { consumedAt: now } },
      { new: true }
    );
    if (!consumed) {
      return res.status(409).json({ success: false, message: 'This OTP code was already used. Request a new code.' });
    }

    const { collegeId, name, email, program } = req.body || {};
    const collegeOverride = await resolveCollegeMeta(collegeId);

    await ensureSparseUserIndexes();

    const existingUser = await User.findOne({ phone: parsed.e164 });
    if (existingUser) {
      if (existingUser.role === 'SUPER_ADMIN') {
        return res.status(403).json({
          success: false,
          message: 'Admin accounts must sign in using email and password.'
        });
      }

      const roleAllowed =
        existingUser.role === requestedRole ||
        (requestedRole === 'TEACHER' && existingUser.role === 'COLLEGE_ADMIN') ||
        (requestedRole === 'COLLEGE_ADMIN' && existingUser.role === 'TEACHER');

      if (!roleAllowed) {
        return res.status(403).json({
          success: false,
          message: `This mobile number is registered under the ${existingUser.role} portal. Switch portal tab to continue.`
        });
      }

      existingUser.phoneVerified = true;
      existingUser.lastLoginAt = now;
      if (existingUser.authProvider === 'PASSWORD') {
        existingUser.authProvider = 'HYBRID';
      }
      await existingUser.save();

      const token = generateToken(existingUser._id);
      const formatted = formatAuthUser(existingUser, collegeOverride || {});
      return res.json({
        success: true,
        isNewUser: false,
        needsProfileSetup: formatted.needsProfileSetup,
        token,
        user: formatted
      });
    }

    if (requestedRole !== 'STUDENT') {
      return res.status(403).json({
        success: false,
        message: 'No faculty or admin account is linked to this mobile number. Switch to Student to create a new learner account.'
      });
    }

    const cleanName = typeof name === 'string' ? name.trim().slice(0, 80) : '';
    const cleanEmail = typeof email === 'string' && email.trim() ? email.trim().toLowerCase() : undefined;

    if (cleanEmail) {
      const emailOwner = await User.findOne({ email: cleanEmail });
      if (emailOwner) {
        return res.status(400).json({
          success: false,
          message: 'An account with this email already exists. Please use a different email or log in with email.'
        });
      }
    }

    const createPayload = {
      name: cleanName || 'Pharm.D Scholar',
      ...(cleanEmail ? { email: cleanEmail } : {}),
      phone: parsed.e164,
      phoneVerified: true,
      authProvider: 'MOBILE_OTP',
      lastLoginAt: now,
      role: 'STUDENT',
      collegeId: collegeOverride?.collegeId || collegeId || 'col-manipal',
      collegeName: collegeOverride?.collegeName || 'Manipal College of Pharmaceutical Sciences',
      department: 'Department of Pharmacy Practice',
      degreeProgram: program === 'PHARM_D_PB' ? 'Pharm.D Post-Baccalaureate' : 'Pharm.D (Doctor of Pharmacy)',
      academicYear: '4th Year (Clinical Clerkship)',
      batchName: 'Pharm.D Cohort 2022-28'
    };

    const newUser = await User.create(createPayload);
    const token = generateToken(newUser._id);
    const formatted = formatAuthUser(newUser);

    return res.status(201).json({
      success: true,
      isNewUser: true,
      needsProfileSetup: !cleanName,
      token,
      user: formatted
    });
  } catch (error) {
    console.error('[Auth OTP Verify Error]:', error.message);
    return res.status(500).json({ success: false, message: error.message || 'Verification failed. Please try again.' });
  }
});

// @route   PATCH /api/auth/profile
// @desc    Complete or update authenticated user's profile after mobile OTP onboarding
router.patch('/profile', protect, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User account not found.' });
    }

    const { name, email, collegeId, academicYear, degreeProgram } = req.body || {};

    if (typeof name === 'string' && name.trim()) {
      user.name = name.trim().slice(0, 80);
    }

    if (typeof email === 'string' && email.trim()) {
      const normalizedEmail = email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
        return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
      }
      if (normalizedEmail !== user.email) {
        const conflict = await User.findOne({ email: normalizedEmail, _id: { $ne: user._id } });
        if (conflict) {
          return res.status(400).json({ success: false, message: 'That email address is already linked to another account.' });
        }
        user.email = normalizedEmail;
      }
    }

    if (collegeId && user.role !== 'SUPER_ADMIN') {
      const resolved = await resolveCollegeMeta(collegeId);
      if (resolved) {
        user.collegeId = resolved.collegeId;
        user.collegeName = resolved.collegeName;
      }
    }

    if (typeof academicYear === 'string' && academicYear.trim()) {
      user.academicYear = academicYear.trim().slice(0, 60);
    }

    if (typeof degreeProgram === 'string' && degreeProgram.trim()) {
      user.degreeProgram = degreeProgram.trim().slice(0, 80);
    }

    await user.save();
    return res.json({
      success: true,
      user: formatAuthUser(user)
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Unable to update profile.' });
  }
});

// @route   POST /api/auth/avatar
// @desc    Upload profile image to VaisBucket and save avatarUrl on authenticated user
router.post('/avatar', protect, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User account not found.' });
    }

    const { dataUrl, fileName, mimeType } = req.body || {};
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
      return res.status(400).json({ success: false, message: 'Please provide a valid image file.' });
    }

    const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!match) {
      return res.status(400).json({ success: false, message: 'Invalid image data format.' });
    }

    const detectedMime = (mimeType || match[1]).toLowerCase();
    if (!ALLOWED_AVATAR_MIME_TYPES.has(detectedMime)) {
      return res.status(400).json({
        success: false,
        message: 'Unsupported image format. Please upload a PNG, JPG, WEBP, or GIF image.'
      });
    }

    const buffer = Buffer.from(match[2], 'base64');
    if (!buffer.length || buffer.length > MAX_AVATAR_BYTES) {
      return res.status(400).json({
        success: false,
        message: 'Profile image must be under 5 MB.'
      });
    }

    const uploaded = await uploadProfileImageToVaisBucket({
      buffer,
      fileName: typeof fileName === 'string' && fileName.trim() ? fileName.trim() : `avatar-${user._id}.png`,
      mimeType: detectedMime
    });

    const previousFileId = user.avatarFileId;
    user.avatarUrl = uploaded.fileUrl;
    user.avatarFileId = uploaded.fileId || '';
    await user.save();

    if (previousFileId && previousFileId !== user.avatarFileId) {
      deleteFileFromVaisBucket(previousFileId);
    }

    return res.json({
      success: true,
      user: formatAuthUser(user),
      upload: {
        fileId: uploaded.fileId,
        fileUrl: uploaded.fileUrl,
        formattedSize: uploaded.formattedSize
      }
    });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: error.message || 'Unable to upload profile image.'
    });
  }
});

// @route   DELETE /api/auth/avatar
// @desc    Remove authenticated user's profile image
router.delete('/avatar', protect, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User account not found.' });
    }

    const previousFileId = user.avatarFileId;
    user.avatarUrl = '';
    user.avatarFileId = '';
    await user.save();

    if (previousFileId) {
      deleteFileFromVaisBucket(previousFileId);
    }

    return res.json({
      success: true,
      user: formatAuthUser(user)
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message || 'Unable to remove profile image.'
    });
  }
});

// @route   POST /api/auth/register
// @desc    Register a new Pharm.D user with email & password
router.post('/register', async (req, res) => {
  try {
    const { name, email, password, phone, role, collegeId, collegeName, department, degreeProgram, academicYear, batchName } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({ success: false, message: 'Name, email, and password are required.' });
    }

    if (String(password).length < 6) {
      return res.status(400).json({ success: false, message: 'Password must be at least 6 characters.' });
    }

    const requestedRole = role === 'TEACHER' ? 'TEACHER' : 'STUDENT';
    if (role && !['STUDENT', 'TEACHER'].includes(role)) {
      return res.status(403).json({
        success: false,
        message: 'Self-registration is only available for Student and Faculty accounts.'
      });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const userExists = await User.findOne({ email: cleanEmail });
    if (userExists) {
      return res.status(400).json({ success: false, message: 'User with this email already exists' });
    }

    let normalizedPhone;
    if (phone) {
      const parsedPhone = normalizeIndianPhone(phone);
      if (!parsedPhone.valid) {
        return res.status(400).json({ success: false, message: parsedPhone.error });
      }
      const phoneOwner = await User.findOne({ phone: parsedPhone.e164 });
      if (phoneOwner) {
        return res.status(400).json({ success: false, message: 'User with this mobile number already exists' });
      }
      normalizedPhone = parsedPhone.e164;
    }

    await ensureSparseUserIndexes();

    const resolvedCollege = await resolveCollegeMeta(collegeId);
    const isFaculty = requestedRole === 'TEACHER';

    const user = await User.create({
      name: String(name).trim().slice(0, 80),
      email: cleanEmail,
      ...(normalizedPhone ? { phone: normalizedPhone } : {}),
      password,
      authProvider: 'PASSWORD',
      role: requestedRole,
      approvalStatus: isFaculty ? 'PENDING' : 'APPROVED',
      collegeId: resolvedCollege?.collegeId || collegeId || 'col-manipal',
      collegeName: resolvedCollege?.collegeName || collegeName || 'Manipal College of Pharmaceutical Sciences',
      department: department || 'Department of Pharmacy Practice',
      degreeProgram: degreeProgram || 'Pharm.D (Doctor of Pharmacy)',
      academicYear: isFaculty ? 'Faculty Mentor' : academicYear || '4th Year (Clinical Clerkship)',
      batchName: isFaculty ? 'Academic Faculty' : batchName || 'Pharm.D Cohort 2022-28'
    });

    if (isFaculty) {
      AuditLog.create({
        collegeId: user.collegeId,
        actorId: String(user._id),
        actorName: user.name,
        actorRole: user.role,
        action: 'FACULTY_ACCOUNT_REQUESTED',
        resourceType: 'User',
        resourceId: String(user._id),
        details: `Faculty registration pending Admin approval for ${user.email}`
      }).catch(() => {});

      return res.status(201).json({
        success: true,
        pendingApproval: true,
        message: 'Faculty account created and sent to Admin for approval. You can sign in once approved.',
        user: formatAuthUser(user)
      });
    }

    const token = generateToken(user._id);

    res.status(201).json({
      success: true,
      pendingApproval: false,
      token,
      user: formatAuthUser(user)
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/auth/login
// @desc    Authenticate user with email & password & get token
router.post('/login', async (req, res) => {
  try {
    const { email, password, role, collegeId } = req.body;

    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Please provide email and password' });
    }

    // 1. Find by exact email
    let user = await User.findOne({ email: email.toLowerCase() });

    // 2. If not found by email and collegeId is provided, look for a user in this college with this role
    if (!user && collegeId && role) {
      user = await User.findOne({ collegeId, role });
    }

    // 3. Fallback to role if provided
    if (!user && role) {
      user = await User.findOne({ role });
    }

    if (!user) {
      return res.status(401).json({ success: false, message: 'Invalid credentials. User not found.' });
    }

    if (!user.password) {
      return res.status(401).json({
        success: false,
        message: 'This account uses Mobile OTP sign-in. Switch to the Mobile OTP tab to log in.'
      });
    }

    const isMatch = await user.matchPassword(password);
    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'Invalid credentials. Password incorrect.' });
    }

    if (user.role === 'TEACHER' && user.approvalStatus === 'PENDING') {
      return res.status(403).json({
        success: false,
        code: 'FACULTY_PENDING_APPROVAL',
        message: 'Your faculty account is pending Admin approval. You will be able to sign in once an Admin approves your request.'
      });
    }

    if (user.role === 'TEACHER' && user.approvalStatus === 'REJECTED') {
      return res.status(403).json({
        success: false,
        code: 'FACULTY_REJECTED',
        message: user.rejectionReason
          ? `Your faculty account request was declined: ${user.rejectionReason}`
          : 'Your faculty account request was declined by the Admin.'
      });
    }

    let userCollegeId = user.collegeId;
    let userCollegeName = user.collegeName;

    if (collegeId && role !== 'SUPER_ADMIN') {
      const targetCollege = await resolveCollegeMeta(collegeId);
      if (targetCollege) {
        userCollegeId = targetCollege.collegeId;
        userCollegeName = targetCollege.collegeName;
      }
    }

    const token = generateToken(user._id);

    res.json({
      success: true,
      token,
      user: formatAuthUser(user, {
        collegeId: userCollegeId,
        collegeName: userCollegeName
      })
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/auth/me
// @desc    Get currently logged in user profile
router.get('/me', protect, async (req, res) => {
  try {
    res.json({
      success: true,
      user: req.user
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/auth/faculty-requests
// @desc    List faculty account approval requests for Admins
router.get('/faculty-requests', protect, authorize('SUPER_ADMIN', 'COLLEGE_ADMIN'), async (req, res) => {
  try {
    const query = { role: 'TEACHER' };
    if (req.user.role === 'COLLEGE_ADMIN' && req.user.collegeId) {
      query.collegeId = req.user.collegeId;
    }
    if (req.query.status && ['PENDING', 'APPROVED', 'REJECTED'].includes(String(req.query.status).toUpperCase())) {
      query.approvalStatus = String(req.query.status).toUpperCase();
    }

    const facultyUsers = await User.find(query).select('-password').sort({ createdAt: -1 }).lean();
    return res.json({
      success: true,
      requests: facultyUsers.map((u) => formatAuthUser(u))
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   PATCH /api/auth/faculty-requests/:userId
// @desc    Approve or reject a pending faculty account request
router.patch('/faculty-requests/:userId', protect, authorize('SUPER_ADMIN', 'COLLEGE_ADMIN'), async (req, res) => {
  try {
    const { action, rejectionReason } = req.body || {};
    if (!['APPROVE', 'REJECT'].includes(action)) {
      return res.status(400).json({ success: false, message: 'Action must be APPROVE or REJECT.' });
    }

    const target = await User.findById(req.params.userId);
    if (!target || target.role !== 'TEACHER') {
      return res.status(404).json({ success: false, message: 'Faculty account not found.' });
    }

    if (req.user.role === 'COLLEGE_ADMIN' && req.user.collegeId && target.collegeId !== req.user.collegeId) {
      return res.status(403).json({ success: false, message: 'Cannot review faculty requests outside your institution.' });
    }

    target.approvalStatus = action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    target.approvedBy = req.user.email || req.user.name || String(req.user._id);
    target.approvedAt = new Date();
    target.rejectionReason =
      action === 'REJECT' && typeof rejectionReason === 'string' ? rejectionReason.trim().slice(0, 240) : '';
    await target.save();

    AuditLog.create({
      collegeId: target.collegeId,
      actorId: String(req.user._id),
      actorName: req.user.name,
      actorRole: req.user.role,
      action: action === 'APPROVE' ? 'FACULTY_ACCOUNT_APPROVED' : 'FACULTY_ACCOUNT_REJECTED',
      resourceType: 'User',
      resourceId: String(target._id),
      details: `${action === 'APPROVE' ? 'Approved' : 'Declined'} faculty account for ${target.email}`
    }).catch(() => {});

    return res.json({
      success: true,
      user: formatAuthUser(target)
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;

