'use strict';

/**
 * Document Service middleware of the Turnierplaner (admin panel, REST API and scripts alike):
 * - a new tournament gets the template of its sport, a slug and a seed,
 * - deleting a tournament deletes its teams, stages, groups, matches and Kantine drinks and bookings (a deleted
 *   team or drink takes its bookings along),
 * - after a match or group changes, the KO teams and the tournament status are brought up to date,
 * - every change is announced to the live stream (SSE) of the tournament.
 */

const bus = require('./bus');
const { UID, advance, applyDefaults, isAdvancing } = require('./repository');

const CHILDREN = [UID.booking, UID.drink, UID.match, UID.group, UID.stage, UID.team];
const ACTIONS = ['create', 'update', 'delete'];

function middleware(strapi) {
  const tournamentOf = async (uid, documentId) => {
    if (!documentId) return null;
    if (uid === UID.tournament) return documentId;
    const row = await strapi.db.query(uid).findOne({ where: { documentId }, populate: { tournament: { select: ['documentId'] } } });
    return row?.tournament?.documentId ?? null;
  };

  return async (context, next) => {
    const { uid, action } = context;
    if ((uid !== UID.tournament && !CHILDREN.includes(uid)) || !ACTIONS.includes(action)) {
      return next();
    }

    if (uid === UID.tournament && action === 'create') {
      context.params.data = applyDefaults(context.params.data ?? {});
    }

    let tournament = null;
    if (action === 'delete') {
      tournament = await tournamentOf(uid, context.params.documentId);
      // The Kantine bookings of a deleted team or drink go with it.
      if (uid === UID.team || uid === UID.drink) {
        const field = uid === UID.team ? 'team' : 'drink';
        const rows = await strapi.db.query(UID.booking).findMany({
          select: ['documentId'],
          where: { [field]: { documentId: context.params.documentId } },
        });
        for (const row of rows) await strapi.documents(UID.booking).delete({ documentId: row.documentId });
      }
      if (uid === UID.tournament && tournament) {
        for (const child of CHILDREN) {
          const rows = await strapi.db.query(child).findMany({ select: ['documentId'], where: { tournament: { documentId: tournament } } });
          for (const row of rows) await strapi.documents(child).delete({ documentId: row.documentId });
        }
      }
    }

    const result = await next();

    if (action !== 'delete') {
      tournament = await tournamentOf(uid, result?.documentId ?? context.params.documentId);
    }
    if ((uid === UID.match || uid === UID.group) && action !== 'delete' && tournament && !isAdvancing(tournament)) {
      await advance(strapi, tournament);
    }
    bus.changed(tournament);
    return result;
  };
}

module.exports = { middleware };
