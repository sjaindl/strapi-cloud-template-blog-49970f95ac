'use strict';

/**
 * tournament-match controller.
 *
 * Live entry (Turnier-Admin role): events change the score on the server, so two people entering at the same
 * time cannot overwrite each other's goals. Status and score corrections use the core update.
 */

const { createCoreController } = require('@strapi/strapi').factories;
const repository = require('../../../utils/tournament/repository');

const UID = 'api::tournament-match.tournament-match';

async function handle(ctx, action) {
  try {
    ctx.body = { data: await action() };
  } catch (error) {
    if (!(error instanceof repository.TournamentError)) throw error;
    ctx.status = error.status;
    ctx.body = { data: null, error: { status: error.status, name: 'TournamentError', message: error.message } };
  }
}

module.exports = createCoreController(UID, ({ strapi }) => ({
  /** POST /api/tournament-matches/:documentId/events { type, side: 'home' | 'away', player, minute } */
  async addEvent(ctx) {
    const { type, side, player, minute } = ctx.request.body ?? {};
    await handle(ctx, () =>
      repository.addEvent(strapi, ctx.params.documentId, { type, side, player, minute: minute === undefined || minute === null ? undefined : Number(minute) })
    );
  },

  /** DELETE /api/tournament-matches/:documentId/events/:eventId */
  async removeEvent(ctx) {
    await handle(ctx, () => repository.removeEvent(strapi, ctx.params.documentId, ctx.params.eventId));
  },

  /** POST /api/tournament-matches/:documentId/clock { action: 'start' | 'pause' | 'reset', at?: seconds (pause) } */
  async clock(ctx) {
    await handle(ctx, () => repository.clock(strapi, ctx.params.documentId, ctx.request.body?.action, ctx.request.body?.at));
  },
}));
