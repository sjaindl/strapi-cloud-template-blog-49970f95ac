'use strict';

/**
 * Former players for the website's page "Ehemalige Spieler":
 *   season scorers without a player (mostly the seasons 2014-2015 to 2020-2021) become players with status
 *   "Ehemalig" and are linked to their scorer entries; every former player gets the values the admin left
 *   empty from their season scorers: memberSinceYear (first season), leftYear (last season), goals (sum).
 *
 * Usage: node scripts/migrate-former-players.js
 * Run after the championship and championship-history migrations (season scorers). Safe to re-run:
 * players are matched by name, and values set in the admin are kept.
 */

const { createCounter, runMigration, setPublicPermissions } = require('./lib/migrate-utils');

const OWN_GOAL = 'Eigentor';

/** "Rene Di Meo" → { firstName: "Rene", lastName: "Di Meo" }. */
const splitName = (name) => {
  const [firstName, ...rest] = name.trim().split(/\s+/);
  return { firstName, lastName: rest.join(' ') };
};

runMigration(async () => {
  const counter = createCounter();
  const report = [];

  const players = await strapi.documents('api::player.player').findMany({ limit: 1000 });
  const byFullName = new Map(players.map((player) => [`${player.firstName} ${player.lastName}`, player]));
  const scorers = await strapi.documents('api::scorer.scorer').findMany({
    limit: 5000,
    populate: { season: { fields: ['key'] }, player: { fields: ['documentId'] } },
  });

  // Scorers without a player: link them to an existing player of that name or create a former player.
  for (const scorer of scorers.filter((entry) => !entry.player && entry.name && entry.name !== OWN_GOAL)) {
    let player = byFullName.get(scorer.name);
    if (!player) {
      player = await strapi.documents('api::player.player').create({ data: { ...splitName(scorer.name), squad: 'Ehemalig' } });
      byFullName.set(scorer.name, player);
      counter.add('player', 'created');
      report.push(`new former player: ${scorer.name}`);
    }
    await strapi.documents('api::scorer.scorer').update({ documentId: scorer.documentId, data: { player: player.documentId } });
    scorer.player = { documentId: player.documentId };
    counter.add('scorer', 'updated');
  }

  // Empty values of former players from their season scorer entries (seasons "2014-2015").
  const formerPlayers = [...byFullName.values()].filter((player) => player.squad === 'Ehemalig');
  for (const player of formerPlayers) {
    const entries = scorers.filter((scorer) => scorer.player?.documentId === player.documentId && scorer.season);
    if (!entries.length) continue;
    const keys = entries.map((entry) => entry.season.key).sort();
    const filled = {};
    if (!player.memberSinceYear) filled.memberSinceYear = Number(keys[0].slice(0, 4));
    if (!player.leftYear) filled.leftYear = Number(keys[keys.length - 1].slice(5, 9));
    if (!player.goals) filled.goals = entries.reduce((sum, entry) => sum + (entry.goals ?? 0), 0);
    if (Object.keys(filled).length) {
      await strapi.documents('api::player.player').update({ documentId: player.documentId, data: filled });
      counter.add('player', 'updated');
      report.push(`${player.firstName} ${player.lastName}: ${JSON.stringify(filled)}`);
    }
  }

  await setPublicPermissions('player', ['find', 'findOne']);
  counter.report();
  if (report.length) {
    console.log(`Changes (${report.length}):`);
    report.forEach((line) => console.log(`  ${line}`));
  }
})
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
