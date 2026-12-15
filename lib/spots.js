'use strict';

const { db, TAGS } = require('../db');
const { deletePhoto } = require('./photos');

const SPOT_SELECT = `
  SELECT s.id, s.user_id, s.title, s.description, s.lat, s.lng, s.photo_filename,
         s.created_at, s.updated_at, u.username AS owner_username,
         (SELECT ROUND(AVG(r.rating), 1) FROM reviews r WHERE r.spot_id = s.id) AS avg_rating,
         (SELECT COUNT(*) FROM reviews r WHERE r.spot_id = s.id) AS review_count,
         (SELECT group_concat(t.name) FROM spot_tags st JOIN tags t ON t.id = st.tag_id
           WHERE st.spot_id = s.id) AS tag_list,
         EXISTS (SELECT 1 FROM favorites f WHERE f.spot_id = s.id AND f.user_id = ?) AS is_favorite
  FROM spots s
  JOIN users u ON u.id = s.user_id`;

function formatSpot(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    lat: row.lat,
    lng: row.lng,
    photo_url: row.photo_filename ? `/uploads/${row.photo_filename}` : null,
    owner: { id: row.user_id, username: row.owner_username },
    avg_rating: row.avg_rating === null ? null : Number(row.avg_rating),
    review_count: row.review_count,
    tags: row.tag_list ? row.tag_list.split(',').sort((a, b) => TAGS.indexOf(a) - TAGS.indexOf(b)) : [],
    is_favorite: Boolean(row.is_favorite),
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...(row.distance_km !== undefined ? { distance_km: row.distance_km } : {}),
  };
}

const getSpotRow = db.prepare(`${SPOT_SELECT} WHERE s.id = ?`);
function getSpot(id, viewerId = 0) {
  const row = getSpotRow.get(viewerId || 0, id);
  return row ? formatSpot(row) : null;
}

const getOwnerStmt = db.prepare('SELECT id, user_id, photo_filename FROM spots WHERE id = ?');
function getSpotOwner(id) {
  return getOwnerStmt.get(id);
}

/** Great-circle distance in km (Haversine formula). */
function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

const tagIdStmt = db.prepare('SELECT id FROM tags WHERE name = ?');
const clearTagsStmt = db.prepare('DELETE FROM spot_tags WHERE spot_id = ?');
const addTagStmt = db.prepare('INSERT OR IGNORE INTO spot_tags (spot_id, tag_id) VALUES (?, ?)');
function setSpotTags(spotId, tagNames) {
  clearTagsStmt.run(spotId);
  for (const name of tagNames) {
    const tag = tagIdStmt.get(name);
    if (tag) addTagStmt.run(spotId, tag.id);
  }
}

const deleteSpotStmt = db.prepare('DELETE FROM spots WHERE id = ?');
/** Deletes a spot (reviews, tags and favorites cascade) and removes its photo from disk. */
async function deleteSpot(spot) {
  deleteSpotStmt.run(spot.id);
  await deletePhoto(spot.photo_filename);
}

module.exports = { SPOT_SELECT, formatSpot, getSpot, getSpotOwner, haversineKm, setSpotTags, deleteSpot };
