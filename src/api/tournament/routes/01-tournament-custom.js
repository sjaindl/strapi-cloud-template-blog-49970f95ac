'use strict';

/**
 * Turnierplaner routes besides the core CRUD (see the controller). `live` and `stream` are public; the others
 * need a login with a role that has the action (Turnier-Admin; the canteen ones also Kantine — set up by
 * scripts/migrate-tournament.js).
 */
const route = (method, path, handler, config = {}) => ({ method, path, handler: `api::tournament.tournament.${handler}`, config });

module.exports = {
  routes: [
    route('GET', '/tournaments/presets', 'presets'),
    route('GET', '/tournaments/overview', 'overview'),
    route('GET', '/tournaments/canteen', 'canteenOverview'),
    route('GET', '/tournaments/:slug/live', 'live', { auth: false }),
    route('GET', '/tournaments/:slug/stream', 'stream', { auth: false }),
    route('GET', '/tournaments/:documentId/admin', 'admin'),
    route('POST', '/tournaments/:documentId/draw', 'drawStart'),
    route('POST', '/tournaments/:documentId/draw/next', 'drawNext'),
    route('POST', '/tournaments/:documentId/draw/undo', 'drawUndo'),
    route('POST', '/tournaments/:documentId/draw/swap', 'drawSwap'),
    route('POST', '/tournaments/:documentId/draw/confirm', 'drawConfirm'),
    route('DELETE', '/tournaments/:documentId/draw', 'drawReset'),
    route('POST', '/tournaments/:documentId/knockout/swap', 'knockoutSwap'),
    route('POST', '/tournaments/:documentId/knockout/slot', 'knockoutSlot'),
    route('POST', '/tournaments/:documentId/knockout/reset', 'knockoutReset'),
    route('POST', '/tournaments/:documentId/groups/swap', 'groupSwap'),
    route('POST', '/tournaments/:documentId/groups/place', 'groupPlace'),
    route('POST', '/tournaments/:documentId/groups/reset', 'groupReset'),
    route('POST', '/tournaments/:documentId/schedule', 'reschedule'),
    route('POST', '/tournaments/:documentId/schedule/swap', 'matchSwap'),
    route('POST', '/tournaments/:documentId/import-registrations', 'importRegistrations'),
    route('GET', '/tournaments/:documentId/canteen', 'canteen'),
    route('POST', '/tournaments/:documentId/canteen/bookings', 'canteenBook'),
    route('DELETE', '/tournaments/:documentId/canteen/bookings/:booking', 'canteenStorno'),
  ],
};
