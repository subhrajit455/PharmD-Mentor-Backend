
require('dotenv').config();

const express = require('express');
const cors = require('cors');
const connectDB = require('./config/db');

// Connect to MongoDB
connectDB();

const app = express();

// ==========================================
// CORS CONFIGURATION
// ==========================================

const allowedOrigins = (process.env.CLIENT_URL || '')
  .split(',')
  .map((origin) => origin.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const isLocalDevelopmentOrigin = (origin) => {
  if (process.env.NODE_ENV !== 'development') {
    return false;
  }

  try {
    const { protocol, hostname } = new URL(origin);
    return (
      ['http:', 'https:'].includes(protocol) &&
      ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
    );
  } catch {
    return false;
  }
};

console.log('[CORS] Allowed Origins:', allowedOrigins);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests without an Origin header
      // (curl, Postman, server-to-server, etc.)
      if (!origin) {
        return callback(null, true);
      }

      const normalizedOrigin = origin.replace(/\/+$/, '');

      if (
        allowedOrigins.includes(normalizedOrigin) ||
        isLocalDevelopmentOrigin(normalizedOrigin)
      ) {
        return callback(null, true);
      }

      console.warn(`[CORS Blocked]: ${origin}`);

      return callback(
        new Error(`CORS policy: Origin ${origin} is not allowed`)
      );
    },

    credentials: true,

    methods: [
      'GET',
      'POST',
      'PUT',
      'PATCH',
      'DELETE',
      'OPTIONS',
      'HEAD',
    ],

    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Requested-With',
      'Accept',
      'Origin',
      'Access-Control-Request-Method',
      'Access-Control-Request-Headers',
    ],

    exposedHeaders: ['Content-Range', 'X-Content-Range'],

    maxAge: 86400,
  })
);

// ==========================================
// BODY PARSERS
// ==========================================

app.use(express.json({ limit: '30mb' }));
app.use(express.urlencoded({ limit: '30mb', extended: true }));

// ==========================================
// HEALTH CHECK
// ==========================================

app.get('/api/health', (req, res) => {
  res.json({
    status: 'online',
    portal: 'Pharm.D (Doctor of Pharmacy) Educational Portal',
    timestamp: new Date().toISOString(),
  });
});

// ==========================================
// API ROUTES
// ==========================================

app.use('/api/auth', require('./routes/auth.routes'));
app.use('/api/colleges', require('./routes/college.routes'));
app.use('/api/subjects', require('./routes/subject.routes'));
app.use('/api/reactions', require('./routes/reaction.routes'));
app.use('/api/questions', require('./routes/question.routes'));
app.use('/api/cases', require('./routes/case.routes'));
app.use('/api/payments', require('./routes/payment.routes'));
app.use('/api', require('./routes/razorpay.routes'));
app.use('/api/audit-logs', require('./routes/audit.routes'));
app.use('/api/dashboard', require('./routes/dashboard.routes'));
app.use('/api/chat', require('./routes/chat.routes'));

// ==========================================
// 404 HANDLER
// ==========================================

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `Route ${req.originalUrl} not found`,
  });
});

// ==========================================
// ERROR HANDLER
// ==========================================

app.use((err, req, res, next) => {
  console.error('[Unhandled Error]:', err.stack);

  // Handle CORS errors separately
  if (err.message?.startsWith('CORS policy:')) {
    return res.status(403).json({
      success: false,
      message: err.message,
    });
  }

  res.status(500).json({
    success: false,
    message: err.message || 'Internal Server Error',
  });
});

// ==========================================
// START SERVER
// ==========================================

const PORT = process.env.PORT || 5000;

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[PharmD Mentor Backend]: Running on port ${PORT}`);
});
