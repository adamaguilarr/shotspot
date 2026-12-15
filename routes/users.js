'use strict';

const express = require('express');
const { db } = require('../db');
const { requireAuth, publicUser } = require('../middleware/auth');
const { validateBio, ValidationError } = require('../middleware/validate');
const { SPOT_SELECT, formatSpot } = require('../lib/spots');

const router = express.Router();

const findUser = db.prepare('SELECT id, username, role, bio, created_at FROM users WHERE username = ?');
const userSpots = db.prepare(`${SPOT_SELECT} WHERE s.user_id = ? ORDER BY s.created_at DESC, s.id DESC`);
const updateBio = db.prepare('UPDATE users SET bio = ? WHERE id = ?');
const getUser = db.prepare('SELECT id, username, role, bio, created_at FROM users WHERE id = ?');

// Edit your own bio. The user comes from the session, never from the request.
router.put('/me', requireAuth, (req, res) => {
  const bio = validateBio((req.body || {}).bio);
  updateBio.run(bio, req.user.id);
  res.json({ user: publicUser(getUser.get(req.user.id)) });
});

// Public, read-only profile with the user's spots.
router.get('/:username', (req, res) => {
  const { username } = req.params;
  if (!/^[a-zA-Z0-9_]{3,25}$/.test(username)) throw new ValidationError('User not found.', 404);
  const user = findUser.get(username);
  if (!user) return res.status(404).json({ error: 'User not found.' });

  const viewerId = req.user ? req.user.id : 0;
  res.json({
    user: { username: user.username, role: user.role, bio: user.bio, created_at: user.created_at },
    isOwn: viewerId === user.id,
    spots: userSpots.all(viewerId, user.id).map(formatSpot),
  });
});

module.exports = router;
