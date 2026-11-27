const express = require('express');
const router = express.Router();
const ClinicalCase = require('../models/ClinicalCase');
const StudentCaseRecord = require('../models/StudentCaseRecord');
const CustomDrugSuggestion = require('../models/CustomDrugSuggestion');
const AuditLog = require('../models/AuditLog');
const { protect } = require('../middleware/auth');

function requireClinicalPremium(req, res, next) {
  const user = req.user;
  if (!user) {
    return res.status(401).json({ success: false, message: 'Authentication required' });
  }
  if (['TEACHER', 'COLLEGE_ADMIN', 'SUPER_ADMIN'].includes(user.role)) {
    return next();
  }
  const notExpired =
    !user.subscriptionExpiresAt || new Date(user.subscriptionExpiresAt).getTime() > Date.now();
  if (user.isPremium && notExpired) {
    return next();
  }
  return res.status(402).json({
    success: false,
    code: 'PREMIUM_REQUIRED',
    message: 'Clinical Cases, Case Logbook & Bedside Guide require an active Clinical Premium subscription.'
  });
}

// Helper: Mask patient name & IP/OP number for list cards and anonymised summaries
function maskName(name = '') {
  const clean = String(name || '').trim();
  if (!clean) return 'Masked Patient';
  return clean
    .split(/\s+/)
    .map((part) => (part.length <= 1 ? '*' : part[0] + '***'))
    .join(' ');
}

function maskNumber(num = '') {
  const clean = String(num || '').trim();
  if (!clean) return '****';
  if (clean.length <= 3) return '***';
  return `${clean.slice(0, 2)}****${clean.slice(-2)}`;
}

// Helper: Scan free-text fields for accidental patient identifiers (phone, email, Aadhaar/long ID, patient name)
function detectIdentifiersInText(record) {
  const patientName = (record?.basicInfo?.patientName || '').trim();
  const ipOrOp = (record?.basicInfo?.ipOrOpNumber || '').trim();
  const freeTexts = [
    record?.medicalHistory?.chiefComplaint,
    record?.medicalHistory?.historyOfPresentIllness,
    record?.medicalHistory?.familyHistory,
    record?.counselling?.notes,
    ...(record?.followUp || []).map((f) => f.soapNote),
    ...(record?.interventions || []).map((i) => `${i.problemFound || ''} ${i.actionTaken || ''}`)
  ]
    .filter(Boolean)
    .join(' ');

  const warnings = [];
  if (/(\+91[\s-]?)?[6-9]\d{9}\b/.test(freeTexts)) {
    warnings.push('Phone number detected in free-text clinical notes.');
  }
  if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(freeTexts)) {
    warnings.push('Email address detected in free-text clinical notes.');
  }
  if (/\b\d{10,16}\b/.test(freeTexts)) {
    warnings.push('Long numeric ID/Aadhaar-like number detected in free-text clinical notes.');
  }
  if (patientName.length >= 3) {
    const tokens = patientName.split(/\s+/).filter((t) => t.length >= 3);
    for (const tok of tokens) {
      const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${escaped}\\b`, 'i').test(freeTexts)) {
        warnings.push(`Patient name ("${tok}") found in free-text clinical notes. Keep names only in Basic Info.`);
        break;
      }
    }
  }
  if (ipOrOp.length >= 4 && freeTexts.toLowerCase().includes(ipOrOp.toLowerCase())) {
    warnings.push('IP/OP number found in free-text clinical notes. Remove it before submitting.');
  }
  return warnings;
}

function serializeRecordSummary(doc) {
  const obj = doc.toObject ? doc.toObject() : { ...doc };
  return {
    ...obj,
    maskedPatientName: maskName(obj.basicInfo?.patientName),
    maskedIpOrOpNumber: maskNumber(obj.basicInfo?.ipOrOpNumber)
  };
}

// ===========================================================================
// Student & Faculty Case Documentation Endpoints (/api/cases/records/*)
// IMPORTANT: Placed BEFORE '/:id' so Express matches static paths first.
// ===========================================================================
router.use('/records', protect, requireClinicalPremium);

// @route   GET /api/cases/records
// @desc    Get case documentation records scoped by role
router.get('/records', protect, async (req, res) => {
  try {
    const role = req.user?.role || 'STUDENT';
    const filter = {};
    if (req.query.caseType && ['INPATIENT', 'OUTPATIENT'].includes(req.query.caseType)) {
      filter.caseType = req.query.caseType;
    }
    if (req.query.status) {
      filter.status = req.query.status;
    }
    if (role === 'STUDENT') {
      filter.studentId = String(req.user._id);
    } else if (role === 'TEACHER' || role === 'COLLEGE_ADMIN') {
      if (req.user.collegeId) filter.collegeId = req.user.collegeId;
      if (req.query.onlySubmitted === 'true') {
        filter.status = { $in: ['SUBMITTED', 'UNDER_REVIEW', 'RETURNED', 'APPROVED'] };
      }
    }

    const records = await StudentCaseRecord.find(filter).sort({ updatedAt: -1 });
    res.json({
      success: true,
      count: records.length,
      records: records.map(serializeRecordSummary)
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/cases/records/logbook
// @desc    Auto-built anonymised Logbook from APPROVED cases (+ analytics summary)
router.get('/records/logbook', protect, async (req, res) => {
  try {
    const role = req.user?.role || 'STUDENT';
    const filter = { status: 'APPROVED' };
    if (role === 'STUDENT') {
      filter.studentId = String(req.user._id);
    } else if (role === 'TEACHER' || role === 'COLLEGE_ADMIN') {
      if (req.user.collegeId) filter.collegeId = req.user.collegeId;
    }
    if (req.query.caseType && ['INPATIENT', 'OUTPATIENT'].includes(req.query.caseType)) {
      filter.caseType = req.query.caseType;
    }

    const approved = await StudentCaseRecord.find(filter).sort({ approvedAt: -1, updatedAt: -1 });
    const anonymized = approved.map((doc) => {
      const o = doc.toObject();
      // Strip name & IP/OP number completely from Logbook reports & analytics
      if (o.basicInfo) {
        o.basicInfo.patientName = '[REDACTED]';
        o.basicInfo.ipOrOpNumber = '[REDACTED]';
      }
      return o;
    });

    res.json({
      success: true,
      count: anonymized.length,
      logbook: anonymized
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/cases/records
// @desc    Create a new Draft or Saved Inpatient/Outpatient Case Documentation Record
router.post('/records', protect, async (req, res) => {
  try {
    const payload = req.body || {};
    const identifierWarnings = detectIdentifiersInText(payload);
    if (identifierWarnings.length > 0 && payload.status === 'SUBMITTED') {
      return res.status(400).json({
        success: false,
        message: identifierWarnings[0],
        warnings: identifierWarnings
      });
    }

    const count = await StudentCaseRecord.countDocuments();
    const prefix = payload.caseType === 'OUTPATIENT' ? 'OP' : 'IP';
    const year = new Date().getFullYear();
    const recordId = payload.recordId || `REC-${Date.now()}-${Math.floor(Math.random() * 900 + 100)}`;
    const caseCode = payload.caseCode || `CASE-${prefix}-${year}-${String(count + 1).padStart(4, '0')}`;

    const record = await StudentCaseRecord.create({
      ...payload,
      recordId,
      caseCode,
      collegeId: req.user?.collegeId || payload.collegeId || 'col-manipal',
      studentId: String(req.user._id),
      studentName: req.user?.name || payload.studentName || 'Pharm.D Intern',
      studentEmail: req.user?.email || '',
      status: ['DRAFT', 'SAVED'].includes(payload.status) ? payload.status : 'SAVED'
    });

    await AuditLog.create({
      user: req.user?.name || 'Student',
      action: `Created case record ${caseCode} (${record.caseType})`,
      role: req.user?.role || 'STUDENT',
      ip: String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '127.0.0.1')
    }).catch(() => {});

    res.status(201).json({
      success: true,
      record: serializeRecordSummary(record),
      warnings: identifierWarnings
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   PUT /api/cases/records/:recordId
// @desc    Save edits to an editable (DRAFT/SAVED/RETURNED) case record
router.put('/records/:recordId', protect, async (req, res) => {
  try {
    const record = await StudentCaseRecord.findOne({ recordId: req.params.recordId });
    if (!record) {
      return res.status(404).json({ success: false, message: 'Case record not found' });
    }
    const isOwner = String(record.studentId) === String(req.user._id);
    const isAdmin = req.user.role === 'SUPER_ADMIN' || req.user.role === 'COLLEGE_ADMIN';
    if (!isOwner && !isAdmin) {
      return res.status(403).json({ success: false, message: 'Not authorized to edit this case' });
    }
    if (!['DRAFT', 'SAVED', 'RETURNED'].includes(record.status) && !isAdmin) {
      return res.status(400).json({
        success: false,
        message: `Case is currently ${record.status} and locked for student editing.`
      });
    }

    const updates = { ...req.body };
    delete updates._id;
    delete updates.recordId;
    delete updates.caseCode;
    delete updates.studentId;
    if (record.status === 'RETURNED') {
      // Student keeps editing before explicitly resubmitting
      updates.status = 'RETURNED';
    } else if (['DRAFT', 'SAVED'].includes(updates.status)) {
      // allowed
    } else {
      updates.status = record.status;
    }

    const updated = await StudentCaseRecord.findOneAndUpdate(
      { recordId: req.params.recordId },
      { $set: updates },
      { new: true }
    );
    const warnings = detectIdentifiersInText(updated);
    res.json({ success: true, record: serializeRecordSummary(updated), warnings });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/cases/records/:recordId/submit
// @desc    Lock case & submit to preceptor/examiner after identifier check
router.post('/records/:recordId/submit', protect, async (req, res) => {
  try {
    const record = await StudentCaseRecord.findOne({ recordId: req.params.recordId });
    if (!record) return res.status(404).json({ success: false, message: 'Case record not found' });

    if (String(record.studentId) !== String(req.user._id) && req.user.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ success: false, message: 'Only the case author can submit.' });
    }

    const { noIdentifiersConfirmed, assignedReviewerName, studentReply } = req.body || {};
    if (!noIdentifiersConfirmed) {
      return res.status(400).json({
        success: false,
        message: 'Please confirm the no-identifiers declaration checkbox before submitting.'
      });
    }
    if (!record.basicInfo?.patientName?.trim() || !record.basicInfo?.ipOrOpNumber?.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Patient Name and IP/OP Number are required in Basic Information.'
      });
    }

    const identifierWarnings = detectIdentifiersInText(record);
    if (identifierWarnings.length > 0) {
      return res.status(400).json({
        success: false,
        message: identifierWarnings[0],
        warnings: identifierWarnings
      });
    }

    const nextRound = (record.reviewHistory?.length || 0) + 1;
    record.status = 'SUBMITTED';
    record.noIdentifiersConfirmed = true;
    record.assignedReviewerName = assignedReviewerName || record.assignedReviewerName || 'Faculty Preceptor';
    record.submittedAt = new Date();
    record.reviewHistory.push({
      round: nextRound,
      reviewerName: record.assignedReviewerName,
      reviewerRole: 'TEACHER',
      decision: 'SUBMITTED',
      reasons: [],
      comment: studentReply ? `Student resubmission reply: ${studentReply}` : 'Submitted by student for review.',
      studentReply: studentReply || '',
      repliedAt: studentReply ? new Date() : undefined,
      createdAt: new Date()
    });

    await record.save();
    await AuditLog.create({
      user: req.user?.name || 'Student',
      action: `Submitted case ${record.caseCode} for review (${record.assignedReviewerName})`,
      role: req.user?.role || 'STUDENT',
      ip: String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '127.0.0.1')
    }).catch(() => {});

    res.json({ success: true, record: serializeRecordSummary(record) });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/cases/records/:recordId/review
// @desc    Teacher / Preceptor / Dept Head reviews, returns with reason, or approves & signs
router.post('/records/:recordId/review', protect, async (req, res) => {
  try {
    if (!['TEACHER', 'COLLEGE_ADMIN', 'SUPER_ADMIN'].includes(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only faculty, preceptors, or admins can review cases.' });
    }
    const record = await StudentCaseRecord.findOne({ recordId: req.params.recordId });
    if (!record) return res.status(404).json({ success: false, message: 'Case record not found' });

    const { decision, reasons = [], comment = '', sectionComments = {}, teacherSignature = '', departmentHeadRemarks = '' } = req.body || {};
    if (!['UNDER_REVIEW', 'RETURNED', 'APPROVED'].includes(decision)) {
      return res.status(400).json({ success: false, message: 'Invalid review decision' });
    }
    if (decision === 'RETURNED' && (!Array.isArray(reasons) || reasons.length === 0 || !String(comment).trim())) {
      return res.status(400).json({
        success: false,
        message: 'Returning a case requires at least one rejection reason and a written comment.'
      });
    }

    const nextRound = (record.reviewHistory?.length || 0) + 1;
    record.status = decision;
    record.sectionComments = { ...(record.sectionComments || {}), ...sectionComments };
    if (departmentHeadRemarks) record.departmentHeadRemarks = departmentHeadRemarks;

    if (decision === 'APPROVED') {
      record.approvedAt = new Date();
      record.approvedByName = req.user?.name || 'Faculty Examiner';
      record.teacherSignature = teacherSignature || `Signed digitally by ${req.user?.name || 'Faculty Examiner'}`;
    }

    record.reviewHistory.push({
      round: nextRound,
      reviewerId: String(req.user._id),
      reviewerName: req.user?.name || 'Faculty Examiner',
      reviewerRole: req.user?.role || 'TEACHER',
      decision,
      reasons,
      comment,
      createdAt: new Date()
    });

    await record.save();
    await AuditLog.create({
      user: req.user?.name || 'Faculty',
      action: `${decision} case ${record.caseCode}`,
      role: req.user?.role || 'TEACHER',
      ip: String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '127.0.0.1')
    }).catch(() => {});

    res.json({ success: true, record: serializeRecordSummary(record) });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/cases/records/:recordId/reopen
// @desc    Admin reopens a locked/approved case with audit entry
router.post('/records/:recordId/reopen', protect, async (req, res) => {
  try {
    if (!['COLLEGE_ADMIN', 'SUPER_ADMIN'].includes(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only institution or super admin can reopen locked cases.' });
    }
    const record = await StudentCaseRecord.findOne({ recordId: req.params.recordId });
    if (!record) return res.status(404).json({ success: false, message: 'Case record not found' });

    record.status = 'RETURNED';
    record.reviewHistory.push({
      round: (record.reviewHistory?.length || 0) + 1,
      reviewerId: String(req.user._id),
      reviewerName: req.user?.name || 'Admin',
      reviewerRole: req.user.role,
      decision: 'RETURNED',
      reasons: ['Admin Reopened'],
      comment: req.body?.reason || 'Case reopened by administrator for editing.',
      createdAt: new Date()
    });
    await record.save();
    await AuditLog.create({
      user: req.user?.name || 'Admin',
      action: `Reopened locked case ${record.caseCode}`,
      role: req.user.role,
      ip: String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '127.0.0.1')
    }).catch(() => {});

    res.json({ success: true, record: serializeRecordSummary(record) });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/cases/drug-suggestions  &  POST /api/cases/drug-suggestions
// @desc    Student/faculty brand/drug suggestions & admin approval queue
router.get('/drug-suggestions', protect, async (req, res) => {
  try {
    const suggestions = await CustomDrugSuggestion.find().sort({ createdAt: -1 }).limit(100);
    res.json({ success: true, suggestions });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/drug-suggestions', protect, async (req, res) => {
  try {
    const item = await CustomDrugSuggestion.create({
      ...req.body,
      suggestedByName: req.user?.name || 'Student',
      suggestedById: String(req.user._id),
      collegeId: req.user?.collegeId || '',
      status: ['COLLEGE_ADMIN', 'SUPER_ADMIN', 'TEACHER'].includes(req.user.role) ? 'APPROVED' : 'PENDING'
    });
    res.status(201).json({ success: true, suggestion: item });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.patch('/drug-suggestions/:suggestionId', protect, async (req, res) => {
  try {
    if (!['COLLEGE_ADMIN', 'SUPER_ADMIN', 'TEACHER'].includes(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Admin or faculty role required' });
    }
    const updated = await CustomDrugSuggestion.findByIdAndUpdate(
      req.params.suggestionId,
      { status: req.body.status || 'APPROVED', reviewedBy: req.user?.name || 'Admin' },
      { new: true }
    );
    res.json({ success: true, suggestion: updated });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ===========================================================================
// Existing Ward Scenarios & DRP Rounds Endpoints (/api/cases)
// ===========================================================================

// @route   GET /api/cases
// @desc    Get all clinical cases and inpatient profiles
router.get('/', async (req, res) => {
  try {
    const cases = await ClinicalCase.find().sort({ createdAt: -1 });
    res.json({ success: true, count: cases.length, cases });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/cases/:id
// @desc    Get clinical case by ID
router.get('/:id', async (req, res) => {
  try {
    const singleCase = await ClinicalCase.findOne({ caseId: req.params.id });
    if (!singleCase) {
      return res.status(404).json({ success: false, message: 'Clinical case not found' });
    }
    res.json({ success: true, case: singleCase });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/cases
// @desc    Create a new ward case
router.post('/', async (req, res) => {
  try {
    const caseId = req.body.caseId || `case-${Date.now()}`;
    const newCase = await ClinicalCase.create({
      ...req.body,
      caseId
    });
    res.status(201).json({ success: true, case: newCase });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
