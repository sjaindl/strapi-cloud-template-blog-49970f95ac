'use strict';

/**
 * Sets up the permissions of the Turnierplaner (there is no legacy data to migrate):
 * - public: list and read tournaments (the live snapshot and the stream need no permission),
 * - role "Turnier-Admin" (created if missing): everything on tournaments, teams, stages, groups and matches,
 *   the draw, schedule and live entry actions, reading the events (Veranstaltungen) to link one, the
 *   Kantinenwertung, and /users/me,
 * - role "Kantine" (created if missing): only the Kantinenwertung (drinks, bookings, storno) and /users/me.
 *
 * Accounts are created in the Strapi admin (Content Manager → User, role Turnier-Admin or Kantine, confirmed).
 *
 * Usage: node scripts/migrate-tournament.js — safe to re-run.
 */

const { runMigration, setPublicPermissions } = require('./lib/migrate-utils');

const CRUD = ['find', 'findOne', 'create', 'update', 'delete'];

/**
 * The Kantinenwertung: the list of tournaments with it, the Kantine page, bookings, storno and the drinks. Reading
 * tournaments (public anyway) is needed to link a new drink to its tournament, else Strapi refuses the relation
 * ("Invalid key tournament").
 */
const CANTEEN = [
  ...['find', 'findOne', 'canteenOverview', 'canteen', 'canteenBook', 'canteenStorno'].map((action) => `api::tournament.tournament.${action}`),
  ...CRUD.map((action) => `api::tournament-drink.tournament-drink.${action}`),
  'plugin::users-permissions.user.me',
];

const ADMIN = [
  ...CRUD.map((action) => `api::tournament.tournament.${action}`),
  ...['admin', 'overview', 'presets', 'drawStart', 'drawNext', 'drawUndo', 'drawSwap', 'drawConfirm', 'drawReset', 'knockoutSwap', 'knockoutSlot', 'knockoutReset', 'groupSwap', 'groupPlace', 'groupReset', 'reschedule', 'matchSwap', 'importRegistrations'].map(
    (action) => `api::tournament.tournament.${action}`
  ),
  ...['tournament-team', 'tournament-stage', 'tournament-group', 'tournament-match'].flatMap((name) => CRUD.map((action) => `api::${name}.${name}.${action}`)),
  ...['addEvent', 'removeEvent', 'clock'].map((action) => `api::tournament-match.tournament-match.${action}`),
  'api::club-event.club-event.find',
  'api::club-event.club-event.findOne',
  ...CANTEEN,
];

const ROLES = [
  {
    role: { name: 'Turnier-Admin', type: 'turnier-admin', description: 'Verwaltet die Turniere im Turnierplaner (spielplan-admin.hvtdpstainz.at).' },
    actions: ADMIN,
  },
  {
    role: { name: 'Kantine', type: 'kantine', description: 'Bucht die Getränke der Kantinenwertung im Turnierplaner (spielplan-admin.hvtdpstainz.at).' },
    actions: CANTEEN,
  },
];

async function setupRole(strapi, { role: definition, actions }) {
  let role = await strapi.db.query('plugin::users-permissions.role').findOne({ where: { type: definition.type } });
  if (!role) {
    role = await strapi.db.query('plugin::users-permissions.role').create({ data: definition });
    console.log(`Role "${definition.name}" created`);
  }
  let added = 0;
  for (const action of actions) {
    const existing = await strapi.db.query('plugin::users-permissions.permission').findOne({ where: { action, role: role.id } });
    if (!existing) {
      await strapi.db.query('plugin::users-permissions.permission').create({ data: { action, role: role.id } });
      added++;
    }
  }
  console.log(`Role "${definition.name}": ${added} permissions added, ${actions.length - added} already present`);
}

runMigration(async (strapi) => {
  await setPublicPermissions('tournament', ['find', 'findOne']);
  for (const role of ROLES) await setupRole(strapi, role);
})
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
