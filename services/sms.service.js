const crypto = require('crypto');

const OTP_SECRET = process.env.JWT_SECRET || 'pharmd_jwt_secret';

/**
 * Normalize Indian mobile input (10-digit, 0-prefixed, 91-prefixed, or +91) to canonical E.164 (+91XXXXXXXXXX).
 */
function normalizeIndianPhone(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  let local10 = '';

  if (digits.length === 10) {
    local10 = digits;
  } else if (digits.length === 11 && digits.startsWith('0')) {
    local10 = digits.slice(1);
  } else if (digits.length === 12 && digits.startsWith('91')) {
    local10 = digits.slice(2);
  }

  if (!/^[6-9]\d{9}$/.test(local10)) {
    return { valid: false, error: 'Enter a valid 10-digit Indian mobile number starting with 6-9.' };
  }

  return {
    valid: true,
    local10,
    e164: `+91${local10}`,
    masked: `+91 ${local10.slice(0, 2)}******${local10.slice(-2)}`
  };
}

function generateNumericOtp(length = 6) {
  const min = Math.pow(10, length - 1);
  const max = Math.pow(10, length);
  return String(crypto.randomInt(min, max));
}

function hashOtp(phone, otp) {
  return crypto
    .createHmac('sha256', OTP_SECRET)
    .update(`${phone}:${otp}`)
    .digest('hex');
}

function verifyOtpHash(phone, otp, storedHash) {
  if (!otp || !storedHash) return false;
  const candidate = hashOtp(phone, String(otp).trim());
  const a = Buffer.from(candidate, 'hex');
  const b = Buffer.from(String(storedHash), 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Dispatch an OTP SMS via configured provider (MSG91, Fast2SMS, Twilio, Webhook) or sandbox preview fallback.
 */
async function sendOtpSms({ phone, local10, otp, expiryMinutes = 5 }) {
  const provider = String(process.env.OTP_SMS_PROVIDER || '').trim().toLowerCase();
  const text = `Your PharmD Mentor verification code is ${otp}. Valid for ${expiryMinutes} minutes. Do not share this code with anyone.`;

  if (provider === 'msg91' && process.env.MSG91_AUTH_KEY && process.env.MSG91_TEMPLATE_ID) {
    const mobile = phone.replace(/^\+/, '');
    const res = await fetch(`https://control.msg91.com/api/v5/otp?template_id=${encodeURIComponent(process.env.MSG91_TEMPLATE_ID)}&mobile=${encodeURIComponent(mobile)}&otp=${encodeURIComponent(otp)}`, {
      method: 'POST',
      headers: {
        authkey: process.env.MSG91_AUTH_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ OTP: otp })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.type === 'error') {
      throw new Error(data.message || 'MSG91 SMS delivery failed');
    }
    return { delivered: true, channel: 'MSG91' };
  }

  if (provider === 'fast2sms' && process.env.FAST2SMS_API_KEY) {
    const res = await fetch('https://www.fast2sms.com/dev/bulkV2', {
      method: 'POST',
      headers: {
        authorization: process.env.FAST2SMS_API_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        route: process.env.FAST2SMS_ROUTE || 'otp',
        variables_values: otp,
        numbers: local10
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.return === false) {
      throw new Error(data.message || 'Fast2SMS OTP delivery failed');
    }
    return { delivered: true, channel: 'FAST2SMS' };
  }

  if (
    provider === 'twilio' &&
    process.env.TWILIO_ACCOUNT_SID &&
    process.env.TWILIO_AUTH_TOKEN &&
    process.env.TWILIO_FROM_NUMBER
  ) {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const auth = Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64');
    const body = new URLSearchParams({
      To: phone,
      From: process.env.TWILIO_FROM_NUMBER,
      Body: text
    });
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: body.toString()
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.message || 'Twilio SMS delivery failed');
    }
    return { delivered: true, channel: 'TWILIO' };
  }

  if (provider === 'webhook' && process.env.OTP_SMS_WEBHOOK_URL) {
    const res = await fetch(process.env.OTP_SMS_WEBHOOK_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(process.env.OTP_SMS_WEBHOOK_SECRET
          ? { 'X-Webhook-Secret': process.env.OTP_SMS_WEBHOOK_SECRET }
          : {})
      },
      body: JSON.stringify({ phone, local10, message: text, otp, expiryMinutes })
    });
    if (!res.ok) {
      throw new Error(`SMS webhook returned HTTP ${res.status}`);
    }
    return { delivered: true, channel: 'WEBHOOK' };
  }

  if (provider && provider !== 'sandbox') {
    throw new Error(`SMS provider '${provider}' is selected but required credentials are missing.`);
  }

  if (process.env.ALLOW_SANDBOX_OTP === 'false') {
    throw new Error('SMS OTP gateway is not configured on the server.');
  }

  console.info(`[OTP Sandbox] Generated verification code for ${phone.slice(0, 5)}******${phone.slice(-2)}`);
  return {
    delivered: true,
    channel: 'SANDBOX',
    previewOtp: otp
  };
}

module.exports = {
  normalizeIndianPhone,
  generateNumericOtp,
  hashOtp,
  verifyOtpHash,
  sendOtpSms
};
