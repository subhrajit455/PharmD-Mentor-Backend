const mongoose = require('mongoose');

const otpChallengeSchema = new mongoose.Schema(
  {
    phone: {
      type: String,
      required: true,
      trim: true,
      index: true
    },
    role: {
      type: String,
      enum: ['STUDENT', 'TEACHER', 'COLLEGE_ADMIN', 'SUPER_ADMIN'],
      default: 'STUDENT'
    },
    otpHash: {
      type: String,
      required: true
    },
    expiresAt: {
      type: Date,
      required: true,
      index: { expires: 0 }
    },
    resendAvailableAt: {
      type: Date,
      required: true
    },
    attempts: {
      type: Number,
      default: 0
    },
    maxAttempts: {
      type: Number,
      default: 5
    },
    sendCount: {
      type: Number,
      default: 1
    },
    windowStartAt: {
      type: Date,
      default: Date.now
    },
    consumedAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

module.exports = mongoose.model('OtpChallenge', otpChallengeSchema);
