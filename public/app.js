/* ShotSpot frontend: plain JavaScript, no framework.
 *
 * Security notes:
 *  - User content is NEVER inserted with innerHTML. All DOM is built with the h()
 *    helper, which uses textContent / text nodes and setAttribute.
 *  - No inline event handlers: everything goes through addEventListener and
 *    event delegation on [data-action] elements (works under a strict CSP).
 *  - Every state-changing request sends the session's CSRF token in X-CSRF-Token.
 */
(() => {
  'use strict';

  // -------------------------------------------------------------------------
  // Constants + state
  // -------------------------------------------------------------------------
  const USERNAME_RE = /^[a-zA-Z0-9_]{3,25}$/;
  const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
  const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const DEFAULT_VIEW = { center: [39.5, -98.35], zoom: 4 };
  const MOBILE_QUERY = window.matchMedia('(max-width: 600px)');

  const state = {
    user: null,
    csrf: null,
    tags: ['sunset', 'sunrise', 'urban', 'nature', 'cars', 'architecture', 'night', 'water', 'portrait', 'wildlife'],
    filters: { q: '', tags: new Set(), sort: 'newest' },
    origin: null, // { lat, lng } from "Near me"
    spots: [],
    total: 0,
    listStatus: 'loading', // loading | ready | error
    listError: '',
    listSeq: 0,
    selectedId: null,
    detail: null, // { spot, reviews } currently shown
    detailSeq: 0,
    fitOnNextLoad: true,
    picking: null, // { onPick, onCancel }
    form: { mode: 'create', spotId: null, lat: null, lng: null, existingPhoto: null, removePhoto: false, previewUrl: null },
    pendingAction: null, // run after a successful login
    pending: 0,
  };

  let map = null;
  let markerLayer = null;
  let draftMarker = null;
  let meMarker = null;
  const markers = new Map();

  // -------------------------------------------------------------------------
  // DOM helpers
  // -------------------------------------------------------------------------
  const $ = (sel, root = document) => root.querySelector(sel);

  /** Create an element safely. Strings become text nodes, never HTML. */
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === false || value === null || value === undefined) continue;
        if (key === 'class') el.className = value;
        else if (key === 'text') el.textContent = value;
        else if (key === 'dataset') Object.assign(el.dataset, value);
        else if (value === true) el.setAttribute(key, '');
        else el.setAttribute(key, String(value));
      }
    }
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false) continue;
      el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    heart: ['M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z'],
    camera: ['M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z', 'M12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'],
    pin: ['M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z', 'M12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
    trash: ['M3 6h18', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6', 'M10 11v6', 'M14 11v6', 'M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2'],
    edit: ['M12 20h9', 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z'],
    back: ['M19 12H5', 'M12 19l-7-7 7-7'],
    close: ['M18 6L6 18', 'M6 6l12 12'],
    search: ['M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z', 'M21 21l-4.35-4.35'],
    plus: ['M12 5v14', 'M5 12h14'],
    alert: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 8v4', 'M12 16h.01'],
    lock: ['M5 11h14v10H5z', 'M8 11V7a4 4 0 0 1 8 0v4'],
    locate: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
  };
  const STAR_PATH = 'M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z';

  function icon(name, cls = 'icon') {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('class', cls);
    for (const d of ICONS[name]) {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg;
  }

  function star(cls) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    if (cls) svg.setAttribute('class', cls);
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', STAR_PATH);
    svg.append(path);
    return svg;
  }

  function starsDisplay(rating) {
    const wrap = h('span', { class: 'stars', role: 'img', 'aria-label': `${rating} out of 5 stars` });
    for (let i = 1; i <= 5; i++) wrap.append(star(i <= rating ? 'is-on' : ''));
    return wrap;
  }

  function ratingSummary(spot) {
    if (!spot.review_count) return h('span', { class: 'rating rating--none' }, 'No ratings yet');
    const label = `Rated ${spot.avg_rating.toFixed(1)} out of 5 from ${spot.review_count} ${spot.review_count === 1 ? 'review' : 'reviews'}`;
    return h(
      'span',
      { class: 'rating', role: 'img', 'aria-label': label },
      star('rating__star'),
      h('span', { 'aria-hidden': 'true' }, `${spot.avg_rating.toFixed(1)} (${spot.review_count})`)
    );
  }

  const dateFmt = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  const monthFmt = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'long' });
  const formatDate = (iso) => dateFmt.format(new Date(iso));
  const formatDistance = (km) => (km < 1 ? `${Math.round(km * 1000)} m away` : `${km.toFixed(km < 10 ? 1 : 0)} km away`);
  const formatCoords = (lat, lng) => `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  const tagClass = (tag) => (tag ? `tag-${tag}` : '');

  function emptyState({ iconName = 'camera', title, text, action, headingLevel = 'h3', error = false }) {
    return h(
      'div',
      { class: `empty-state${error ? ' empty-state--error' : ''}` },
      icon(iconName),
      h(headingLevel, null, title),
      text ? h('p', null, text) : null,
      action || null
    );
  }

  function loadingState(text = 'Loading…') {
    return h('div', { class: 'loading-state', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', null, text));
  }

  // -------------------------------------------------------------------------
  // Toasts + loading indicators
  // -------------------------------------------------------------------------
  const toastRoot = $('#toasts');
  function toast(message, type = 'success', title) {
    const el = h(
      'div',
      { class: `toast toast--${type}` },
      h('p', { class: 'toast__text' }, title ? h('strong', { class: 'toast__title' }, title) : null, message),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Dismiss notification', 'data-action': 'dismiss-toast' }, icon('close'))
    );
    toastRoot.append(el);
    const ttl = type === 'error' ? 7000 : 4500;
    setTimeout(() => el.remove(), ttl);
    while (toastRoot.children.length > 4) toastRoot.firstElementChild.remove();
  }

  const loader = $('#global-loader');
  function setLoading(delta) {
    state.pending = Math.max(0, state.pending + delta);
    loader.hidden = state.pending === 0;
    document.body.setAttribute('aria-busy', state.pending > 0 ? 'true' : 'false');
  }

  function setBusy(button, busy) {
    if (!button) return;
    button.disabled = busy;
    button.classList.toggle('is-busy', busy);
    if (busy) button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
  }

  // -------------------------------------------------------------------------
  // API wrapper: loading indicator, CSRF header, friendly errors
  // -------------------------------------------------------------------------
  class ApiError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }

  const STATUS_MESSAGES = {
    400: 'Please check the form and try again.',
    401: 'Please log in to continue.',
    403: "You don't have permission to do that.",
    404: "We couldn't find what you were looking for.",
    409: 'That conflicts with existing data.',
    413: 'That file or request is too large.',
    415: 'That file type is not supported.',
    429: 'Too many requests. Please wait a moment and try again.',
  };

  async function api(path, { method = 'GET', body, formData, button, retry = true } = {}) {
    setLoading(1);
    setBusy(button, true);
    try {
      const headers = { Accept: 'application/json' };
      let payload;
      if (formData) payload = formData;
      else if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      if (method !== 'GET') headers['X-CSRF-Token'] = state.csrf || '';

      let res;
      try {
        res = await fetch(path, { method, headers, body: payload, credentials: 'same-origin' });
      } catch {
        throw new ApiError("Can't reach ShotSpot right now. Check your connection and try again.", 0);
      }
      const data = await res.json().catch(() => ({}));

      if (res.ok) return data;

      // Session token rotated (e.g. after a restart): refresh it once and retry.
      if (res.status === 403 && data.code === 'CSRF_INVALID' && retry) {
        await refreshSession();
        return api(path, { method, body, formData, button: null, retry: false });
      }
      if (res.status === 401 && state.user && !path.startsWith('/api/auth/')) {
        state.user = null; // session expired
        renderAuthUI();
      }
      throw new ApiError(data.error || STATUS_MESSAGES[res.status] || 'Something went wrong. Please try again.', res.status);
    } finally {
      setLoading(-1);
      setBusy(button, false);
    }
  }

  const errorMessage = (err) => (err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');

  // -------------------------------------------------------------------------
  // Session / auth state
  // -------------------------------------------------------------------------
  async function refreshSession() {
    const data = await api('/api/auth/me');
    state.user = data.user;
    state.csrf = data.csrfToken;
    renderAuthUI();
  }

  const isAdmin = () => Boolean(state.user && state.user.role === 'admin');
  const canEdit = (spot) => Boolean(state.user && (state.user.role === 'admin' || state.user.id === spot.owner.id));

  function renderAuthUI() {
    const loggedIn = Boolean(state.user);
    document.querySelectorAll('[data-guest-only]').forEach((el) => (el.hidden = loggedIn));
    document.querySelectorAll('[data-auth-only]').forEach((el) => (el.hidden = !loggedIn));
    document.querySelectorAll('[data-admin-only]').forEach((el) => (el.hidden = !isAdmin()));
    $('#nav-username').textContent = loggedIn ? `@${state.user.username}` : '';
  }

  /** Runs fn now if logged in, otherwise asks the user to log in first. */
  function requireLogin(message, fn) {
    if (state.user) return fn();
    state.pendingAction = fn;
    openAuthDialog('login', message);
  }

  // -------------------------------------------------------------------------
  // Dialogs (native <dialog>: modal, traps focus, closes on Esc)
  // -------------------------------------------------------------------------
  const returnFocus = new WeakMap();

  function openDialog(dialog, focusEl) {
    returnFocus.set(dialog, document.activeElement);
    closeNav();
    if (!dialog.open) dialog.showModal();
    if (focusEl) focusEl.focus();
  }

  function closeDialog(dialog, { restoreFocus = true } = {}) {
    if (dialog.open) dialog.close();
    const prev = returnFocus.get(dialog);
    if (restoreFocus && prev && document.contains(prev) && typeof prev.focus === 'function') prev.focus();
  }

  document.querySelectorAll('dialog').forEach((dialog) => {
    // Esc fires "cancel": close our way so cleanup runs.
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      handleDialogDismiss(dialog);
    });
    // Keep Tab / Shift+Tab cycling inside the open dialog.
    dialog.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const focusables = [...dialog.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(
        (el) => !el.disabled && !el.closest('[hidden]') && el.getClientRects().length > 0
      );
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    });
    // Click on the backdrop closes too.
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) handleDialogDismiss(dialog);
    });
  });

  function handleDialogDismiss(dialog) {
    if (dialog.id === 'confirm-dialog') return resolveConfirm(false);
    if (dialog.id === 'auth-dialog') state.pendingAction = null;
    if (dialog.id === 'spot-dialog') clearDraftMarker();
    closeDialog(dialog);
  }

  // Confirmation dialog -> Promise<boolean>
  const confirmDialog = $('#confirm-dialog');
  let confirmResolver = null;
  function confirmAction({ title, message, confirmText = 'Delete' }) {
    $('#confirm-title').textContent = title;
    $('#confirm-message').textContent = message;
    $('#confirm-ok').textContent = confirmText;
    openDialog(confirmDialog, $('#confirm-cancel'));
    return new Promise((resolve) => (confirmResolver = resolve));
  }
  function resolveConfirm(result) {
    closeDialog(confirmDialog);
    if (confirmResolver) confirmResolver(result);
    confirmResolver = null;
  }
  $('#confirm-ok').addEventListener('click', () => resolveConfirm(true));
  $('#confirm-cancel').addEventListener('click', () => resolveConfirm(false));

  // -------------------------------------------------------------------------
  // Auth dialog (log in / sign up)
  // -------------------------------------------------------------------------
  const authDialog = $('#auth-dialog');
  const authForm = $('#auth-form');
  let authMode = 'login';

  function setAuthMode(mode) {
    authMode = mode;
    const isLogin = mode === 'login';
    $('#auth-title').textContent = isLogin ? 'Log in' : 'Create your account';
    $('#auth-submit').textContent = isLogin ? 'Log in' : 'Sign up';
    $('#auth-switch-text').textContent = isLogin ? 'New to ShotSpot?' : 'Already have an account?';
    $('#auth-switch-btn').textContent = isLogin ? 'Create an account' : 'Log in instead';
    $('#auth-password').setAttribute('autocomplete', isLogin ? 'current-password' : 'new-password');
    $('#auth-username-hint').hidden = isLogin;
    $('#auth-password-hint').hidden = isLogin;
    setFormError('auth-error', '');
    authForm.querySelectorAll('input').forEach((i) => i.removeAttribute('aria-invalid'));
  }

  function openAuthDialog(mode, notice) {
    setAuthMode(mode);
    authForm.reset();
    const noticeEl = $('#auth-notice');
    noticeEl.textContent = notice || '';
    noticeEl.hidden = !notice;
    openDialog(authDialog, $('#auth-username'));
  }

  function setFormError(id, message) {
    const el = document.getElementById(id);
    el.textContent = message;
    el.hidden = !message;
  }

  function validateAuth(username, password) {
    if (authMode === 'register') {
      if (!USERNAME_RE.test(username)) return ['auth-username', 'Username must be 3–25 characters: letters, numbers and underscores only.'];
      if (password.length < 8 || password.length > 64) return ['auth-password', 'Password must be 8–64 characters.'];
    } else {
      if (!username) return ['auth-username', 'Please enter your username.'];
      if (!password) return ['auth-password', 'Please enter your password.'];
    }
    return null;
  }

  authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = $('#auth-username').value.trim();
    const password = $('#auth-password').value;
    authForm.querySelectorAll('input').forEach((i) => i.removeAttribute('aria-invalid'));

    const problem = validateAuth(username, password);
    if (problem) {
      const [fieldId, msg] = problem;
      setFormError('auth-error', msg);
      const field = document.getElementById(fieldId);
      field.setAttribute('aria-invalid', 'true');
      field.focus();
      return;
    }
    setFormError('auth-error', '');

    try {
      const data = await api(authMode === 'login' ? '/api/auth/login' : '/api/auth/register', {
        method: 'POST',
        body: { username, password },
        button: $('#auth-submit'),
      });
      state.user = data.user;
      state.csrf = data.csrfToken;
      renderAuthUI();
      closeDialog(authDialog, { restoreFocus: false });
      toast(
        authMode === 'login' ? `Welcome back, @${data.user.username}!` : `Welcome to ShotSpot, @${data.user.username}!`,
        'success',
        authMode === 'login' ? 'Logged in' : 'Account created'
      );
      const next = state.pendingAction;
      state.pendingAction = null;
      await loadSpots();
      await handleRoute();
      if (next) next();
      else $('#main').focus();
    } catch (err) {
      setFormError('auth-error', errorMessage(err));
      toast(errorMessage(err), 'error', authMode === 'login' ? "Couldn't log in" : "Couldn't create account");
      if (err.status === 409) $('#auth-username').setAttribute('aria-invalid', 'true');
      $('#auth-password').value = '';
      $(err.status === 409 ? '#auth-username' : '#auth-password').focus();
    }
  });

  async function logout(button) {
    try {
      await api('/api/auth/logout', { method: 'POST', button });
    } catch (err) {
      toast(errorMessage(err), 'error', "Couldn't log out");
      return;
    }
    state.user = null;
    try {
      await refreshSession();
    } catch {
      renderAuthUI();
    }
    closeNav();
    toast("You've been logged out.", 'success');
    if (location.hash && location.hash !== '#/') location.hash = '#/';
    else handleRoute();
    loadSpots();
  }

  // -------------------------------------------------------------------------
  // Mobile nav + Map/List toggle
  // -------------------------------------------------------------------------
  const navToggle = $('.nav-toggle');
  const nav = $('#primary-nav');
  function closeNav() {
    nav.classList.remove('is-open');
    navToggle.setAttribute('aria-expanded', 'false');
    navToggle.setAttribute('aria-label', 'Open menu');
  }
  navToggle.addEventListener('click', () => {
    const open = !nav.classList.contains('is-open');
    nav.classList.toggle('is-open', open);
    navToggle.setAttribute('aria-expanded', String(open));
    navToggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  });
  nav.addEventListener('click', (e) => {
    if (e.target.closest('a')) closeNav();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && nav.classList.contains('is-open')) {
      closeNav();
      navToggle.focus();
    }
  });

  const viewMap = $('#view-map');
  function setMobileTab(tab) {
    viewMap.dataset.tab = tab;
    $('#tab-map').setAttribute('aria-pressed', String(tab === 'map'));
    $('#tab-list').setAttribute('aria-pressed', String(tab === 'list'));
    if (tab === 'map') refreshMapSize();
  }

  function refreshMapSize() {
    if (map) requestAnimationFrame(() => map.invalidateSize());
  }

  // -------------------------------------------------------------------------
  // Map (Leaflet + OpenStreetMap tiles, no API key)
  // -------------------------------------------------------------------------
  function initMap() {
    if (!window.L) {
      $('#map-error').hidden = false;
      return;
    }
    map = L.map('map', { zoomControl: true, keyboard: true, worldCopyJump: true }).setView(DEFAULT_VIEW.center, DEFAULT_VIEW.zoom);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
    markerLayer = L.layerGroup().addTo(map);

    map.on('click', (e) => {
      if (state.picking) completePick(e.latlng.lat, e.latlng.lng);
    });
  }

  function pinIcon(spot, extraClass = '') {
    return L.divIcon({
      className: `pin ${tagClass(spot.tags[0])} ${extraClass}`.trim(),
      html: '<span class="pin__body"></span>', // static markup only, no user content
      iconSize: [28, 28],
      iconAnchor: [14, 34],
      popupAnchor: [0, -32],
    });
  }

  function popupContent(spot) {
    return h(
      'div',
      { class: 'popup' },
      h('p', { class: 'popup__title' }, spot.title),
      h('p', { class: 'popup__meta' }, ratingSummary(spot), spot.distance_km !== undefined ? ` · ${formatDistance(spot.distance_km)}` : ''),
      h('button', { type: 'button', class: 'btn btn--primary btn--small', 'data-action': 'open-spot', 'data-id': spot.id }, 'View details')
    );
  }

  function renderMarkers() {
    if (!map) return;
    markerLayer.clearLayers();
    markers.clear();
    for (const spot of state.spots) {
      const marker = L.marker([spot.lat, spot.lng], {
        icon: pinIcon(spot, spot.id === state.selectedId ? 'is-selected' : ''),
        title: spot.title,
        keyboard: true,
        riseOnHover: true,
        zIndexOffset: spot.id === state.selectedId ? 1000 : 0,
      });
      marker.bindPopup(() => popupContent(spot), { autoPanPadding: [24, 24] });
      marker.on('click', () => {
        selectMarker(spot.id);
        if (!MOBILE_QUERY.matches) navigate(`#/spot/${spot.id}`);
      });
      marker.on('add', () => {
        const el = marker.getElement();
        if (el) el.setAttribute('aria-label', `${spot.title}${spot.tags.length ? ', tagged ' + spot.tags.join(', ') : ''}`);
      });
      marker.addTo(markerLayer);
      markers.set(spot.id, marker);
    }

    const showEmpty = state.listStatus === 'ready' && state.total === 0 && !state.picking;
    $('#map-empty').hidden = !showEmpty;

    if (state.fitOnNextLoad && state.spots.length) {
      state.fitOnNextLoad = false;
      if (state.origin) return;
      const bounds = L.latLngBounds(state.spots.map((s) => [s.lat, s.lng]));
      map.fitBounds(bounds, { padding: [48, 48], maxZoom: 13 });
    }
  }

  function selectMarker(id) {
    state.selectedId = id;
    for (const [spotId, marker] of markers) {
      const el = marker.getElement();
      const selected = spotId === id;
      if (el) el.classList.toggle('is-selected', selected);
      marker.setZIndexOffset(selected ? 1000 : 0);
    }
    document.querySelectorAll('.spot-list .spot-card').forEach((card) => {
      card.classList.toggle('is-selected', Number(card.dataset.id) === id);
    });
  }

  function focusSpotOnMap(spot, { openPopup = false } = {}) {
    if (!map) return;
    const zoom = Math.max(map.getZoom(), 13);
    map.setView([spot.lat, spot.lng], zoom, { animate: !window.matchMedia('(prefers-reduced-motion: reduce)').matches });
    const marker = markers.get(spot.id);
    if (marker && openPopup) marker.openPopup();
  }

  // -------------------------------------------------------------------------
  // Location picking (create / edit spot)
  // -------------------------------------------------------------------------
  function startPicking({ text, onPick, onCancel }) {
    if (!map) {
      toast('The map is unavailable, so a location can only be set with "Use my location".', 'error');
      if (onCancel) onCancel();
      return;
    }
    state.picking = { onPick, onCancel };
    if (location.hash.startsWith('#/spot/') || !isMapRoute()) navigate('#/');
    showView('map');
    showListPanel();
    setMobileTab('map');
    $('#pick-banner-text').textContent = text || 'Click the map where the spot is, or use one of these options.';
    $('#pick-banner').hidden = false;
    $('#map-crosshair').hidden = false;
    $('#map-empty').hidden = true;
    $('#map').classList.add('is-picking');
    map.closePopup();
    $('#pick-banner .btn').focus();
  }

  function stopPicking() {
    state.picking = null;
    $('#pick-banner').hidden = true;
    $('#map-crosshair').hidden = true;
    if (map) $('#map').classList.remove('is-picking');
    $('#map-empty').hidden = !(state.listStatus === 'ready' && state.total === 0);
  }

  function completePick(lat, lng) {
    const picking = state.picking;
    if (!picking) return;
    stopPicking();
    picking.onPick(normalizeLat(lat), normalizeLng(lng));
  }

  function cancelPick() {
    const picking = state.picking;
    stopPicking();
    if (picking && picking.onCancel) picking.onCancel();
  }

  const normalizeLat = (lat) => Math.max(-90, Math.min(90, lat));
  const normalizeLng = (lng) => ((((lng + 180) % 360) + 360) % 360) - 180; // wrap world copies

  function showDraftMarker(lat, lng) {
    if (!map) return;
    clearDraftMarker();
    draftMarker = L.marker([lat, lng], {
      icon: L.divIcon({ className: 'pin pin--draft', html: '<span class="pin__body"></span>', iconSize: [28, 28], iconAnchor: [14, 34] }),
      keyboard: false,
      interactive: false,
    }).addTo(map);
  }
  function clearDraftMarker() {
    if (draftMarker) draftMarker.remove();
    draftMarker = null;
  }

  // -------------------------------------------------------------------------
  // Geolocation helper
  // -------------------------------------------------------------------------
  function getPosition() {
    return new Promise((resolve, reject) => {
      if (!('geolocation' in navigator)) {
        reject(new Error("Your browser doesn't support location. You can still pan the map or search instead."));
        return;
      }
      setLoading(1);
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          setLoading(-1);
          resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        },
        (err) => {
          setLoading(-1);
          const messages = {
            1: 'Location permission was denied. Allow location access in your browser settings, or browse the map instead.',
            2: "We couldn't determine your location. Check your connection or try again later.",
            3: 'Finding your location took too long. Please try again.',
          };
          reject(new Error(messages[err.code] || "We couldn't get your location."));
        },
        { enableHighAccuracy: false, timeout: 12000, maximumAge: 5 * 60 * 1000 }
      );
    });
  }

  // -------------------------------------------------------------------------
  // Spot list: filters, search, near me
  // -------------------------------------------------------------------------
  function buildTagFilter() {
    const row = $('#tag-filter');
    row.replaceChildren(
      ...state.tags.map((tag) =>
        h(
          'button',
          { type: 'button', class: `chip ${tagClass(tag)}`, 'aria-pressed': String(state.filters.tags.has(tag)), 'data-action': 'toggle-tag', 'data-tag': tag },
          h('span', { class: 'chip__dot', 'aria-hidden': 'true' }),
          tag
        )
      )
    );
  }

  function filtersActive() {
    return Boolean(state.filters.q || state.filters.tags.size);
  }

  async function loadSpots() {
    const seq = ++state.listSeq;
    const params = new URLSearchParams();
    if (state.filters.q) params.set('q', state.filters.q);
    if (state.filters.tags.size) params.set('tags', [...state.filters.tags].join(','));
    params.set('sort', state.filters.sort);
    if (state.origin) {
      params.set('lat', String(state.origin.lat));
      params.set('lng', String(state.origin.lng));
    }
    if (!state.spots.length) {
      state.listStatus = 'loading';
      renderList();
    }
    try {
      const data = await api(`/api/spots?${params}`);
      if (seq !== state.listSeq) return; // a newer request superseded this one
      state.spots = data.spots;
      state.total = data.total;
      state.listStatus = 'ready';
    } catch (err) {
      if (seq !== state.listSeq) return;
      state.listStatus = 'error';
      state.listError = errorMessage(err);
      state.spots = [];
      toast(state.listError, 'error', "Couldn't load spots");
    }
    renderList();
    renderMarkers();
  }

  function spotCard(spot, { list = true, actions = null } = {}) {
    const thumb = spot.photo_url
      ? h('img', { class: 'spot-card__thumb', src: spot.photo_url, alt: spot.title, loading: 'lazy', width: 88, height: 88 })
      : h('div', { class: 'spot-card__thumb thumb-placeholder', 'aria-hidden': 'true' }, icon('camera'));
    return h(
      'li',
      null,
      h(
        'article',
        { class: `spot-card${list && spot.id === state.selectedId ? ' is-selected' : ''}`, 'data-id': spot.id },
        thumb,
        h(
          'div',
          { class: 'spot-card__body' },
          h('h3', { class: 'spot-card__title' }, h('a', { class: 'spot-card__link', href: `#/spot/${spot.id}` }, spot.title)),
          h(
            'div',
            { class: 'spot-card__meta' },
            ratingSummary(spot),
            h('span', null, `by @${spot.owner.username}`),
            spot.distance_km !== undefined ? h('span', null, formatDistance(spot.distance_km)) : null
          ),
          spot.tags.length
            ? h('div', { class: 'chip-row' }, spot.tags.map((t) => h('span', { class: `chip chip--static ${tagClass(t)}` }, h('span', { class: 'chip__dot', 'aria-hidden': 'true' }), t)))
            : null,
          actions ? h('div', { class: 'spot-card__actions' }, actions) : null
        )
      )
    );
  }

  function renderList() {
    const list = $('#spot-list');
    const count = $('#results-count');
    $('#clear-filters').hidden = !filtersActive() && !state.origin;

    if (state.listStatus === 'loading') {
      count.textContent = 'Loading spots…';
      list.replaceChildren(loadingState('Loading spots…'));
      return;
    }
    if (state.listStatus === 'error') {
      count.textContent = 'Spots';
      list.replaceChildren(
        emptyState({
          iconName: 'alert',
          error: true,
          title: "Couldn't load spots",
          text: state.listError,
          action: h('button', { type: 'button', class: 'btn btn--primary', 'data-action': 'retry-spots' }, 'Try again'),
        })
      );
      return;
    }
    if (state.total === 0) {
      count.textContent = 'No spots yet';
      list.replaceChildren(
        emptyState({
          iconName: 'pin',
          title: 'No photo spots yet',
          text: 'ShotSpot is waiting for its first location. Share a place you love to shoot.',
          action: h('button', { type: 'button', class: 'btn btn--primary', 'data-action': 'add-spot' }, icon('plus', 'btn__icon'), 'Add the first spot'),
        })
      );
      return;
    }
    if (state.spots.length === 0) {
      count.textContent = 'No matching spots';
      list.replaceChildren(
        emptyState({
          iconName: 'search',
          title: 'No results',
          text: state.filters.q
            ? `Nothing matches “${state.filters.q}”${state.filters.tags.size ? ' with the selected tags' : ''}. Try a different word or fewer tags.`
            : 'No spots have the selected tags yet. Try other tags.',
          action: h('button', { type: 'button', class: 'btn btn--secondary', 'data-action': 'clear-filters' }, 'Clear filters'),
        })
      );
      return;
    }
    const n = state.spots.length;
    count.textContent = `${n} ${n === 1 ? 'spot' : 'spots'}${state.origin && state.filters.sort === 'distance' ? ' · nearest first' : ''}`;
    list.replaceChildren(h('ul', { class: 'spot-list' }, state.spots.map((s) => spotCard(s))));
  }

  let searchTimer = null;
  $('#search-input').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      const q = e.target.value.trim().slice(0, 100);
      if (q === state.filters.q) return;
      state.filters.q = q;
      state.fitOnNextLoad = true;
      loadSpots();
    }, 300);
  });
  $('#filters').addEventListener('submit', (e) => e.preventDefault());
  $('#sort-select').addEventListener('change', (e) => {
    state.filters.sort = e.target.value;
    loadSpots();
  });

  function clearFilters() {
    state.filters.q = '';
    state.filters.tags.clear();
    $('#search-input').value = '';
    buildTagFilter();
    clearNearMe();
    state.fitOnNextLoad = true;
    loadSpots();
    $('#search-input').focus();
  }

  async function toggleNearMe(button) {
    if (state.origin) {
      clearNearMe();
      loadSpots();
      toast('Showing all spots again.', 'info');
      return;
    }
    setBusy(button, true);
    try {
      const pos = await getPosition();
      state.origin = pos;
      state.filters.sort = 'distance';
      const sortSelect = $('#sort-select');
      sortSelect.querySelector('option[value="distance"]').disabled = false;
      sortSelect.value = 'distance';
      button.setAttribute('aria-pressed', 'true');
      if (map) {
        if (meMarker) meMarker.remove();
        meMarker = L.marker([pos.lat, pos.lng], {
          icon: L.divIcon({ className: 'me-dot', iconSize: [18, 18], iconAnchor: [9, 9] }),
          keyboard: false,
          title: 'Your location',
          zIndexOffset: 2000,
        }).addTo(map);
        map.setView([pos.lat, pos.lng], 11);
      }
      await loadSpots();
      toast('Sorted by distance from you.', 'success', 'Near me');
    } catch (err) {
      toast(err.message, 'error', 'Location unavailable');
    } finally {
      setBusy(button, false);
    }
  }

  function clearNearMe() {
    state.origin = null;
    if (meMarker) meMarker.remove();
    meMarker = null;
    const sortSelect = $('#sort-select');
    const opt = sortSelect.querySelector('option[value="distance"]');
    opt.disabled = true;
        if (state.filters.sort === 'distance') state.filters.sort = 'newest';
    sortSelect.value = state.filters.sort;
    $('#near-me-btn').setAttribute('aria-pressed', 'false');
  }

  // -------------------------------------------------------------------------
  // Spot detail panel
  // -------------------------------------------------------------------------
  const listPanel = $('#list-panel');
  const detailPanel = $('#detail-panel');
  let listScroll = 0;

  function showListPanel() {
    if (!detailPanel.hidden) {
      detailPanel.hidden = true;
      listPanel.hidden = false;
      $('#side-pane').scrollTop = listScroll;
    }
    state.detail = null;
  }

  async function openDetail(id) {
    const seq = ++state.detailSeq;
    if (detailPanel.hidden) listScroll = $('#side-pane').scrollTop;
    listPanel.hidden = true;
    detailPanel.hidden = false;
    if (MOBILE_QUERY.matches) setMobileTab('list');
    selectMarker(id);

    if (!state.detail || state.detail.spot.id !== id) detailPanel.replaceChildren(loadingState('Loading spot…'));
    try {
      const data = await api(`/api/spots/${id}`);
      if (seq !== state.detailSeq) return;
      state.detail = data;
      renderDetail();
      focusSpotOnMap(data.spot);
      if (!detailPanel.contains(document.activeElement)) $('#detail-title').focus();
    } catch (err) {
      if (seq !== state.detailSeq) return;
      state.detail = null;
      detailPanel.replaceChildren(
        backButton(),
        emptyState({
          iconName: 'alert',
          error: true,
          title: err.status === 404 ? 'Spot not found' : "Couldn't load this spot",
          text: errorMessage(err),
          action: h('a', { class: 'btn btn--primary', href: '#/' }, 'Back to all spots'),
        })
      );
      if (err.status !== 404) toast(errorMessage(err), 'error');
      detailPanel.focus();
    }
  }

  function backButton() {
    return h('a', { class: 'btn btn--ghost btn--small detail__back', href: '#/' }, icon('back', 'btn__icon'), 'Back to list');
  }

  function renderDetail() {
    const { spot, reviews } = state.detail;
    const editable = canEdit(spot);
    const myReview = state.user ? reviews.find((r) => r.user.id === state.user.id) : null;

    const photo = spot.photo_url
      ? h('img', { class: 'detail__photo', src: spot.photo_url, alt: spot.title })
      : h('div', { class: 'detail__photo-placeholder thumb-placeholder', 'aria-hidden': 'true' }, icon('camera'));

    const actions = h(
      'div',
      { class: 'detail__actions' },
      h(
        'button',
        { type: 'button', class: 'btn btn--secondary fav-btn', 'aria-pressed': String(spot.is_favorite), 'data-action': 'toggle-favorite', 'data-id': spot.id },
        icon('heart', 'btn__icon'),
        spot.is_favorite ? 'Saved' : 'Save to favorites'
      ),
      h('button', { type: 'button', class: 'btn btn--ghost', 'data-action': 'show-on-map', 'data-id': spot.id }, icon('pin', 'btn__icon'), 'Show on map'),
      editable ? h('button', { type: 'button', class: 'btn btn--ghost', 'data-action': 'edit-spot', 'data-id': spot.id }, icon('edit', 'btn__icon'), 'Edit') : null,
      editable ? h('button', { type: 'button', class: 'btn btn--danger-outline', 'data-action': 'delete-spot', 'data-id': spot.id }, icon('trash', 'btn__icon'), 'Delete') : null
    );

    detailPanel.replaceChildren(
      backButton(),
      h(
        'article',
        { 'aria-labelledby': 'detail-title' },
        photo,
        h('h2', { class: 'detail__title', id: 'detail-title', tabindex: '-1' }, spot.title),
        h(
          'div',
          { class: 'detail__meta' },
          ratingSummary(spot),
          h('span', null, 'Shared by ', h('a', { href: `#/profile/${spot.owner.username}` }, `@${spot.owner.username}`)),
          h('span', null, formatDate(spot.created_at)),
          spot.distance_km !== undefined ? h('span', null, formatDistance(spot.distance_km)) : null
        ),
        spot.tags.length
          ? h('div', { class: 'chip-row', 'aria-label': 'Tags' }, spot.tags.map((t) => h('span', { class: `chip chip--static ${tagClass(t)}` }, h('span', { class: 'chip__dot', 'aria-hidden': 'true' }), t)))
          : null,
        actions,
        spot.description
          ? h('p', { class: 'detail__desc' }, spot.description)
          : h('p', { class: 'detail__desc detail__desc--empty' }, 'No description provided.'),
        h('p', { class: 'detail__coords' }, `Location: ${formatCoords(spot.lat, spot.lng)}`),
        renderReviews(spot, reviews, myReview)
      )
    );
  }

  function renderReviews(spot, reviews, myReview) {
    const section = h(
      'section',
      { class: 'detail__section', 'aria-labelledby': 'reviews-title' },
      h('h3', { id: 'reviews-title' }, `Ratings & comments (${reviews.length})`)
    );

    if (reviews.length === 0) {
      section.append(h('p', { class: 'muted' }, 'No reviews yet. Be the first to rate this spot.'));
    } else {
      section.append(
        h(
          'ul',
          { class: 'review-list' },
          reviews.map((r) => {
            const canDelete = state.user && (state.user.id === r.user.id || isAdmin());
            return h(
              'li',
              { class: 'review' },
              h(
                'div',
                { class: 'review__head' },
                h('a', { class: 'review__author', href: `#/profile/${r.user.username}` }, `@${r.user.username}`),
                starsDisplay(r.rating),
                h('span', { class: 'review__date' }, formatDate(r.created_at)),
                canDelete
                  ? h(
                      'span',
                      { class: 'review__actions' },
                      h('button', { type: 'button', class: 'btn btn--ghost btn--small', 'data-action': 'delete-review', 'data-id': r.id, 'aria-label': `Delete review by ${r.user.username}` }, icon('trash', 'btn__icon'))
                    )
                  : null
              ),
              r.comment ? h('p', { class: 'review__text' }, r.comment) : h('p', { class: 'review__text muted' }, 'Rated without a comment.')
            );
          })
        )
      );
    }

    if (!state.user) {
      section.append(
        h('div', { class: 'review-form' }, h('p', null, 'Log in to rate this spot and leave a comment.'), h('button', { type: 'button', class: 'btn btn--primary', 'data-action': 'open-login', 'data-notice': 'Log in to leave a review.' }, 'Log in to review'))
      );
    } else if (state.user.id === spot.owner.id) {
      section.append(h('p', { class: 'muted' }, "This is your spot, so you can't rate it. Others can leave ratings and comments here."));
    } else {
      section.append(reviewForm(spot, myReview));
    }
    return section;
  }

  function reviewForm(spot, myReview) {
    const name = `rating-${spot.id}`;
    const options = h('div', { class: 'star-input__options' });
    for (let i = 5; i >= 1; i--) {
      const id = `${name}-${i}`;
      options.append(
        h('input', { type: 'radio', name: 'rating', id, value: i, checked: myReview ? myReview.rating === i : false, required: true }),
        h('label', { for: id }, star(), h('span', { class: 'visually-hidden' }, `${i} ${i === 1 ? 'star' : 'stars'}`))
      );
    }
    const comment = h('textarea', { id: 'review-comment', name: 'comment', rows: 3, maxlength: 500, 'data-counter': 'review-comment-count' });
    comment.value = myReview ? myReview.comment : '';
    return h(
      'form',
      { class: 'review-form', id: 'review-form', 'data-spot-id': spot.id, novalidate: true },
      h('h4', null, myReview ? 'Update your review' : 'Leave a review'),
      h('fieldset', { class: 'star-input' }, h('legend', { class: 'label' }, 'Your rating'), options),
      h('div', { class: 'field' }, h('label', { for: 'review-comment' }, 'Comment (optional)'), comment, h('p', { class: 'hint hint--counter', id: 'review-comment-count', 'aria-live': 'polite' }, `${comment.value.length} / 500`)),
      h('p', { class: 'form-error', id: 'review-error', role: 'alert', hidden: true }),
      h(
        'div',
        { class: 'detail__actions' },
        h('button', { type: 'submit', class: 'btn btn--primary', id: 'review-submit' }, myReview ? 'Update review' : 'Post review'),
        myReview ? h('button', { type: 'button', class: 'btn btn--danger-outline', 'data-action': 'delete-review', 'data-id': myReview.id }, 'Delete my review') : null
      )
    );
  }

  async function submitReview(form) {
    const spotId = Number(form.dataset.spotId);
    const checked = form.querySelector('input[name="rating"]:checked');
    const comment = form.querySelector('#review-comment').value.trim();
    if (!checked) {
      setFormError('review-error', 'Please choose a rating from 1 to 5 stars.');
      form.querySelector('input[name="rating"]').focus();
      return;
    }
    if (comment.length > 500) {
      setFormError('review-error', 'Comment must be 500 characters or fewer.');
      return;
    }
    setFormError('review-error', '');
    try {
      const data = await api(`/api/spots/${spotId}/reviews`, { method: 'POST', body: { rating: Number(checked.value), comment }, button: $('#review-submit') });
      toast(data.updated ? 'Your review was updated.' : 'Thanks! Your review was posted.', 'success');
      await openDetail(spotId);
      loadSpots();
    } catch (err) {
      setFormError('review-error', errorMessage(err));
      toast(errorMessage(err), 'error', "Couldn't save review");
    }
  }

  async function deleteReview(id, button) {
    const ok = await confirmAction({ title: 'Delete this review?', message: 'The rating and comment will be permanently removed.', confirmText: 'Delete review' });
    if (!ok) return;
    try {
      await api(`/api/reviews/${id}`, { method: 'DELETE', button });
      toast('Review deleted.', 'success');
      if (state.detail) await openDetail(state.detail.spot.id);
      loadSpots();
    } catch (err) {
      toast(errorMessage(err), 'error', "Couldn't delete review");
    }
  }

  async function toggleFavorite(id, button) {
    requireLogin('Log in to save spots to your favorites.', async () => {
      const current = button && document.contains(button) ? button.getAttribute('aria-pressed') === 'true' : findSpot(id)?.is_favorite;
      try {
        const data = await api(`/api/spots/${id}/favorite`, { method: current ? 'DELETE' : 'PUT', button });
        updateFavoriteState(id, data.is_favorite);
        toast(data.is_favorite ? 'Saved to your favorites.' : 'Removed from your favorites.', 'success');
        if (currentRoute().name === 'favorites') renderFavorites();
      } catch (err) {
        toast(errorMessage(err), 'error', "Couldn't update favorites");
      }
    });
  }

  function findSpot(id) {
    if (state.detail && state.detail.spot.id === id) return state.detail.spot;
    return state.spots.find((s) => s.id === id);
  }

  function updateFavoriteState(id, value) {
    const s = state.spots.find((x) => x.id === id);
    if (s) s.is_favorite = value;
    if (state.detail && state.detail.spot.id === id) {
      state.detail.spot.is_favorite = value;
      const btn = detailPanel.querySelector('.fav-btn');
      if (btn) {
        btn.setAttribute('aria-pressed', String(value));
        btn.lastChild.textContent = value ? 'Saved' : 'Save to favorites';
      }
    }
  }

  async function deleteSpot(id, button) {
    const spot = findSpot(id);
    const ok = await confirmAction({
      title: 'Delete this spot?',
      message: `“${spot ? spot.title : 'This spot'}” and its photo, ratings and comments will be permanently deleted.`,
      confirmText: 'Delete spot',
    });
    if (!ok) return;
    try {
      await api(`/api/spots/${id}`, { method: 'DELETE', button });
      toast('Spot deleted.', 'success');
      state.detail = null;
      state.selectedId = null;
      await loadSpots();
      const route = currentRoute();
      if (route.name === 'spot') navigate('#/');
      else handleRoute();
    } catch (err) {
      toast(errorMessage(err), 'error', "Couldn't delete spot");
    }
  }

  // -------------------------------------------------------------------------
  // Create / edit spot form
  // -------------------------------------------------------------------------
  const spotDialog = $('#spot-dialog');
  const spotForm = $('#spot-form');
  const photoInput = $('#spot-photo');

  function buildTagCheckboxes() {
    $('#spot-tags').replaceChildren(
      ...state.tags.map((tag) =>
        h('label', { class: `chip ${tagClass(tag)}` }, h('input', { type: 'checkbox', name: 'tags', value: tag }), h('span', { class: 'chip__dot', 'aria-hidden': 'true' }), tag)
      )
    );
  }

  function startCreate() {
    requireLogin('Log in to add a spot.', () => {
      resetSpotForm('create');
      startPicking({
        text: 'Click the map where your spot is, or use one of these options.',
        onPick: (lat, lng) => {
          setFormLocation(lat, lng);
          openSpotDialog();
        },
      });
    });
  }

  function startEdit(id) {
    const spot = findSpot(id);
    if (!spot) return;
    resetSpotForm('edit', spot);
    openSpotDialog();
  }

  function resetSpotForm(mode, spot = null) {
    spotForm.reset();
    revokePreview();
    state.form = {
      mode,
      spotId: spot ? spot.id : null,
      lat: spot ? spot.lat : null,
      lng: spot ? spot.lng : null,
      existingPhoto: spot ? spot.photo_url : null,
      removePhoto: false,
      previewUrl: null,
    };
    $('#spot-form-title').textContent = mode === 'edit' ? 'Edit spot' : 'Add a spot';
    $('#spot-submit').textContent = mode === 'edit' ? 'Save changes' : 'Publish spot';
    if (spot) {
      $('#spot-title').value = spot.title;
      $('#spot-description').value = spot.description;
      spotForm.querySelectorAll('input[name="tags"]').forEach((cb) => (cb.checked = spot.tags.includes(cb.value)));
    }
    setFormLocation(state.form.lat, state.form.lng);
    updatePhotoPreview();
    setFormError('spot-error', '');
    spotForm.querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
    spotForm.querySelectorAll('[data-counter]').forEach(updateCounter);
  }

  function openSpotDialog() {
    openDialog(spotDialog, $('#spot-title'));
  }

  function setFormLocation(lat, lng) {
    state.form.lat = lat;
    state.form.lng = lng;
    const text = $('#spot-location-text');
    if (lat === null || lng === null) {
      text.textContent = 'No location chosen yet.';
      text.classList.add('is-missing');
      clearDraftMarker();
    } else {
      text.textContent = `Pinned at ${formatCoords(lat, lng)}`;
      text.classList.remove('is-missing');
      showDraftMarker(lat, lng);
    }
  }

  function pickLocationForForm() {
    closeDialog(spotDialog, { restoreFocus: false });
    startPicking({
      text: 'Click the map to move the spot, or use one of these options.',
      onPick: (lat, lng) => {
        setFormLocation(lat, lng);
        openDialog(spotDialog, $('#spot-location-text').nextElementSibling.querySelector('button'));
      },
      onCancel: () => openDialog(spotDialog, $('#spot-title')),
    });
  }

  async function useMyLocationForForm(button) {
    setBusy(button, true);
    try {
      const pos = await getPosition();
      setFormLocation(pos.lat, pos.lng);
      if (map) map.setView([pos.lat, pos.lng], 15);
      toast('Location set to where you are now.', 'success');
    } catch (err) {
      toast(err.message, 'error', 'Location unavailable');
    } finally {
      setBusy(button, false);
    }
  }

  async function pickMyLocation(button) {
    setBusy(button, true);
    try {
      const pos = await getPosition();
      if (map) map.setView([pos.lat, pos.lng], 15);
      completePick(pos.lat, pos.lng);
    } catch (err) {
      toast(err.message, 'error', 'Location unavailable');
    } finally {
      setBusy(button, false);
    }
  }

  function revokePreview() {
    if (state.form.previewUrl) URL.revokeObjectURL(state.form.previewUrl);
    state.form.previewUrl = null;
  }

  function updatePhotoPreview() {
    const wrap = $('#photo-preview');
    const img = $('#photo-preview-img');
    const src = state.form.previewUrl || (!state.form.removePhoto && state.form.existingPhoto);
    wrap.hidden = !src;
    if (src) img.src = src;
    else img.removeAttribute('src');
  }

  function validatePhotoFile(file) {
    if (!PHOTO_TYPES.includes(file.type)) return 'Photo must be a JPEG, PNG or WebP image.';
    if (file.size > MAX_PHOTO_BYTES) return `That photo is ${(file.size / 1024 / 1024).toFixed(1)} MB. Photos must be 5 MB or smaller.`;
    if (file.size === 0) return 'That file is empty.';
    return null;
  }

  photoInput.addEventListener('change', () => {
    revokePreview();
    const file = photoInput.files[0];
    if (file) {
      const problem = validatePhotoFile(file);
      if (problem) {
        photoInput.value = '';
        photoInput.setAttribute('aria-invalid', 'true');
        setFormError('spot-error', problem);
        toast(problem, 'error', 'Photo not accepted');
      } else {
        photoInput.removeAttribute('aria-invalid');
        setFormError('spot-error', '');
        state.form.previewUrl = URL.createObjectURL(file);
        state.form.removePhoto = false;
      }
    }
    updatePhotoPreview();
  });

  function removePhoto() {
    photoInput.value = '';
    revokePreview();
    if (state.form.existingPhoto) state.form.removePhoto = true;
    updatePhotoPreview();
    photoInput.focus();
  }

  spotForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    spotForm.querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
    const title = $('#spot-title').value.trim();
    const description = $('#spot-description').value.trim();
    const tags = [...spotForm.querySelectorAll('input[name="tags"]:checked')].map((cb) => cb.value);
    const file = photoInput.files[0];
    const { lat, lng } = state.form;

    const fail = (msg, el) => {
      setFormError('spot-error', msg);
      if (el) {
        el.setAttribute('aria-invalid', 'true');
        el.focus();
      }
    };
    if (lat === null || lng === null || !Number.isFinite(lat) || !Number.isFinite(lng)) return fail('Please choose a location on the map.', spotForm.querySelector('[data-action="form-pick-location"]'));
    if (!title) return fail('Please give your spot a title.', $('#spot-title'));
    if (title.length > 80) return fail('Title must be 80 characters or fewer.', $('#spot-title'));
    if (description.length > 1000) return fail('Description must be 1000 characters or fewer.', $('#spot-description'));
    if (file) {
      const problem = validatePhotoFile(file);
      if (problem) return fail(problem, photoInput);
    }
    setFormError('spot-error', '');

    const fd = new FormData();
    fd.append('title', title);
    fd.append('description', description);
    fd.append('lat', String(lat));
    fd.append('lng', String(lng));
    fd.append('tags', JSON.stringify(tags));
    if (state.form.removePhoto && !file) fd.append('removePhoto', 'true');
    if (file) fd.append('photo', file);

    const editing = state.form.mode === 'edit';
    const cancelBtn = spotForm.querySelector('.dialog__actions [data-action="close-dialog"]');
    cancelBtn.disabled = true;
    try {
      const data = await api(editing ? `/api/spots/${state.form.spotId}` : '/api/spots', {
        method: editing ? 'PUT' : 'POST',
        formData: fd,
        button: $('#spot-submit'),
      });
      revokePreview();
      clearDraftMarker();
      closeDialog(spotDialog, { restoreFocus: false });
      toast(editing ? 'Your changes were saved.' : 'Your spot is live on the map!', 'success', editing ? 'Spot updated' : 'Spot published');
      state.detail = null;
      if (!editing && state.total === 0) state.fitOnNextLoad = false;
      await loadSpots();
      const target = `#/spot/${data.spot.id}`;
      if (location.hash === target) openDetail(data.spot.id);
      else navigate(target);
    } catch (err) {
      setFormError('spot-error', errorMessage(err));
      toast(errorMessage(err), 'error', editing ? "Couldn't save changes" : "Couldn't publish spot");
      if (err.status === 401) {
        closeDialog(spotDialog, { restoreFocus: false });
        openAuthDialog('login', 'Your session expired. Please log in again.');
      }
    } finally {
      cancelBtn.disabled = false;
    }
  });

  // Live character counters for any [data-counter] field
  function updateCounter(field) {
    const out = document.getElementById(field.dataset.counter);
    if (out) out.textContent = `${field.value.length} / ${field.maxLength}`;
  }
  document.addEventListener('input', (e) => {
    if (e.target.matches && e.target.matches('[data-counter]')) updateCounter(e.target);
  });

  // -------------------------------------------------------------------------
  // Pages: favorites, profile, admin
  // -------------------------------------------------------------------------
  const pageView = $('#view-page');

  function pageHeader(title, subtitle, action) {
    return h('div', { class: 'page-header' }, h('div', null, h('h1', { id: 'page-title', tabindex: '-1' }, title), subtitle ? h('p', null, subtitle) : null), action || null);
  }

  function loginRequiredPage(title, text) {
    pageView.replaceChildren(
      pageHeader(title),
      emptyState({
        iconName: 'lock',
        title: 'Log in to continue',
        text,
        action: h('button', { type: 'button', class: 'btn btn--primary', 'data-action': 'open-login' }, 'Log in'),
        headingLevel: 'h2',
      })
    );
  }

  async function renderFavorites() {
    if (!state.user) return loginRequiredPage('My favorites', 'Save spots you want to visit and find them here.');
    if (!pageView.querySelector('[data-page="favorites"]')) {
      pageView.replaceChildren(h('div', { 'data-page': 'favorites' }, pageHeader('My favorites', 'Spots you saved for later.'), loadingState('Loading favorites…')));
    }
    try {
      const { spots } = await api('/api/spots/favorites');
      if (currentRoute().name !== 'favorites') return;
      const content = spots.length
        ? h(
            'ul',
            { class: 'card-grid' },
            spots.map((s) =>
              spotCard(s, {
                list: false,
                actions: h('button', { type: 'button', class: 'btn btn--ghost btn--small', 'data-action': 'toggle-favorite', 'data-id': s.id, 'aria-pressed': 'true', 'aria-label': `Remove ${s.title} from favorites` }, icon('heart', 'btn__icon icon--fill'), 'Remove'),
              })
            )
          )
        : emptyState({
            iconName: 'heart',
            title: 'No favorites yet',
            text: 'Open any spot and choose “Save to favorites” to keep it here.',
            action: h('a', { class: 'btn btn--primary', href: '#/' }, 'Browse the map'),
            headingLevel: 'h2',
          });
      pageView.replaceChildren(h('div', { 'data-page': 'favorites' }, pageHeader('My favorites', spots.length ? `${spots.length} saved ${spots.length === 1 ? 'spot' : 'spots'}` : 'Spots you saved for later.'), content));
    } catch (err) {
      pageView.replaceChildren(pageHeader('My favorites'), emptyState({ iconName: 'alert', error: true, title: "Couldn't load favorites", text: errorMessage(err), action: h('button', { type: 'button', class: 'btn btn--primary', 'data-action': 'retry-page' }, 'Try again'), headingLevel: 'h2' }));
      toast(errorMessage(err), 'error');
    }
  }

  async function renderProfile(username) {
    if (!username) {
      if (!state.user) return loginRequiredPage('Profile', 'Log in to see your profile, edit your bio and manage your spots.');
      username = state.user.username;
    }
    pageView.replaceChildren(loadingState('Loading profile…'));
    let data;
    try {
      data = await api(`/api/users/${encodeURIComponent(username)}`);
    } catch (err) {
      pageView.replaceChildren(
        emptyState({
          iconName: 'alert',
          error: err.status !== 404,
          title: err.status === 404 ? 'User not found' : "Couldn't load this profile",
          text: err.status === 404 ? `There's no ShotSpot user called “${username}”.` : errorMessage(err),
          action: h('a', { class: 'btn btn--primary', href: '#/' }, 'Back to the map'),
          headingLevel: 'h1',
        })
      );
      if (err.status !== 404) toast(errorMessage(err), 'error');
      return;
    }
    const route = currentRoute();
    if (route.name !== 'profile') return;

    const { user, isOwn, spots } = data;
    const bio = user.bio ? h('p', { class: 'profile-bio' }, user.bio) : h('p', { class: 'profile-bio profile-bio--empty' }, isOwn ? 'You haven’t written a bio yet.' : 'No bio yet.');

    let bioEditor = null;
    if (isOwn) {
      const textarea = h('textarea', { id: 'bio-input', name: 'bio', rows: 3, maxlength: 200, 'data-counter': 'bio-count' });
      textarea.value = user.bio;
      bioEditor = h(
        'form',
        { id: 'bio-form', class: 'form', novalidate: true },
        h('div', { class: 'field' }, h('label', { for: 'bio-input' }, 'Edit your bio'), textarea, h('p', { class: 'hint hint--counter', id: 'bio-count', 'aria-live': 'polite' }, `${user.bio.length} / 200`)),
        h('p', { class: 'form-error', id: 'bio-error', role: 'alert', hidden: true }),
        h('button', { type: 'submit', class: 'btn btn--primary', id: 'bio-submit' }, 'Save bio')
      );
    }

    const spotsContent = spots.length
      ? h('ul', { class: 'card-grid' }, spots.map((s) => spotCard(s, { list: false })))
      : emptyState({
          iconName: 'pin',
          title: isOwn ? 'You haven’t shared any spots yet' : `@${user.username} hasn’t shared any spots yet`,
          text: isOwn ? 'Pin your favorite place to shoot and it will show up here.' : 'Check back later to see their locations.',
          action: isOwn ? h('button', { type: 'button', class: 'btn btn--primary', 'data-action': 'add-spot' }, icon('plus', 'btn__icon'), 'Add a spot') : null,
        });

    pageView.replaceChildren(
      h(
        'div',
        { 'data-page': 'profile' },
        h(
          'section',
          { class: 'panel', 'aria-labelledby': 'page-title' },
          h(
            'div',
            { class: 'profile-head' },
            h('span', { class: 'avatar', 'aria-hidden': 'true' }, user.username.charAt(0)),
            h('div', null, h('h1', { id: 'page-title', tabindex: '-1' }, `@${user.username} `, user.role === 'admin' ? h('span', { class: 'badge' }, 'Admin') : null), h('p', { class: 'muted' }, `Joined ${monthFmt.format(new Date(user.created_at))} · ${spots.length} ${spots.length === 1 ? 'spot' : 'spots'}`))
          ),
          bio,
          bioEditor
        ),
        h('section', { 'aria-labelledby': 'profile-spots-title' }, h('div', { class: 'section-title' }, h('h2', { id: 'profile-spots-title' }, isOwn ? 'Your spots' : `Spots by @${user.username}`)), spotsContent)
      )
    );
  }

  async function saveBio(form) {
    const bio = $('#bio-input').value.trim();
    if (bio.length > 200) {
      setFormError('bio-error', 'Bio must be 200 characters or fewer.');
      return;
    }
    setFormError('bio-error', '');
    try {
      const data = await api('/api/users/me', { method: 'PUT', body: { bio }, button: $('#bio-submit') });
      state.user = data.user;
      toast('Your bio was updated.', 'success');
      const bioEl = form.parentElement.querySelector('.profile-bio');
      bioEl.textContent = data.user.bio || 'You haven’t written a bio yet.';
      bioEl.classList.toggle('profile-bio--empty', !data.user.bio);
    } catch (err) {
      setFormError('bio-error', errorMessage(err));
      toast(errorMessage(err), 'error', "Couldn't save bio");
    }
  }

  // ----- Admin panel -----
  let adminTab = 'users';

  async function renderAdmin() {
    if (!state.user) return loginRequiredPage('Admin', 'Administrators can log in to moderate users and content.');
    if (!isAdmin()) {
      pageView.replaceChildren(emptyState({ iconName: 'lock', title: 'Admins only', text: 'You need an administrator account to view this page.', action: h('a', { class: 'btn btn--primary', href: '#/' }, 'Back to the map'), headingLevel: 'h1' }));
      return;
    }
    const tabs = [
      ['users', 'Users'],
      ['spots', 'Spots'],
      ['reviews', 'Reviews'],
    ];
    const tabList = h(
      'div',
      { class: 'admin-tabs', role: 'tablist', 'aria-label': 'Admin sections' },
      tabs.map(([key, label]) =>
        h('button', { type: 'button', role: 'tab', id: `admin-tab-${key}`, 'aria-selected': String(adminTab === key), 'aria-controls': 'admin-panel', tabindex: adminTab === key ? '0' : '-1', 'data-action': 'admin-tab', 'data-tab': key }, label)
      )
    );
    const panel = h('div', { id: 'admin-panel', role: 'tabpanel', 'aria-labelledby': `admin-tab-${adminTab}` }, loadingState('Loading…'));
    pageView.replaceChildren(h('div', { 'data-page': 'admin' }, pageHeader('Admin panel', 'Moderate users, spots and reviews.'), tabList, panel));

    try {
      const data = await api(`/api/admin/${adminTab}`);
      if (currentRoute().name !== 'admin') return;
      panel.replaceChildren(adminTable(adminTab, data[adminTab]));
    } catch (err) {
      panel.replaceChildren(emptyState({ iconName: 'alert', error: true, title: "Couldn't load this section", text: errorMessage(err), action: h('button', { type: 'button', class: 'btn btn--primary', 'data-action': 'retry-page' }, 'Try again') }));
      toast(errorMessage(err), 'error');
    }
  }

  function td(label, content, cls) {
    return h('td', { 'data-label': label, class: cls || false }, content);
  }

  function adminTable(kind, rows) {
    if (!rows.length) {
      return emptyState({ iconName: kind === 'users' ? 'lock' : kind === 'spots' ? 'pin' : 'search', title: `No ${kind} yet`, text: kind === 'users' ? 'Registered users will appear here.' : `${kind[0].toUpperCase() + kind.slice(1)} will appear here once people add them.` });
    }
    let head;
    let body;
    if (kind === 'users') {
      head = ['Username', 'Role', 'Status', 'Spots', 'Reviews', 'Joined', 'Actions'];
      body = rows.map((u) => {
        const self = u.id === state.user.id;
        return h(
          'tr',
          null,
          td('Username', [h('a', { href: `#/profile/${u.username}` }, `@${u.username}`), self ? ' (you)' : '']),
          td('Role', h('span', { class: 'badge' }, u.role)),
          td('Status', u.is_banned ? h('span', { class: 'badge badge--danger' }, 'Banned') : h('span', { class: 'badge badge--success' }, 'Active')),
          td('Spots', String(u.spot_count)),
          td('Reviews', String(u.review_count)),
          td('Joined', formatDate(u.created_at)),
          td(
            'Actions',
            self
              ? h('span', { class: 'muted' }, 'You can’t change your own account')
              : h(
                  'div',
                  { class: 'cell-actions' },
                  h('button', { type: 'button', class: `btn btn--small ${u.is_banned ? 'btn--secondary' : 'btn--danger-outline'}`, 'data-action': 'admin-ban', 'data-id': u.id, 'data-username': u.username, 'data-banned': String(!u.is_banned) }, u.is_banned ? 'Unban' : 'Ban'),
                  h('button', { type: 'button', class: 'btn btn--small btn--ghost', 'data-action': 'admin-role', 'data-id': u.id, 'data-username': u.username, 'data-role': u.role === 'admin' ? 'user' : 'admin' }, u.role === 'admin' ? 'Demote to user' : 'Promote to admin')
                )
          )
        );
      });
    } else if (kind === 'spots') {
      head = ['Title', 'Owner', 'Reviews', 'Created', 'Actions'];
      body = rows.map((s) =>
        h(
          'tr',
          null,
          td('Title', h('a', { href: `#/spot/${s.id}` }, s.title), 'cell-text'),
          td('Owner', h('a', { href: `#/profile/${s.owner}` }, `@${s.owner}`)),
          td('Reviews', String(s.review_count)),
          td('Created', formatDate(s.created_at)),
          td('Actions', h('div', { class: 'cell-actions' }, h('button', { type: 'button', class: 'btn btn--small btn--danger-outline', 'data-action': 'admin-delete-spot', 'data-id': s.id, 'data-title': s.title }, 'Delete')))
        )
      );
    } else {
      head = ['Spot', 'Author', 'Rating', 'Comment', 'Date', 'Actions'];
      body = rows.map((r) =>
        h(
          'tr',
          null,
          td('Spot', h('a', { href: `#/spot/${r.spot_id}` }, r.spot_title), 'cell-text'),
          td('Author', h('a', { href: `#/profile/${r.username}` }, `@${r.username}`)),
          td('Rating', starsDisplay(r.rating)),
          td('Comment', r.comment || h('span', { class: 'muted' }, '—'), 'cell-text'),
          td('Date', formatDate(r.created_at)),
          td('Actions', h('div', { class: 'cell-actions' }, h('button', { type: 'button', class: 'btn btn--small btn--danger-outline', 'data-action': 'admin-delete-review', 'data-id': r.id }, 'Delete')))
        )
      );
    }
    return h(
      'div',
      { class: 'table-wrap' },
      h('table', { class: 'data-table' }, h('caption', { class: 'visually-hidden' }, `${kind[0].toUpperCase() + kind.slice(1)} (${rows.length})`), h('thead', null, h('tr', null, head.map((c) => h('th', { scope: 'col' }, c)))), h('tbody', null, body))
    );
  }

  async function adminAction(el) {
    const { action, id } = el.dataset;
    try {
      if (action === 'admin-ban') {
        const banned = el.dataset.banned === 'true';
        if (banned) {
          const ok = await confirmAction({ title: `Ban @${el.dataset.username}?`, message: 'They will be logged out and won’t be able to log in until unbanned. Their spots stay visible.', confirmText: 'Ban user' });
          if (!ok) return;
        }
        await api(`/api/admin/users/${id}/ban`, { method: 'PUT', body: { banned }, button: el });
        toast(banned ? `@${el.dataset.username} was banned.` : `@${el.dataset.username} was unbanned.`, 'success');
      } else if (action === 'admin-role') {
        const role = el.dataset.role;
        const ok = await confirmAction({ title: role === 'admin' ? `Make @${el.dataset.username} an admin?` : `Remove admin from @${el.dataset.username}?`, message: role === 'admin' ? 'Admins can moderate all users and content.' : 'They will become a regular user.', confirmText: role === 'admin' ? 'Promote' : 'Demote' });
        if (!ok) return;
        await api(`/api/admin/users/${id}/role`, { method: 'PUT', body: { role }, button: el });
        toast(`@${el.dataset.username} is now ${role === 'admin' ? 'an admin' : 'a regular user'}.`, 'success');
      } else if (action === 'admin-delete-spot') {
        const ok = await confirmAction({ title: 'Delete this spot?', message: `“${el.dataset.title}” and its photo, ratings and comments will be permanently deleted.`, confirmText: 'Delete spot' });
        if (!ok) return;
        await api(`/api/admin/spots/${id}`, { method: 'DELETE', button: el });
        toast('Spot deleted.', 'success');
        loadSpots();
      } else if (action === 'admin-delete-review') {
        const ok = await confirmAction({ title: 'Delete this review?', message: 'The rating and comment will be permanently removed.', confirmText: 'Delete review' });
        if (!ok) return;
        await api(`/api/admin/reviews/${id}`, { method: 'DELETE', button: el });
        toast('Review deleted.', 'success');
        loadSpots();
      }
      await renderAdmin();
      const tab = $(`#admin-tab-${adminTab}`);
      if (tab) tab.focus();
    } catch (err) {
      toast(errorMessage(err), 'error', 'Action failed');
    }
  }

  // -------------------------------------------------------------------------
  // Router (hash based: #/, #/spot/:id, #/favorites, #/profile[/:user], #/admin)
  // -------------------------------------------------------------------------
  function currentRoute() {
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
    if (parts.length === 0) return { name: 'map' };
    if (parts[0] === 'spot' && /^\d+$/.test(parts[1] || '')) return { name: 'spot', id: Number(parts[1]) };
    if (parts[0] === 'favorites') return { name: 'favorites' };
    if (parts[0] === 'profile') return { name: 'profile', username: parts[1] || null };
    if (parts[0] === 'admin') return { name: 'admin' };
    return { name: 'notfound' };
  }
  const isMapRoute = () => ['map', 'spot'].includes(currentRoute().name);

  function navigate(hash) {
    if (location.hash === hash) handleRoute();
    else location.hash = hash;
  }

  function showView(which) {
    const toMap = which === 'map';
    const wasHidden = viewMap.hidden;
    viewMap.hidden = !toMap;
    pageView.hidden = toMap;
    if (toMap && wasHidden) refreshMapSize();
  }

  function setNavActive(name) {
    document.querySelectorAll('[data-nav]').forEach((link) => {
      if (link.dataset.nav === name) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
  }

  let previousRouteName = null;
  async function handleRoute() {
    const route = currentRoute();
    const changedView = previousRouteName !== route.name;
    previousRouteName = route.name;
    if (state.picking && !isMapRoute()) cancelPick();
    closeNav();

    const navName = route.name === 'spot' ? 'map' : route.name === 'profile' && route.username && (!state.user || route.username.toLowerCase() !== state.user.username.toLowerCase()) ? null : route.name;
    setNavActive(navName);

    switch (route.name) {
      case 'map':
        showView('map');
        showListPanel();
        document.title = 'ShotSpot · Find great photo locations';
        return;
      case 'spot':
        showView('map');
        document.title = 'Spot details · ShotSpot';
        await openDetail(route.id);
        if (state.detail) document.title = `${state.detail.spot.title} · ShotSpot`;
        return;
      case 'favorites':
        showView('page');
        document.title = 'My favorites · ShotSpot';
        await renderFavorites();
        break;
      case 'profile':
        showView('page');
        document.title = `${route.username ? '@' + route.username : 'Profile'} · ShotSpot`;
        await renderProfile(route.username);
        break;
      case 'admin':
        showView('page');
        document.title = 'Admin · ShotSpot';
        await renderAdmin();
        break;
      default:
        showView('page');
        document.title = 'Page not found · ShotSpot';
        pageView.replaceChildren(emptyState({ iconName: 'search', title: 'Page not found', text: "That page doesn't exist.", action: h('a', { class: 'btn btn--primary', href: '#/' }, 'Back to the map'), headingLevel: 'h1' }));
    }
    if (changedView) {
      const title = pageView.querySelector('h1');
      if (title) {
        if (!title.hasAttribute('tabindex')) title.setAttribute('tabindex', '-1');
        title.focus();
      }
      window.scrollTo(0, 0);
    }
  }

  window.addEventListener('hashchange', () => {
    handleRoute().catch(() => toast('Something went wrong loading that page.', 'error'));
  });

  // -------------------------------------------------------------------------
  // Event delegation for every [data-action] control
  // -------------------------------------------------------------------------
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el || el.disabled) return;
    const { action } = el.dataset;
    const id = el.dataset.id ? Number(el.dataset.id) : null;

    switch (action) {
      case 'open-login':
        openAuthDialog('login', el.dataset.notice);
        break;
      case 'open-register':
        openAuthDialog('register');
        break;
      case 'auth-switch':
        setAuthMode(authMode === 'login' ? 'register' : 'login');
        $('#auth-username').focus();
        break;
      case 'logout':
        logout(el);
        break;
      case 'close-dialog':
        handleDialogDismiss(el.closest('dialog'));
        break;
      case 'dismiss-toast':
        el.closest('.toast').remove();
        break;
      case 'add-spot':
        closeNav();
        startCreate();
        break;
      case 'mobile-tab':
        setMobileTab(el.dataset.tab);
        break;
      case 'toggle-tag': {
        const tag = el.dataset.tag;
        if (state.filters.tags.has(tag)) state.filters.tags.delete(tag);
        else state.filters.tags.add(tag);
        el.setAttribute('aria-pressed', String(state.filters.tags.has(tag)));
        state.fitOnNextLoad = true;
        loadSpots();
        break;
      }
      case 'clear-filters':
        clearFilters();
        break;
      case 'near-me':
        toggleNearMe(el);
        break;
      case 'retry-spots':
        loadSpots();
        break;
      case 'retry-page':
        handleRoute();
        break;
      case 'open-spot':
        if (map) map.closePopup();
        navigate(`#/spot/${id}`);
        break;
      case 'show-on-map': {
        const spot = findSpot(id);
        if (spot) {
          if (MOBILE_QUERY.matches) setMobileTab('map');
          focusSpotOnMap(spot, { openPopup: true });
          $('#map').focus();
        }
        break;
      }
      case 'toggle-favorite':
        toggleFavorite(id, el);
        break;
      case 'edit-spot':
        startEdit(id);
        break;
      case 'delete-spot':
        deleteSpot(id, el);
        break;
      case 'delete-review':
        deleteReview(id, el);
        break;
      case 'pick-center':
        if (map) {
          const c = map.getCenter();
          completePick(c.lat, c.lng);
        }
        break;
      case 'pick-my-location':
        pickMyLocation(el);
        break;
      case 'pick-cancel':
        cancelPick();
        break;
      case 'form-pick-location':
        pickLocationForForm();
        break;
      case 'form-my-location':
        useMyLocationForForm(el);
        break;
      case 'remove-photo':
        removePhoto();
        break;
      case 'admin-tab':
        adminTab = el.dataset.tab;
        renderAdmin().then(() => {
          const tab = $(`#admin-tab-${adminTab}`);
          if (tab) tab.focus();
        });
        break;
      case 'admin-ban':
      case 'admin-role':
      case 'admin-delete-spot':
      case 'admin-delete-review':
        adminAction(el);
        break;
      default:
        break;
    }
  });

  // Arrow-key navigation between admin tabs (WAI-ARIA tabs pattern)
  document.addEventListener('keydown', (e) => {
    const tab = e.target.closest && e.target.closest('.admin-tabs [role="tab"]');
    if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const tabs = [...tab.parentElement.querySelectorAll('[role="tab"]')];
    let i = tabs.indexOf(tab);
    if (e.key === 'ArrowLeft') i = (i - 1 + tabs.length) % tabs.length;
    if (e.key === 'ArrowRight') i = (i + 1) % tabs.length;
    if (e.key === 'Home') i = 0;
    if (e.key === 'End') i = tabs.length - 1;
    e.preventDefault();
    tabs[i].click();
  });

  // Delegated form submits for dynamically rendered forms
  document.addEventListener('submit', (e) => {
    if (e.target.id === 'review-form') {
      e.preventDefault();
      submitReview(e.target);
    } else if (e.target.id === 'bio-form') {
      e.preventDefault();
      saveBio(e.target);
    }
  });

  MOBILE_QUERY.addEventListener('change', () => refreshMapSize());
  window.addEventListener('resize', () => {
    if (!MOBILE_QUERY.matches) refreshMapSize();
  });

  // Last-resort safety net so a bug never leaves the UI silent.
  window.addEventListener('unhandledrejection', (e) => {
    e.preventDefault();
    toast('Something went wrong. Please try again.', 'error');
  });

  // -------------------------------------------------------------------------
  // Boot
  // -------------------------------------------------------------------------
  async function init() {
    buildTagFilter();
    buildTagCheckboxes();
    initMap();
    try {
      await refreshSession();
    } catch (err) {
      toast(errorMessage(err), 'error', "Couldn't connect");
    }
    await Promise.all([loadSpots(), handleRoute()]);
  }

  init();
})();
