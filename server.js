'use strict';

require('dotenv').config({ quiet: true });

const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');

const isProduction = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT) || 3000;

// ---------------------------------------------------------------------------
// Secrets: never hardcoded. In production the server refuses to start without
// a session secret; in development a random one is generated per run.
// ---------------------------------------------------------------------------
let sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret || sessionSecret.length < 32) {
  if (isProduction) {
    console.error('FATAL: SESSION_SECRET must be set (32+ characters) in production. Refusing to start.');
    process.exit(1);
  }
  console.warn('Warning: SESSION_SECRET is missing or short. Using a random secret for this run (sessions reset on restart).');
  sessionSecret = crypto.randomBytes(48).toString('hex');
}

const { createSessionStore } = require('./db');
const { loadUser } = require('./middleware/auth');
const { csrfProtection } = require('./middleware/csrf');
const { servePhoto } = require('./lib/photos');

const app = express();
app.disable('x-powered-by');
if (isProduction) app.set('trust proxy', 1); // Secure cookies behind the host's HTTPS proxy

// ---------------------------------------------------------------------------
// Security headers + strict Content Security Policy
// ---------------------------------------------------------------------------
const OSM_TILES = 'https://tile.openstreetmap.org';
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        scriptSrc: ["'self'"],
        scriptSrcAttr: ["'none'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:', OSM_TILES],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        ...(isProduction ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    // OSM's tile usage policy requires a Referer header, so don't use no-referrer.
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  })
);

// ---------------------------------------------------------------------------
// Body parsing (100 KB JSON limit) and sessions
// ---------------------------------------------------------------------------
app.use(express.json({ limit: '100kb' }));

app.use(
  session({
    name: 'shotspot.sid',
    secret: sessionSecret,
    store: createSessionStore(session),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: isProduction,
      maxAge: 1000 * 60 * 60 * 24 * 7, // 7 days
    },
  })
);

app.use(loadUser);

// ---------------------------------------------------------------------------
// Static frontend + uploaded photos (stored outside public/, served by a strict route)
// ---------------------------------------------------------------------------
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', maxAge: isProduction ? '1h' : 0 }));
app.get('/favicon.ico', (req, res) => res.redirect(301, '/favicon.svg'));
app.get('/uploads/:filename', servePhoto);

// ---------------------------------------------------------------------------
// API: general rate limit, CSRF on every state-changing request, then routes
// ---------------------------------------------------------------------------
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 1000,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'You are making requests too quickly. Please slow down and try again shortly.' },
});

app.use('/api', apiLimiter, csrfProtection, (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
app.get('/api/health', (req, res) => res.json({ ok: true }));
app.use('/api/auth', require('./routes/auth'));
app.use('/api/users', require('./routes/users'));
app.use('/api/spots', require('./routes/spots'));
app.use('/api', require('./routes/comments'));
app.use('/api/admin', require('./routes/admin'));

app.use('/api', (req, res) => res.status(404).json({ error: 'That API endpoint does not exist.' }));
app.use((req, res) => res.status(404).sendFile(path.join(__dirname, 'public', '404.html')));

// ---------------------------------------------------------------------------
// Error handler: friendly messages only, never stack traces or DB errors.
// ---------------------------------------------------------------------------
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  let status = 500;
  let message = 'Something went wrong on our side. Please try again.';

  if (err.expose && err.status && err.status < 500) {
    status = err.status;
    message = err.type === 'entity.too.large'
      ? 'That request is too large.'
      : err.type === 'entity.parse.failed'
        ? 'The request could not be understood.'
        : err.message;
  } else {
    console.error(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl}`, err);
  }
  if (res.headersSent) return next(err);
  res.status(status).json({ error: message });
});

app.listen(PORT, () => {
  console.log(`ShotSpot running on http://localhost:${PORT} (${isProduction ? 'production' : 'development'})`);
});
