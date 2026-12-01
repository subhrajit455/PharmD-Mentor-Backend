const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      trim: true,
      default: 'Pharm.D Scholar'
    },
    email: {
      type: String,
      unique: true,
      sparse: true,
      lowercase: true,
      trim: true
    },
    phone: {
      type: String,
      unique: true,
      sparse: true,
      trim: true
    },
    phoneVerified: {
      type: Boolean,
      default: false
    },
    authProvider: {
      type: String,
      enum: ['PASSWORD', 'MOBILE_OTP', 'HYBRID'],
      default: 'PASSWORD'
    },
    lastLoginAt: {
      type: Date,
      default: null
    },
    password: {
      type: String,
      required: false
    },
    role: {
      type: String,
      enum: ['STUDENT', 'TEACHER', 'COLLEGE_ADMIN', 'SUPER_ADMIN'],
      default: 'STUDENT'
    },
    collegeId: {
      type: String,
      default: 'col-manipal'
    },
    collegeName: {
      type: String,
      default: 'Manipal College of Pharmaceutical Sciences'
    },
    department: {
      type: String,
      default: 'Department of Pharmacy Practice'
    },
    degreeProgram: {
      type: String,
      default: 'Pharm.D (Doctor of Pharmacy)'
    },
    academicYear: {
      type: String,
      default: '4th Year (Clinical Clerkship)'
    },
    batchName: {
      type: String,
      default: 'Pharm.D Cohort 2022-28'
    },
    streakDays: {
      type: Number,
      default: 14
    },
    xpPoints: {
      type: Number,
      default: 3420
    },
    avatarUrl: {
      type: String,
      default: ''
    },
    avatarFileId: {
      type: String,
      default: ''
    },
    isPremium: {
      type: Boolean,
      default: false
    },
    subscriptionPlan: {
      type: String,
      enum: ['FREE', 'CLINICAL_MONTHLY', 'CLINICAL_ANNUAL', 'INSTITUTIONAL'],
      default: 'FREE'
    },
    subscriptionStatus: {
      type: String,
      enum: ['INACTIVE', 'ACTIVE', 'EXPIRED', 'PENDING'],
      default: 'INACTIVE'
    },
    subscriptionExpiresAt: {
      type: Date,
      default: null
    },
    lastPaymentOrderId: {
      type: String,
      default: ''
    },
    approvalStatus: {
      type: String,
      enum: ['APPROVED', 'PENDING', 'REJECTED'],
      default: 'APPROVED'
    },
    approvedBy: {
      type: String,
      default: ''
    },
    approvedAt: {
      type: Date,
      default: null
    },
    rejectionReason: {
      type: String,
      default: ''
    }
  },
  {
    timestamps: true
  }
);

// Password comparison helper
userSchema.methods.matchPassword = async function (enteredPassword) {
  if (!this.password || !enteredPassword) return false;
  return await bcrypt.compare(enteredPassword, this.password);
};

// Auto-hash password before saving
userSchema.pre('save', async function () {
  if (!this.password || !this.isModified('password')) {
    return;
  }
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
});

module.exports = mongoose.model('User', userSchema);
