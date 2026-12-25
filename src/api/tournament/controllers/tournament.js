'use strict';

/**
 * tournament controller.
 *
 * Public: the tournament list and single entries hide drafts; `live` returns everything the Turnierplaner shows
 * in one snapshot (tables, KO bracket, statistics computed on the fly, cached until the next change) and `stream`
 * tells open pages about changes via Server-Sent Events.
 * Turnier-Admin role: `overview` (the list with team and match counts), `admin` (snapshot with the full draw and team contacts), the draw, the schedule and the
 * import of the registrations of the linked event. Kantine role (and Turnier-Admin): the Kantinenwertung
 * (`canteenOverview`, `canteen`, `canteenBook`, `canteenStorno`).
 */

const { PassThrough } = require('stream');
const { createCoreController } = require('@strapi/strapi').factories;
const bus = require('../../../utils/tournament/bus');
const repository = require('../../../utils/tournament/repository');
const { PRESETS } = require('../../../utils/tournament/presets');
const { TIEBREAKERS } = require('../../../utils/tournament/standings');

const UID = 'api::tournament.tournament';
const HEARTBEAT_MS = 20 * 1000;
const MAX_STREAMS = 1000;
const cache = new Map(); // slug → { id, version, body }

/** Answers TournamentErrors with their status and the message for the admin; anything else is a server error. */
async function handle(ctx, action) {
  try {
    ctx.body = (await action()) ?? { ok: true };
  } catch (error) {
    if (!(error instanceof repository.TournamentError)) throw error;
    ctx.status = error.status;
    ctx.body = { data: null, error: { status: error.status, name: 'TournamentError', message: error.message } };
  }
}

const publicTournament = (strapi, slug) =>
  strapi.documents(UID).findFirst({ filters: { slug, status: { $ne: 'draft' } }, fields: ['documentId', 'slug'] });

module.exports = createCoreController(UID, ({ strapi }) => ({
  /** Without login, drafts are not listed. */
  async find(ctx) {
    if (!ctx.state.user) {
      const filters = ctx.query.filters && typeof ctx.query.filters === 'object' ? ctx.query.filters : {};
      ctx.query = { ...ctx.query, filters: { $and: [filters, { status: { $ne: 'draft' } }] } };
    }
    return super.find(ctx);
  },

  async findOne(ctx) {
    const response = await super.findOne(ctx);
    if (!ctx.state.user && response?.data?.status === 'draft') {
      return ctx.notFound();
    }
    return response;
  },

  /** GET /api/tournaments/:slug/live */
  async live(ctx) {
    const { slug } = ctx.params;
    const cached = cache.get(slug);
    if (cached && cached.version === bus.version(cached.id)) {
      ctx.body = cached.body;
      return;
    }
    const tournament = await publicTournament(strapi, slug);
    if (!tournament) {
      cache.delete(slug);
      return ctx.notFound('Turnier nicht gefunden.');
    }
    // The version is read before loading: a change during the load makes the cache entry outdated, not wrong.
    const version = bus.version(tournament.documentId);
    const body = repository.snapshot(await repository.loadById(strapi, tournament.documentId));
    body.version = version;
    cache.set(slug, { id: tournament.documentId, version, body });
    ctx.body = body;
  },

  /** GET /api/tournaments/:slug/stream — "update" events with the new version; a comment every 20 s keeps proxies open. */
  async stream(ctx) {
    const tournament = await publicTournament(strapi, ctx.params.slug);
    if (!tournament) {
      return ctx.notFound('Turnier nicht gefunden.');
    }
    if (bus.subscriberCount() >= MAX_STREAMS) {
      ctx.status = 503;
      ctx.body = { data: null, error: { status: 503, name: 'ServiceUnavailable', message: 'Zu viele Verbindungen, bitte später erneut versuchen.' } };
      return;
    }

    ctx.req.socket.setTimeout(0);
    ctx.req.socket.setNoDelay(true);
    ctx.req.socket.setKeepAlive(true);
    ctx.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    ctx.status = 200;

    const stream = new PassThrough();
    const send = (version) => stream.write(`event: update\ndata: ${JSON.stringify({ version })}\n\n`);
    const unsubscribe = bus.subscribe(tournament.documentId, send);
    const heartbeat = setInterval(() => stream.write(': ping\n\n'), HEARTBEAT_MS);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      stream.end();
    };
    ctx.req.on('close', close);
    stream.on('error', close);

    stream.write('retry: 5000\n\n');
    send(bus.version(tournament.documentId));
    ctx.body = stream;
  },

  /** GET /api/tournaments/:documentId/admin */
  async admin(ctx) {
    await handle(ctx, async () => {
      const data = await repository.loadById(strapi, ctx.params.documentId);
      if (!data) throw new repository.TournamentError('Turnier nicht gefunden.', 404);
      return repository.snapshot(data, { admin: true });
    });
  },

  /** GET /api/tournaments/overview — all tournaments (drafts too) with their team and match counts. */
  async overview(ctx) {
    ctx.body = { data: await repository.overview(strapi) };
  },

  /** GET /api/tournaments/canteen — tournaments with a Kantinenwertung (Kantine and Turnier-Admin roles). */
  async canteenOverview(ctx) {
    ctx.body = { data: await repository.canteenOverview(strapi) };
  },

  /** GET /api/tournaments/:documentId/canteen — drinks, teams, the table with amounts and the latest bookings. */
  async canteen(ctx) {
    // The version lets the page skip reloads for changes it has already seen (like the live snapshot).
    const version = bus.version(ctx.params.documentId);
    await handle(ctx, async () => ({ ...(await repository.canteen(strapi, ctx.params.documentId)), version }));
  },

  /** POST /api/tournaments/:documentId/canteen/bookings { team, drink, quantity } */
  async canteenBook(ctx) {
    await handle(ctx, () => repository.bookDrink(strapi, ctx.params.documentId, ctx.request.body ?? {}));
  },

  /** DELETE /api/tournaments/:documentId/canteen/bookings/:booking (storno) */
  async canteenStorno(ctx) {
    await handle(ctx, () => repository.cancelBooking(strapi, ctx.params.documentId, ctx.params.booking));
  },

  /** GET /api/tournaments/presets — the sport templates and the available tiebreakers for the admin wizard. */
  async presets(ctx) {
    ctx.body = { presets: PRESETS, tiebreakers: TIEBREAKERS };
  },

  /** POST /api/tournaments/:documentId/draw { mode: 'live' | 'instant' } */
  async drawStart(ctx) {
    await handle(ctx, () => repository.startDraw(strapi, ctx.params.documentId, { mode: ctx.request.body?.mode }));
  },

  /** POST /api/tournaments/:documentId/draw/next */
  async drawNext(ctx) {
    await handle(ctx, () => repository.stepDraw(strapi, ctx.params.documentId, 1));
  },

  /** POST /api/tournaments/:documentId/draw/undo */
  async drawUndo(ctx) {
    await handle(ctx, () => repository.stepDraw(strapi, ctx.params.documentId, -1));
  },

  /** POST /api/tournaments/:documentId/draw/swap { a, b } (team documentIds) */
  async drawSwap(ctx) {
    const { a, b } = ctx.request.body ?? {};
    await handle(ctx, () => repository.swapDraw(strapi, ctx.params.documentId, a, b));
  },

  /** POST /api/tournaments/:documentId/knockout/swap { a, b } (slots { match, side }) — swaps two KO slots of a round. */
  async knockoutSwap(ctx) {
    const { a, b } = ctx.request.body ?? {};
    await handle(ctx, () => repository.swapKnockout(strapi, ctx.params.documentId, a, b));
  },

  /** POST /api/tournaments/:documentId/knockout/slot { match, side, team } — a team (documentId) or 'bye' (Freilos). */
  async knockoutSlot(ctx) {
    const { match, side, team } = ctx.request.body ?? {};
    await handle(ctx, () => repository.setKnockoutSlot(strapi, ctx.params.documentId, { match, side }, team));
  },

  /** POST /api/tournaments/:documentId/knockout/reset { match, side } — the slot's planned placeholder again. */
  async knockoutReset(ctx) {
    const { match, side } = ctx.request.body ?? {};
    await handle(ctx, () => repository.resetKnockoutSlot(strapi, ctx.params.documentId, { match, side }));
  },

  /** POST /api/tournaments/:documentId/groups/swap { a, b } (places { group, index }) — swaps two places of a Zwischenrunde. */
  async groupSwap(ctx) {
    const { a, b } = ctx.request.body ?? {};
    await handle(ctx, () => repository.swapGroupPlaces(strapi, ctx.params.documentId, a, b));
  },

  /** POST /api/tournaments/:documentId/groups/place { group, index, team } — a team (documentId) or 'bye' (Freilos). */
  async groupPlace(ctx) {
    const { group, index, team } = ctx.request.body ?? {};
    await handle(ctx, () => repository.setGroupPlace(strapi, ctx.params.documentId, { group, index }, team));
  },

  /** POST /api/tournaments/:documentId/groups/reset { group, index } — the place's planned placeholder again. */
  async groupReset(ctx) {
    const { group, index } = ctx.request.body ?? {};
    await handle(ctx, () => repository.resetGroupPlace(strapi, ctx.params.documentId, { group, index }));
  },

  /** POST /api/tournaments/:documentId/draw/confirm — creates groups, matches and the schedule. */
  async drawConfirm(ctx) {
    await handle(ctx, () => repository.confirmDraw(strapi, ctx.params.documentId));
  },

  /** DELETE /api/tournaments/:documentId/draw — removes groups and matches (before the first match). */
  async drawReset(ctx) {
    await handle(ctx, () => repository.resetDraw(strapi, ctx.params.documentId));
  },

  /** POST /api/tournaments/:documentId/schedule/swap — swaps the times and fields of two scheduled matches. */
  async matchSwap(ctx) {
    const { a, b } = ctx.request.body ?? {};
    await handle(ctx, () => repository.swapMatches(strapi, ctx.params.documentId, a, b));
  },

  /** POST /api/tournaments/:documentId/schedule — plans times and fields again (before the first match). */
  async reschedule(ctx) {
    await handle(ctx, () => repository.reschedule(strapi, ctx.params.documentId));
  },

  /** POST /api/tournaments/:documentId/import-registrations */
  async importRegistrations(ctx) {
    await handle(ctx, () => repository.importRegistrations(strapi, ctx.params.documentId));
  },
}));
