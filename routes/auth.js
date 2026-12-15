'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const { rateLimit } = require('express-rate-limit');
const { db, BCRYPT_COST } = require('../db');
const { getCsrfToken } = require('../middleware/csrf');
const { publicUser } = require('../middleware/auth');
const { validateUsername, validatePassword, ValidationError } = require('../middleware/validate');

const router = express.Router();

const COOKIE_NAME = 'shotspot.sid';
const GENERIC_LOGIN_ERROR = 'Invalid username or password.';
// Compared against when the username doesn't exist, so response timing doesn't reveal which usernames exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password-' + Date.now(), BCRYPT_COST);

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skipSuccessfulRequests: true, // only failed attempts count
  message: { error: 'Too many login attempts. Please wait 15 minutes and try again.' },
});

const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many accounts created from this network. Please try again later.' },
});

const findByUsername = db.prepare('SELECT * FROM users WHERE username = ?');
const insertUser = db.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)');
const getUser = db.prepare('SELECT id, username, role, bio, is_banned, created_at FROM users WHERE id = ?');

/** New session ID on every login/registration (prevents session fixation). */
function startSession(req, userId) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.userId = userId;
      const csrfToken = getCsrfToken(req);
      req.session.save((saveErr) => (saveErr ? reject(saveErr) : resolve(csrfToken)));
    });
  });
}

// Current user (or null) plus the CSRF token the page needs for writes.
router.get('/me', (req, res) => {
  res.json({ user: publicUser(req.user), csrfToken: getCsrfToken(req) });
});

router.post('/register', registerLimiter, async (req, res) => {
  const body = req.body || {};
  const username = validateUsername(body.username);
  const password = validatePassword(body.password);

  if (findByUsername.get(username)) {
    return res.status(409).json({ error: 'That username is already taken. Please choose another.' });
  }

  const hash = await bcrypt.hash(password, BCRYPT_COST);
  let info;
  try {
    info = insertUser.run(username, hash);
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ error: 'That username is already taken. Please choose another.' });
    }
    throw err;
  }

  const csrfToken = await startSession(req, info.lastInsertRowid);
  res.status(201).json({ user: publicUser(getUser.get(info.lastInsertRowid)), csrfToken });
});

router.post('/login', loginLimiter, async (req, res) => {
  const body = req.body || {};
  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!username || !password || username.length > 25 || password.length > 64) {
    throw new ValidationError(GENERIC_LOGIN_ERROR, 401);
  }

  const user = findByUsername.get(username);
  const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok) return res.status(401).json({ error: GENERIC_LOGIN_ERROR });
  if (user.is_banned) {
    return res.status(403).json({ error: 'This account has been suspended. Contact an administrator.' });
  }

  const csrfToken = await startSession(req, user.id);
  res.json({ user: publicUser(user), csrfToken });
});

router.post('/logout', (req, res, next) => {
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie(COOKIE_NAME, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
    });
    res.json({ ok: true });
  });
});

module.exports = router;
