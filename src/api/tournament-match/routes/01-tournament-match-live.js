'use strict';

/** Live entry of a match (Turnier-Admin role, see the controller). */
const route = (method, path, handler) => ({ method, path, handler: `api::tournament-match.tournament-match.${handler}`, config: {} });

module.exports = {
  routes: [
    route('POST', '/tournament-matches/:documentId/events', 'addEvent'),
    route('DELETE', '/tournament-matches/:documentId/events/:eventId', 'removeEvent'),
    route('POST', '/tournament-matches/:documentId/clock', 'clock'),
  ],
};
