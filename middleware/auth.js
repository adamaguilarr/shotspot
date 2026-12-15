'use strict';

const { db } = require('../db');

const getUserById = db.prepare('SELECT id, username, role, bio, is_banned, created_at FROM users WHERE id = ?');

/**
 * Runs on every request: loads the logged-in user fresh from the database so
 * role changes and bans take effect immediately (not only at next login).
 */
function loadUser(req, res, next) {
  req.user = null;
  const userId = req.session && req.session.userId;
  if (!userId) return next();

  const user = getUserById.get(userId);
  if (!user || user.is_banned) {
    // Deleted or banned: drop the login from this session.
    req.wasBanned = Boolean(user && user.is_banned);
    delete req.session.userId;
    return next();
  }
  req.user = user;
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) {
    if (req.wasBanned) {
      return res.status(403).json({ error: 'Your account has been suspended.' });
    }
    return res.status(401).json({ error: 'Please log in to continue.' });
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please log in to continue.' });
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'You do not have permission to do that.' });
  }
  next();
}

/** True if the current user owns the resource or is an admin. */
function canModify(user, ownerId) {
  return Boolean(user) && (user.role === 'admin' || user.id === ownerId);
}

function publicUser(user) {
  if (!user) return null;
  return { id: user.id, username: user.username, role: user.role, bio: user.bio, created_at: user.created_at };
}

module.exports = { loadUser, requireAuth, requireAdmin, canModify, publicUser };
