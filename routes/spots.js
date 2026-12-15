'use strict';

const express = require('express');
const { db, TAGS } = require('../db');
const { requireAuth, canModify } = require('../middleware/auth');
const { validateSpotInput, parseId, parseCoordinate, cleanText, escapeLike, ValidationError } = require('../middleware/validate');
const { photoUpload, savePhoto, deletePhoto } = require('../lib/photos');
const { SPOT_SELECT, formatSpot, getSpot, getSpotOwner, haversineKm, setSpotTags, deleteSpot } = require('../lib/spots');

const router = express.Router();

// Sort keys come from this allowlist; user input is never placed into SQL.
const SORTS = {
  newest: 's.created_at DESC, s.id DESC',
  oldest: 's.created_at ASC, s.id ASC',
  rating: 'avg_rating IS NULL, avg_rating DESC, review_count DESC, s.id DESC',
  title: 's.title COLLATE NOCASE ASC, s.id ASC',
  distance: 's.id DESC', // re-sorted in JS by Haversine distance below
};
const MAX_RESULTS = 500;

function readList(value) {
  if (value === undefined) return [];
  const parts = Array.isArray(value) ? value : String(value).split(',');
  return parts.map((p) => String(p).trim()).filter(Boolean);
}

// ---------------------------------------------------------------------------
// GET /api/spots?q=&tags=sunset,urban&sort=newest|oldest|rating|title|distance&lat=&lng=
// ---------------------------------------------------------------------------
router.get('/', (req, res) => {
  const viewerId = req.user ? req.user.id : 0;
  const where = [];
  const params = [viewerId];

  const q = cleanText(typeof req.query.q === 'string' ? req.query.q : '').slice(0, 100);
  if (q) {
    const like = `%${escapeLike(q)}%`;
    where.push("(s.title LIKE ? ESCAPE '\\' OR s.description LIKE ? ESCAPE '\\')");
    params.push(like, like);
  }

  // Tag filter (match ANY selected tag). Only allowlisted names; one "?" per tag.
  const tags = [...new Set(readList(req.query.tags))].filter((t) => TAGS.includes(t));
  if (tags.length) {
    where.push(
      `s.id IN (SELECT st.spot_id FROM spot_tags st JOIN tags t ON t.id = st.tag_id
                WHERE t.name IN (${tags.map(() => '?').join(', ')}))`
    );
    params.push(...tags);
  }

  const sortKey = Object.hasOwn(SORTS, req.query.sort) ? req.query.sort : 'newest';
  let origin = null;
  if (req.query.lat !== undefined && req.query.lng !== undefined) {
    origin = {
      lat: parseCoordinate(req.query.lat, -90, 90, 'latitude'),
      lng: parseCoordinate(req.query.lng, -180, 180, 'longitude'),
    };
  }
  if (sortKey === 'distance' && !origin) throw new ValidationError('Your location is needed to sort by distance.');

  const sql = `${SPOT_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${SORTS[sortKey]} LIMIT ${MAX_RESULTS}`;
  let rows = db.prepare(sql).all(...params);

  if (origin) {
    for (const row of rows) row.distance_km = Math.round(haversineKm(origin.lat, origin.lng, row.lat, row.lng) * 10) / 10;
    if (sortKey === 'distance') rows = rows.sort((a, b) => a.distance_km - b.distance_km);
  }

  const total = db.prepare('SELECT COUNT(*) AS n FROM spots').get().n;
  res.json({ spots: rows.map(formatSpot), total, tags: TAGS });
});

router.get('/tags', (req, res) => res.json({ tags: TAGS }));

// ---------------------------------------------------------------------------
// Favorites (feature 14)
// ---------------------------------------------------------------------------
const favoriteSpots = db.prepare(
  `${SPOT_SELECT} JOIN favorites fav ON fav.spot_id = s.id AND fav.user_id = ? ORDER BY fav.created_at DESC`
);
router.get('/favorites', requireAuth, (req, res) => {
  res.json({ spots: favoriteSpots.all(req.user.id, req.user.id).map(formatSpot) });
});

const addFavorite = db.prepare('INSERT OR IGNORE INTO favorites (user_id, spot_id) VALUES (?, ?)');
const removeFavorite = db.prepare('DELETE FROM favorites WHERE user_id = ? AND spot_id = ?');

router.put('/:id/favorite', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  if (!getSpotOwner(id)) return res.status(404).json({ error: 'That spot no longer exists.' });
  addFavorite.run(req.user.id, id);
  res.json({ is_favorite: true });
});

router.delete('/:id/favorite', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  removeFavorite.run(req.user.id, id);
  res.json({ is_favorite: false });
});

// ---------------------------------------------------------------------------
// Single spot with its reviews (feature 8 detail panel)
// ---------------------------------------------------------------------------
const spotReviews = db.prepare(`
  SELECT r.id, r.rating, r.comment, r.created_at, r.user_id, u.username
  FROM reviews r JOIN users u ON u.id = r.user_id
  WHERE r.spot_id = ? ORDER BY r.created_at DESC, r.id DESC`);

router.get('/:id', (req, res) => {
  const id = parseId(req.params.id);
  const viewerId = req.user ? req.user.id : 0;
  const spot = getSpot(id, viewerId);
  if (!spot) return res.status(404).json({ error: 'That spot could not be found. It may have been deleted.' });

  const reviews = spotReviews.all(id).map((r) => ({
    id: r.id,
    rating: r.rating,
    comment: r.comment,
    created_at: r.created_at,
    user: { id: r.user_id, username: r.username },
  }));
  res.json({ spot, reviews });
});

// ---------------------------------------------------------------------------
// Create (feature 6 + 7)
// ---------------------------------------------------------------------------
const insertSpot = db.prepare(
  'INSERT INTO spots (user_id, title, description, lat, lng, photo_filename) VALUES (?, ?, ?, ?, ?, ?)'
);

router.post('/', requireAuth, photoUpload, async (req, res) => {
  const input = validateSpotInput(req.body || {}, TAGS);
  const photo = req.file ? await savePhoto(req.file) : null;

  let id;
  try {
    id = db.transaction(() => {
      const info = insertSpot.run(req.user.id, input.title, input.description, input.lat, input.lng, photo);
      setSpotTags(info.lastInsertRowid, input.tags);
      return info.lastInsertRowid;
    })();
  } catch (err) {
    await deletePhoto(photo); // don't leave orphaned files
    throw err;
  }
  res.status(201).json({ spot: getSpot(id, req.user.id) });
});

// ---------------------------------------------------------------------------
// Update (feature 9). Ownership is checked BEFORE the upload is parsed.
// ---------------------------------------------------------------------------
function loadOwnedSpot(req, res, next) {
  const id = parseId(req.params.id);
  const spot = getSpotOwner(id);
  if (!spot) return res.status(404).json({ error: 'That spot could not be found. It may have been deleted.' });
  if (!canModify(req.user, spot.user_id)) {
    return res.status(403).json({ error: 'You can only change spots you created.' });
  }
  req.spot = spot;
  next();
}

const updateSpot = db.prepare(`
  UPDATE spots SET title = ?, description = ?, lat = ?, lng = ?, photo_filename = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE id = ?`);

router.put('/:id', requireAuth, loadOwnedSpot, photoUpload, async (req, res) => {
  const body = req.body || {};
  const input = validateSpotInput(body, TAGS);
  const oldPhoto = req.spot.photo_filename;

  let newPhoto = oldPhoto;
  if (req.file) newPhoto = await savePhoto(req.file);
  else if (body.removePhoto === 'true' || body.removePhoto === true) newPhoto = null;

  try {
    db.transaction(() => {
      updateSpot.run(input.title, input.description, input.lat, input.lng, newPhoto, req.spot.id);
      setSpotTags(req.spot.id, input.tags);
    })();
  } catch (err) {
    if (newPhoto !== oldPhoto) await deletePhoto(newPhoto);
    throw err;
  }
  if (oldPhoto && newPhoto !== oldPhoto) await deletePhoto(oldPhoto); // replaced or removed

  res.json({ spot: getSpot(req.spot.id, req.user.id) });
});

// ---------------------------------------------------------------------------
// Delete (feature 10)
// ---------------------------------------------------------------------------
router.delete('/:id', requireAuth, loadOwnedSpot, async (req, res) => {
  await deleteSpot(req.spot);
  res.json({ ok: true });
});

module.exports = router;
