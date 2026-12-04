const express = require('express');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const Razorpay = require('razorpay');
const PaymentOrder = require('../models/PaymentOrder');
const User = require('../models/User');

const router = express.Router();

const SUBSCRIPTION_PLANS = {
  CLINICAL_MONTHLY: {
    id: 'CLINICAL_MONTHLY',
    name: 'Clinical Pro Monthly',
    priceInr: 299,
    durationDays: 30
  },
  CLINICAL_ANNUAL: {
    id: 'CLINICAL_ANNUAL',
    name: 'Pharm.D Clerkship Annual Pass',
    priceInr: 1999,
    durationDays: 365
  }
};

function getRazorpayCredentials() {
  const keyId = (process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  return { keyId, keySecret };
}

function getRazorpayClient() {
  const { keyId, keySecret } = getRazorpayCredentials();
  if (!keyId || !keySecret) {
    return null;
  }
  return new Razorpay({ key_id: keyId, key_secret: keySecret });
}

function getOptionalAuthUserId(req) {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.split(' ')[1];
    if (!token || token === 'null' || token === 'undefined') return null;
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'pharmd_jwt_secret');
    return decoded?.id || null;
  } catch {
    return null;
  }
}

function computeExpiryDate(existingExpiry, durationDays) {
  const now = Date.now();
  const baseMs =
    existingExpiry && new Date(existingExpiry).getTime() > now
      ? new Date(existingExpiry).getTime()
      : now;
  return new Date(baseMs + durationDays * 24 * 60 * 60 * 1000);
}

async function activateUserSubscription(userId, planId, orderId) {
  const plan = SUBSCRIPTION_PLANS[planId];
  if (!plan || !userId) return null;

  const user = await User.findById(userId);
  if (!user) return null;

  const expiresAt = computeExpiryDate(user.subscriptionExpiresAt, plan.durationDays);
  user.isPremium = true;
  user.subscriptionPlan = plan.id;
  user.subscriptionStatus = 'ACTIVE';
  user.subscriptionExpiresAt = expiresAt;
  user.lastPaymentOrderId = orderId;
  await user.save();

  return {
    id: user._id,
    name: user.name,
    email: user.email,
    role: user.role,
    isPremium: Boolean(user.isPremium),
    subscriptionPlan: user.subscriptionPlan,
    subscriptionStatus: user.subscriptionStatus,
    subscriptionExpiresAt: user.subscriptionExpiresAt
  };
}

// @route   POST /api/create-order
// @desc    Create a Razorpay order via official Razorpay SDK
router.post('/create-order', async (req, res) => {
  try {
    const { keyId, keySecret } = getRazorpayCredentials();
    if (!keyId || !keySecret) {
      return res.status(500).json({
        success: false,
        message: 'Razorpay credentials are not configured on the server.'
      });
    }

    const { amount, currency = 'INR', receipt, planId } = req.body || {};
    const plan = planId ? SUBSCRIPTION_PLANS[planId] : null;
    if (planId && !plan) {
      return res.status(400).json({
        success: false,
        message: 'Invalid subscription plan selected.'
      });
    }

    const resolvedAmountPaise =
      amount !== undefined && amount !== null
        ? Math.round(Number(amount))
        : plan
          ? plan.priceInr * 100
          : NaN;

    if (!Number.isFinite(resolvedAmountPaise) || resolvedAmountPaise < 100) {
      return res.status(400).json({
        success: false,
        message: 'Amount must be at least 100 paise (INR 1.00).'
      });
    }

    const normalizedCurrency = String(currency || 'INR').trim().toUpperCase();
    const orderReceipt =
      typeof receipt === 'string' && receipt.trim()
        ? receipt.trim().slice(0, 40)
        : `rcpt_${Date.now()}`;

    const razorpay = getRazorpayClient();
    const order = await razorpay.orders.create({
      amount: resolvedAmountPaise,
      currency: normalizedCurrency,
      receipt: orderReceipt,
      notes: plan ? { planId: plan.id, planName: plan.name } : undefined
    });

    const userId = getOptionalAuthUserId(req);
    if (userId) {
      await PaymentOrder.create({
        orderId: order.id,
        userId,
        planId: plan ? plan.id : 'CLINICAL_ANNUAL',
        amountInr: Math.round(order.amount / 100),
        currency: order.currency,
        gateway: 'RAZORPAY',
        mode: keyId.startsWith('rzp_live_') ? 'RAZORPAY_LIVE' : 'RAZORPAY_TEST',
        razorpayOrderId: order.id,
        status: 'CREATED'
      }).catch((err) => {
        console.warn('[Razorpay] PaymentOrder persistence notice:', err.message);
      });
    }

    return res.status(201).json({
      success: true,
      order_id: order.id,
      amount: order.amount,
      currency: order.currency,
      key_id: keyId
    });
  } catch (error) {
    const statusCode = error?.statusCode === 401 ? 401 : 500;
    const message =
      error?.error?.description || error?.message || 'Unable to create Razorpay order.';
    return res.status(statusCode).json({
      success: false,
      message
    });
  }
});

// @route   POST /api/verify-payment
// @desc    Verify Razorpay payment signature (HMAC-SHA256) and activate subscription
router.post('/verify-payment', async (req, res) => {
  try {
    const { keySecret } = getRazorpayCredentials();
    if (!keySecret) {
      return res.status(500).json({
        success: false,
        message: 'Razorpay secret is not configured on the server.'
      });
    }

    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      planId
    } = req.body || {};

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({
        success: false,
        message: 'Missing required payment verification fields (razorpay_order_id, razorpay_payment_id, razorpay_signature).'
      });
    }

    const expectedSignature = crypto
      .createHmac('sha256', keySecret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    const providedBuf = Buffer.from(String(razorpay_signature), 'utf8');
    const expectedBuf = Buffer.from(expectedSignature, 'utf8');
    const isValid =
      providedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(providedBuf, expectedBuf);

    if (!isValid) {
      return res.status(400).json({
        success: false,
        verified: false,
        message: 'Invalid payment signature. Payment could not be verified.'
      });
    }

    const orderDoc = await PaymentOrder.findOne({
      $or: [{ razorpayOrderId: razorpay_order_id }, { orderId: razorpay_order_id }]
    });

    if (orderDoc) {
      orderDoc.status = 'CHARGED';
      orderDoc.razorpayPaymentId = razorpay_payment_id;
      orderDoc.paymentMethod = 'RAZORPAY';
      orderDoc.verifiedAt = new Date();
      await orderDoc.save();
    }

    const userId = orderDoc?.userId || getOptionalAuthUserId(req);
    const resolvedPlanId = planId || orderDoc?.planId;
    const updatedUser =
      userId && resolvedPlanId
        ? await activateUserSubscription(userId, resolvedPlanId, razorpay_order_id)
        : null;

    return res.json({
      success: true,
      verified: true,
      order_id: razorpay_order_id,
      payment_id: razorpay_payment_id,
      ...(updatedUser ? { user: updatedUser } : {})
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message || 'Unable to verify Razorpay payment.'
    });
  }
});

module.exports = router;
