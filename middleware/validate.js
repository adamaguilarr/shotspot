'use strict';

// Shared validation helpers. The client applies the same rules for UX;
// these are the ones that actually protect the data.

const USERNAME_RE = /^[a-zA-Z0-9_]{3,25}$/;
// Strip ASCII control characters except tab and newline.
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

class ValidationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

/** Normalise a user-supplied text field. Returns '' for missing values. */
function cleanText(value, { multiline = false } = {}) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new ValidationError('Invalid text value.');
  let text = value.replace(/\r\n?/g, '\n').replace(CONTROL_CHARS_RE, '');
  if (!multiline) text = text.replace(/\s+/g, ' ');
  return text.trim();
}

function checkLength(text, field, min, max) {
  if (text.length < min) {
    throw new ValidationError(min === 1 ? `${field} is required.` : `${field} must be at least ${min} characters.`);
  }
  if (text.length > max) throw new ValidationError(`${field} must be ${max} characters or fewer.`);
  return text;
}

function validateUsername(value) {
  if (typeof value !== 'string' || !USERNAME_RE.test(value)) {
    throw new ValidationError('Username must be 3–25 characters: letters, numbers and underscores only.');
  }
  return value;
}

function validatePassword(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 64) {
    throw new ValidationError('Password must be 8–64 characters.');
  }
  return value;
}

function validateBio(value) {
  return checkLength(cleanText(value, { multiline: true }), 'Bio', 0, 200);
}

function parseId(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > Number.MAX_SAFE_INTEGER || String(value) !== String(n)) {
    throw new ValidationError('Not found.', 404);
  }
  return n;
}

function parseCoordinate(value, min, max, label) {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (value === '' || value === undefined || value === null || !Number.isFinite(n) || n < min || n > max) {
    throw new ValidationError(`Please choose a valid location on the map (${label} out of range).`);
  }
  return Math.round(n * 1e6) / 1e6;
}

/**
 * Validates spot fields. `tags` may be an array or a JSON-encoded array (multipart forms).
 * Tag names must be in the allowlist.
 */
function validateSpotInput(body, allowedTags) {
  const title = checkLength(cleanText(body.title), 'Title', 1, 80);
  const description = checkLength(cleanText(body.description, { multiline: true }), 'Description', 0, 1000);
  const lat = parseCoordinate(body.lat, -90, 90, 'latitude');
  const lng = parseCoordinate(body.lng, -180, 180, 'longitude');

  let tags = body.tags ?? [];
  if (typeof tags === 'string') {
    try {
      tags = tags.trim() === '' ? [] : JSON.parse(tags);
    } catch {
      throw new ValidationError('Invalid tags.');
    }
  }
  if (!Array.isArray(tags) || tags.length > allowedTags.length) throw new ValidationError('Invalid tags.');
  const unique = [...new Set(tags)];
  for (const t of unique) {
    if (typeof t !== 'string' || !allowedTags.includes(t)) throw new ValidationError('Unknown tag selected.');
  }
  return { title, description, lat, lng, tags: unique };
}

function validateReview(body) {
  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new ValidationError('Please choose a rating from 1 to 5 stars.');
  }
  const comment = checkLength(cleanText(body.comment, { multiline: true }), 'Comment', 0, 500);
  return { rating, comment };
}

/** Escape LIKE wildcards so user input is matched literally (used with ESCAPE '\'). */
function escapeLike(text) {
  return text.replace(/[\\%_]/g, (c) => '\\' + c);
}

module.exports = {
  ValidationError,
  cleanText,
  validateUsername,
  validatePassword,
  validateBio,
  validateSpotInput,
  validateReview,
  parseId,
  parseCoordinate,
  escapeLike,
};
