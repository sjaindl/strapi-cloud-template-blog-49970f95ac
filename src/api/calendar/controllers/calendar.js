'use strict';

/**
 * calendar controller.
 *
 * GET /api/calendar collects the club's dates for the calendar on the website's home page: matches, active club
 * events, the Hallenturnier, public tournaments of the Turnierplaner, the hand-maintained `termin` entries and the
 * birthdays of Kader and Aktiv players (src/utils/calendar.js merges them). Switched off in the single type "Kalender" (`active`), the list is empty, which
 * hides the widget; without an entry it is on. Answers are cached for a minute.
 */

const { buildCalendar, fromDate } = require('../../../utils/calendar');

const CACHE_MS = 60 * 1000;
let cache = null; // { entries, expiresAt }

const findAll = (uid, params) => strapi.documents(uid).findMany({ limit: -1, ...params });

async function load() {
  const settings = await strapi.documents('api::calendar.calendar').findFirst({ fields: ['active'] });
  if (settings?.active === false) {
    return [];
  }
  const from = fromDate();
  const since = { date: { $gte: from } };
  const [matches, clubEvents, hallenturnier, tournaments, termine, players] = await Promise.all([
    findAll('api::match.match', {
      filters: since,
      fields: ['competition', 'round', 'stage', 'title', 'date', 'time', 'venue', 'homeTeam', 'awayTeam'],
      populate: { season: { fields: ['key'] } },
    }),
    findAll('api::club-event.club-event', {
      filters: { ...since, active: true },
      fields: ['slug', 'title', 'lead', 'date', 'startTime', 'location'],
    }),
    strapi.documents('api::hallenturnier.hallenturnier').findFirst({ fields: ['title', 'lead', 'date', 'location'] }),
    findAll('api::tournament.tournament', {
      filters: { ...since, status: { $ne: 'draft' } },
      fields: ['slug', 'name', 'lead', 'date', 'startTime', 'venue'],
      populate: { clubEvent: { fields: ['slug'] } },
    }),
    findAll('api::termin.termin', {
      filters: { $or: [since, { endDate: { $gte: from } }] },
      fields: ['title', 'date', 'startTime', 'endDate', 'location', 'description', 'category', 'link'],
    }),
    findAll('api::player.player', {
      filters: { squad: { $in: ['Kader', 'Aktiv'] }, birthday: { $notNull: true } },
      fields: ['firstName', 'lastName', 'birthday'],
    }),
  ]);
  return buildCalendar({ matches, clubEvents, hallenturnier, tournaments, termine, players }, from);
}

module.exports = {
  /** GET /api/calendar → [{ key, type, title, date, time, endDate, location, description, ref }] */
  async find(ctx) {
    if (!cache || cache.expiresAt < Date.now()) {
      cache = { entries: await load(), expiresAt: Date.now() + CACHE_MS };
    }
    ctx.set('Cache-Control', 'public, max-age=60');
    ctx.body = cache.entries;
  },
};
