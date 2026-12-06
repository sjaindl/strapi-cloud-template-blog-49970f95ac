'use strict';

/**
 * Turnierplaner routes besides the core CRUD (see the controller). `live` and `stream` are public; the others
 * need a login with a role that has the action (Turnier-Admin, set up by scripts/setup-tournament.js).
 */
const route = (method, path, handler, config = {}) => ({ method, path, handler: `api::tournament.tournament.${handler}`, config });

module.exports = {
  routes: [
    route('GET', '/tournaments/presets', 'presets'),
    route('GET', '/tournaments/overview', 'overview'),
    route('GET', '/tournaments/:slug/live', 'live', { auth: false }),
    route('GET', '/tournaments/:slug/stream', 'stream', { auth: false }),
    route('GET', '/tournaments/:documentId/admin', 'admin'),
    route('POST', '/tournaments/:documentId/draw', 'drawStart'),
    route('POST', '/tournaments/:documentId/draw/next', 'drawNext'),
    route('POST', '/tournaments/:documentId/draw/undo', 'drawUndo'),
    route('POST', '/tournaments/:documentId/draw/swap', 'drawSwap'),
    route('POST', '/tournaments/:documentId/draw/confirm', 'drawConfirm'),
    route('DELETE', '/tournaments/:documentId/draw', 'drawReset'),
    route('POST', '/tournaments/:documentId/schedule', 'reschedule'),
    route('POST', '/tournaments/:documentId/import-registrations', 'importRegistrations'),
  ],
};
