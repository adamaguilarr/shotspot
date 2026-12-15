'use strict';

// Ratings + comments (feature 15a). Mounted at /api.

const express = require('express');
const { db } = require('../db');
const { requireAuth, canModify } = require('../middleware/auth');
const { parseId, validateReview } = require('../middleware/validate');
const { getSpot, getSpotOwner } = require('../lib/spots');

const router = express.Router();

const findOwnReview = db.prepare('SELECT id FROM reviews WHERE spot_id = ? AND user_id = ?');
const upsertReview = db.prepare(`
  INSERT INTO reviews (spot_id, user_id, rating, comment) VALUES (?, ?, ?, ?)
  ON CONFLICT (spot_id, user_id) DO UPDATE SET
    rating = excluded.rating,
    comment = excluded.comment,
    created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`);
const getReview = db.prepare('SELECT id, spot_id, user_id FROM reviews WHERE id = ?');
const deleteReview = db.prepare('DELETE FROM reviews WHERE id = ?');

// Create or update your one review for a spot.
router.post('/spots/:id/reviews', requireAuth, (req, res) => {
  const spotId = parseId(req.params.id);
  const spot = getSpotOwner(spotId);
  if (!spot) return res.status(404).json({ error: 'That spot could not be found. It may have been deleted.' });
  if (spot.user_id === req.user.id) {
    return res.status(400).json({ error: "You can't rate your own spot." });
  }

  const { rating, comment } = validateReview(req.body || {});
  const existed = Boolean(findOwnReview.get(spotId, req.user.id));
  upsertReview.run(spotId, req.user.id, rating, comment);

  const updated = getSpot(spotId, req.user.id);
  res.status(existed ? 200 : 201).json({
    updated: existed,
    avg_rating: updated.avg_rating,
    review_count: updated.review_count,
  });
});

// Delete a review: its author or an admin.
router.delete('/reviews/:id', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const review = getReview.get(id);
  if (!review) return res.status(404).json({ error: 'That review no longer exists.' });
  if (!canModify(req.user, review.user_id)) {
    return res.status(403).json({ error: 'You can only delete your own reviews.' });
  }
  deleteReview.run(id);
  res.json({ ok: true });
});

module.exports = router;
