'use strict';

/**
 * Sets up the permissions of the Turnierplaner (there is no legacy data to migrate):
 * - public: list and read tournaments (the live snapshot and the stream need no permission),
 * - role "Turnier-Admin" (created if missing): everything on tournaments, teams, stages, groups and matches,
 *   the draw, schedule and live entry actions, reading the events (Veranstaltungen) to link one, and /users/me.
 *
 * Admin accounts are created in the Strapi admin (Content Manager → User, role Turnier-Admin, confirmed).
 *
 * Usage: node scripts/migrate-tournament.js — safe to re-run.
 */

const { runMigration, setPublicPermissions } = require('./lib/migrate-utils');

const ROLE = { name: 'Turnier-Admin', type: 'turnier-admin', description: 'Verwaltet die Turniere im Turnierplaner (spielplan-admin.hvtdpstainz.at).' };
const CRUD = ['find', 'findOne', 'create', 'update', 'delete'];

const ACTIONS = [
  ...CRUD.map((action) => `api::tournament.tournament.${action}`),
  ...['admin', 'overview', 'presets', 'drawStart', 'drawNext', 'drawUndo', 'drawSwap', 'drawConfirm', 'drawReset', 'reschedule', 'importRegistrations'].map(
    (action) => `api::tournament.tournament.${action}`
  ),
  ...['tournament-team', 'tournament-stage', 'tournament-group', 'tournament-match'].flatMap((name) => CRUD.map((action) => `api::${name}.${name}.${action}`)),
  ...['addEvent', 'removeEvent', 'clock'].map((action) => `api::tournament-match.tournament-match.${action}`),
  'api::club-event.club-event.find',
  'api::club-event.club-event.findOne',
  'plugin::users-permissions.user.me',
];

runMigration(async (strapi) => {
  await setPublicPermissions('tournament', ['find', 'findOne']);

  let role = await strapi.db.query('plugin::users-permissions.role').findOne({ where: { type: ROLE.type } });
  if (!role) {
    role = await strapi.db.query('plugin::users-permissions.role').create({ data: ROLE });
    console.log(`Role "${ROLE.name}" created`);
  }

  let added = 0;
  for (const action of ACTIONS) {
    const existing = await strapi.db.query('plugin::users-permissions.permission').findOne({ where: { action, role: role.id } });
    if (!existing) {
      await strapi.db.query('plugin::users-permissions.permission').create({ data: { action, role: role.id } });
      added++;
    }
  }
  console.log(`Role "${ROLE.name}": ${added} permissions added, ${ACTIONS.length - added} already present`);
})
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
