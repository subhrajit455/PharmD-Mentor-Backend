const jwt = require('jsonwebtoken');
const User = require('../models/User');

const protect = async (req, res, next) => {
  let token;
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    try {
      token = req.headers.authorization.split(' ')[1];
      if (!token || token === 'null' || token === 'undefined') {
        return res.status(401).json({ success: false, message: 'Not authorized, no valid token provided' });
      }
      const decoded = jwt.verify(token, process.env.JWT_SECRET || 'pharmd_jwt_secret');
      req.user = await User.findById(decoded.id).select('-password');
      if (!req.user) {
        return res.status(401).json({ success: false, message: 'Not authorized, account not found. Please sign in again.' });
      }
      if (req.user.role === 'TEACHER' && req.user.approvalStatus && req.user.approvalStatus !== 'APPROVED') {
        return res.status(403).json({
          success: false,
          message:
            req.user.approvalStatus === 'REJECTED'
              ? 'Your faculty account request was declined by the Admin.'
              : 'Your faculty account is pending Admin approval.'
        });
      }
      return next();
    } catch (error) {
      return res.status(401).json({ success: false, message: 'Not authorized, token validation failed' });
    }
  }

  return res.status(401).json({ success: false, message: 'Not authorized, token missing' });
};

const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: `User role '${req.user ? req.user.role : 'Guest'}' is not authorized to access this resource`
      });
    }
    next();
  };
};

module.exports = { protect, authorize };

