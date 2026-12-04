const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const PaymentOrder = require('../models/PaymentOrder');
const User = require('../models/User');
const { protect } = require('../middleware/auth');

const SUBSCRIPTION_PLANS = {
  CLINICAL_MONTHLY: {
    id: 'CLINICAL_MONTHLY',
    name: 'Clinical Pro Monthly',
    priceInr: 299,
    durationDays: 30,
    badge: 'Flexible',
    description: 'Full access to Bedside Diagnosis Guide, Case Logbook, Lab Reference (338), and Ward Vignettes.'
  },
  CLINICAL_ANNUAL: {
    id: 'CLINICAL_ANNUAL',
    name: 'Pharm.D Clerkship Annual Pass',
    priceInr: 1999,
    durationDays: 365,
    badge: 'Best Value',
    description: 'Full 12-month clinical access across rotations, PDF casewise exports, and ward workups.'
  }
};

function hasJuspayLiveCredentials() {
  return Boolean(process.env.JUSPAY_API_KEY && process.env.JUSPAY_MERCHANT_ID);
}

function getJuspayBaseUrl() {
  return (process.env.JUSPAY_BASE_URL || 'https://smartgatewayuat.hdfcbank.com').replace(/\/+$/, '');
}

function buildJuspayAuthHeader() {
  const raw = `${process.env.JUSPAY_API_KEY}:`;
  return `Basic ${Buffer.from(raw, 'utf8').toString('base64')}`;
}

function computeExpiryDate(existingExpiry, durationDays) {
  const now = Date.now();
  const baseMs = existingExpiry && new Date(existingExpiry).getTime() > now
    ? new Date(existingExpiry).getTime()
    : now;
  return new Date(baseMs + durationDays * 24 * 60 * 60 * 1000);
}

async function activateUserSubscription(userId, planId, orderId) {
  const plan = SUBSCRIPTION_PLANS[planId];
  if (!plan) throw new Error('Invalid subscription plan');

  const user = await User.findById(userId);
  if (!user) throw new Error('User not found');

  const expiresAt = computeExpiryDate(user.subscriptionExpiresAt, plan.durationDays);
  user.isPremium = true;
  user.subscriptionPlan = plan.id;
  user.subscriptionStatus = 'ACTIVE';
  user.subscriptionExpiresAt = expiresAt;
  user.lastPaymentOrderId = orderId;
  await user.save();

  return user;
}

// @route   GET /api/payments/plans
// @desc    Return subscription plans metadata
router.get('/plans', (req, res) => {
  res.json({
    success: true,
    gateway: 'RAZORPAY',
    liveGatewayConfigured: Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET),
    plans: Object.values(SUBSCRIPTION_PLANS)
  });
});

// @route   GET /api/payments/status
// @desc    Get current user subscription status & recent Juspay orders
router.get('/status', protect, async (req, res) => {
  try {
    const user = req.user;
    const isExpired =
      Boolean(user.isPremium && user.subscriptionExpiresAt && new Date(user.subscriptionExpiresAt) <= new Date());

    if (isExpired && user.subscriptionStatus === 'ACTIVE') {
      await User.findByIdAndUpdate(user._id, {
        isPremium: false,
        subscriptionStatus: 'EXPIRED'
      });
    }

    const recentOrders = await PaymentOrder.find({ userId: user._id })
      .sort({ createdAt: -1 })
      .limit(10)
      .lean();

    res.json({
      success: true,
      isPremium: isExpired ? false : Boolean(user.isPremium),
      subscriptionPlan: user.subscriptionPlan || 'FREE',
      subscriptionStatus: isExpired ? 'EXPIRED' : user.subscriptionStatus || 'INACTIVE',
      subscriptionExpiresAt: user.subscriptionExpiresAt || null,
      orders: recentOrders
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/payments/juspay/create-order
// @desc    Create a server-side Juspay Express Checkout session/order
router.post('/juspay/create-order', protect, async (req, res) => {
  try {
    const { planId = 'CLINICAL_ANNUAL', returnUrl } = req.body || {};
    const plan = SUBSCRIPTION_PLANS[planId];
    if (!plan) {
      return res.status(400).json({ success: false, message: 'Invalid subscription plan selected.' });
    }

    const orderId = `PMJSP${Date.now()}${Math.floor(Math.random() * 900 + 100)}`;
    const liveConfigured = hasJuspayLiveCredentials();

    let juspaySession = null;
    if (liveConfigured) {
      const targetReturnUrl =
        returnUrl ||
        `${req.protocol}://${req.get('host')}/cases?juspay_order_id=${encodeURIComponent(orderId)}`;

      const sessionRes = await fetch(`${getJuspayBaseUrl()}/session`, {
        method: 'POST',
        headers: {
          Authorization: buildJuspayAuthHeader(),
          'Content-Type': 'application/json',
          'x-merchantid': process.env.JUSPAY_MERCHANT_ID
        },
        body: JSON.stringify({
          order_id: orderId,
          amount: String(plan.priceInr.toFixed(2)),
          customer_id: String(req.user._id),
          customer_email: req.user.email,
          payment_page_client_id:
            process.env.JUSPAY_PAYMENT_PAGE_CLIENT_ID || process.env.JUSPAY_MERCHANT_ID,
          action: 'paymentPage',
          return_url: targetReturnUrl,
          description: `PharmD Mentor - ${plan.name}`,
          currency: 'INR'
        })
      });

      const sessionJson = await sessionRes.json().catch(() => ({}));
      if (!sessionRes.ok) {
        return res.status(502).json({
          success: false,
          message: sessionJson?.error_message || sessionJson?.message || 'Unable to initiate Juspay checkout session.'
        });
      }
      juspaySession = sessionJson;
    }

    const orderDoc = await PaymentOrder.create({
      orderId,
      userId: req.user._id,
      planId: plan.id,
      amountInr: plan.priceInr,
      currency: 'INR',
      gateway: 'JUSPAY',
      mode: liveConfigured ? 'JUSPAY_LIVE' : 'JUSPAY_SANDBOX',
      juspaySessionId: juspaySession?.id || `jsp_sess_${orderId}`,
      status: 'CREATED'
    });

    res.status(201).json({
      success: true,
      mode: orderDoc.mode,
      order: {
        orderId: orderDoc.orderId,
        planId: orderDoc.planId,
        planName: plan.name,
        amountInr: orderDoc.amountInr,
        currency: orderDoc.currency,
        gateway: 'JUSPAY',
        merchantId: process.env.JUSPAY_MERCHANT_ID || 'PHARMD_MENTOR_JUSPAY',
        sessionId: orderDoc.juspaySessionId,
        paymentUrl: juspaySession?.payment_links?.web || null
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/payments/juspay/verify
// @desc    Verify Juspay order status and activate Clinical Premium subscription
router.post('/juspay/verify', protect, async (req, res) => {
  try {
    const { orderId, paymentMethod = 'UPI' } = req.body || {};
    if (!orderId) {
      return res.status(400).json({ success: false, message: 'orderId is required.' });
    }

    const order = await PaymentOrder.findOne({ orderId });
    if (!order) {
      return res.status(404).json({ success: false, message: 'Payment order not found.' });
    }

    if (String(order.userId) !== String(req.user._id)) {
      return res.status(403).json({ success: false, message: 'Not authorized to verify this payment order.' });
    }

    if (order.status === 'CHARGED') {
      const existingUser = await User.findById(req.user._id).select('-password');
      return res.json({
        success: true,
        alreadyVerified: true,
        order,
        user: existingUser
      });
    }

    if (order.mode === 'JUSPAY_LIVE') {
      if (!hasJuspayLiveCredentials()) {
        return res.status(500).json({ success: false, message: 'Juspay merchant credentials are missing.' });
      }
      const statusRes = await fetch(
        `${getJuspayBaseUrl()}/orders/${encodeURIComponent(order.orderId)}`,
        {
          method: 'GET',
          headers: {
            Authorization: buildJuspayAuthHeader(),
            'x-merchantid': process.env.JUSPAY_MERCHANT_ID,
            'Content-Type': 'application/x-www-form-urlencoded'
          }
        }
      );
      const statusData = await statusRes.json().catch(() => ({}));
      const gatewayStatus = String(statusData?.status || '').toUpperCase();
      if (!statusRes.ok || gatewayStatus !== 'CHARGED') {
        order.status = gatewayStatus === 'FAILED' ? 'FAILED' : 'PENDING_VBV';
        await order.save();
        return res.status(402).json({
          success: false,
          message: `Juspay payment status is ${gatewayStatus || 'PENDING'}. Complete payment to unlock Clinical Premium.`,
          gatewayStatus
        });
      }
      order.juspayTxnId = statusData?.txn_id || statusData?.txn_uuid || `JSP-${Date.now()}`;
      order.paymentMethod = statusData?.payment_method_type || paymentMethod;
    } else {
      order.juspayTxnId = `JSPSBX-${Date.now()}-${Math.floor(Math.random() * 900 + 100)}`;
      order.paymentMethod = String(paymentMethod || 'UPI').slice(0, 40);
    }

    order.status = 'CHARGED';
    order.verifiedAt = new Date();
    await order.save();

    const updatedUser = await activateUserSubscription(order.userId, order.planId, order.orderId);
    const safeUser = updatedUser.toObject();
    delete safeUser.password;

    res.json({
      success: true,
      order,
      user: {
        id: safeUser._id,
        ...safeUser
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/payments/juspay/webhook
// @desc    Juspay server-to-server payment webhook with HMAC-SHA256 verification
router.post('/juspay/webhook', async (req, res) => {
  try {
    const responseKey = process.env.JUSPAY_RESPONSE_KEY;
    if (responseKey && req.body?.signature) {
      const payload = Object.keys(req.body)
        .filter((k) => k !== 'signature' && k !== 'signature_algorithm')
        .sort()
        .map((k) => `${k}=${req.body[k]}`)
        .join('&');
      const expected = crypto
        .createHmac('sha256', responseKey)
        .update(encodeURIComponent(payload))
        .digest('base64');
      const sigBuf = Buffer.from(String(req.body.signature));
      const expBuf = Buffer.from(expected);
      if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        return res.status(401).json({ success: false, message: 'Invalid webhook signature' });
      }
    }

    const content = req.body?.content?.order || req.body;
    const orderId = content?.order_id;
    const status = String(content?.status || '').toUpperCase();

    if (orderId) {
      const order = await PaymentOrder.findOne({ orderId });
      if (order && status === 'CHARGED' && order.status !== 'CHARGED') {
        order.status = 'CHARGED';
        order.juspayTxnId = content?.txn_id || `JSPWH-${Date.now()}`;
        order.paymentMethod = content?.payment_method_type || order.paymentMethod || 'JUSPAY';
        order.verifiedAt = new Date();
        await order.save();
        await activateUserSubscription(order.userId, order.planId, order.orderId);
      }
    }

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
