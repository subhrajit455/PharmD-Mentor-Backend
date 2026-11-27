const mongoose = require('mongoose');

const paymentOrderSchema = new mongoose.Schema(
  {
    orderId: {
      type: String,
      required: true,
      unique: true,
      index: true
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    planId: {
      type: String,
      enum: ['CLINICAL_MONTHLY', 'CLINICAL_ANNUAL'],
      required: true
    },
    amountInr: {
      type: Number,
      required: true
    },
    currency: {
      type: String,
      default: 'INR'
    },
    gateway: {
      type: String,
      default: 'JUSPAY'
    },
    mode: {
      type: String,
      enum: ['JUSPAY_LIVE', 'JUSPAY_SANDBOX'],
      default: 'JUSPAY_SANDBOX'
    },
    paymentMethod: {
      type: String,
      default: ''
    },
    juspaySessionId: {
      type: String,
      default: ''
    },
    juspayTxnId: {
      type: String,
      default: ''
    },
    status: {
      type: String,
      enum: ['CREATED', 'PENDING_VBV', 'CHARGED', 'FAILED', 'CANCELLED'],
      default: 'CREATED'
    },
    verifiedAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

module.exports = mongoose.model('PaymentOrder', paymentOrderSchema);
