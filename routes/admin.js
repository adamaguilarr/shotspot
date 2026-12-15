'use strict';

// Admin panel API (feature 15b). Every route requires an authenticated admin;
// the guard is applied to the whole router in server.js and again here.

const express = require('express');
const { db } = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { parseId, ValidationError } = require('../middleware/validate');
const { getSpotOwner, deleteSpot } = require('../lib/spots');

const router = express.Router();
router.use(requireAuth, requireAdmin);

const listUsers = db.prepare(`
  SELECT u.id, u.username, u.role, u.is_banned, u.created_at,
         (SELECT COUNT(*) FROM spots s WHERE s.user_id = u.id) AS spot_count,
         (SELECT COUNT(*) FROM reviews r WHERE r.user_id = u.id) AS review_count
  FROM users u ORDER BY u.created_at DESC, u.id DESC`);
const listSpots = db.prepare(`
  SELECT s.id, s.title, s.created_at, u.username AS owner,
         (SELECT COUNT(*) FROM reviews r WHERE r.spot_id = s.id) AS review_count
  FROM spots s JOIN users u ON u.id = s.user_id ORDER BY s.created_at DESC, s.id DESC`);
const listReviews = db.prepare(`
  SELECT r.id, r.rating, r.comment, r.created_at, r.spot_id, s.title AS spot_title, u.username
  FROM reviews r JOIN spots s ON s.id = r.spot_id JOIN users u ON u.id = r.user_id
  ORDER BY r.created_at DESC, r.id DESC`);
const getUser = db.prepare('SELECT id, username, role, is_banned FROM users WHERE id = ?');
const setBanned = db.prepare('UPDATE users SET is_banned = ? WHERE id = ?');
const setRole = db.prepare('UPDATE users SET role = ? WHERE id = ?');
const getReview = db.prepare('SELECT id FROM reviews WHERE id = ?');
const deleteReview = db.prepare('DELETE FROM reviews WHERE id = ?');

router.get('/users', (req, res) => {
  res.json({ users: listUsers.all().map((u) => ({ ...u, is_banned: Boolean(u.is_banned) })) });
});
router.get('/spots', (req, res) => res.json({ spots: listSpots.all() }));
router.get('/reviews', (req, res) => res.json({ reviews: listReviews.all() }));

function loadTargetUser(req) {
  const id = parseId(req.params.id);
  if (id === req.user.id) throw new ValidationError("You can't change your own account from the admin panel.", 400);
  const user = getUser.get(id);
  if (!user) throw new ValidationError('That user no longer exists.', 404);
  return user;
}

router.put('/users/:id/ban', (req, res) => {
  const user = loadTargetUser(req);
  const banned = (req.body || {}).banned;
  if (typeof banned !== 'boolean') throw new ValidationError('Invalid ban value.');
  setBanned.run(banned ? 1 : 0, user.id);
  res.json({ user: { ...user, is_banned: banned } });
});

router.put('/users/:id/role', (req, res) => {
  const user = loadTargetUser(req);
  const role = (req.body || {}).role;
  if (role !== 'user' && role !== 'admin') throw new ValidationError('Role must be "user" or "admin".');
  setRole.run(role, user.id);
  res.json({ user: { ...user, role } });
});

router.delete('/spots/:id', async (req, res) => {
  const spot = getSpotOwner(parseId(req.params.id));
  if (!spot) return res.status(404).json({ error: 'That spot no longer exists.' });
  await deleteSpot(spot);
  res.json({ ok: true });
});

router.delete('/reviews/:id', (req, res) => {
  const id = parseId(req.params.id);
  if (!getReview.get(id)) return res.status(404).json({ error: 'That review no longer exists.' });
  deleteReview.run(id);
  res.json({ ok: true });
});

module.exports = router;
