'use strict';

// Synchronizer-token CSRF protection.
// A random token is stored in the server-side session and handed to the page via
// GET /api/auth/me. Every state-changing request (POST, PUT, PATCH, DELETE) must
// send it back in the X-CSRF-Token header. A cross-site attacker can't read the
// token, and can't set custom headers on cross-origin requests.

const crypto = require('crypto');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function getCsrfToken(req) {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  }
  return req.session.csrfToken;
}

function tokensMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function csrfProtection(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();
  const sent = req.get('X-CSRF-Token');
  if (!req.session.csrfToken || !tokensMatch(sent, req.session.csrfToken)) {
    return res.status(403).json({
      error: 'Your session has expired. Please refresh the page and try again.',
      code: 'CSRF_INVALID',
    });
  }
  next();
}

module.exports = { getCsrfToken, csrfProtection };
