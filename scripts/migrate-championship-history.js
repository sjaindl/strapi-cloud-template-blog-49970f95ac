'use strict';

/**
 * Adds the seasons 2014-2015 to 2020-2021 from the club's spreadsheet (Meisterschaften.xls, extracted
 * to scripts/data/championship-history.json): seasons with league and notes, standings (only 2014-2015,
 * 2019-2020 and 2020-2021 have a table), season scorers (players linked by "First Last") and matches
 * (league matches and test matches; the spreadsheet has no dates or rounds).
 *
 * Usage: node scripts/migrate-championship-history.js [--source <json>]
 * Run the club, championship and video migrations and the team logo import first (players, existing
 * matches, team aliases). Safe to re-run: seasons are matched by key, standings and scorers by season
 * and name, matches by season and teams; a match that already exists (e.g. from the video migration)
 * gets the score and keeps its date, round, team names and videos.
 */

const path = require('path');
const { createCounter, parseArgs, readSource, runMigration, setPublicPermissions, upsert } = require('./lib/migrate-utils');

const DEFAULT_SOURCE = path.join(__dirname, 'data', 'championship-history.json');

/** Same normalization as MatchUtil.teamKey on the website: case, umlauts and punctuation are ignored. */
const teamKey = (team) =>
  (team || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^\p{L}\p{N}]/gu, '');

runMigration(async () => {
  const args = parseArgs([], ['source']);
  const seasons = await readSource(args.source ?? DEFAULT_SOURCE);
  const counter = createCounter();
  const report = [];

  // Spelling variants of a team ("HC Aqua Line", "Aqua Line Groß St. Florian") share the logo team's name.
  const teams = await strapi.documents('api::team.team').findMany({ limit: 1000 });
  const canonical = new Map();
  for (const team of teams) {
    for (const name of [team.name, ...(team.aliases || '').split('\n')]) {
      if (teamKey(name)) canonical.set(teamKey(name), team.name);
    }
  }
  const sameTeam = (a, b) => (canonical.get(teamKey(a)) ?? teamKey(a)) === (canonical.get(teamKey(b)) ?? teamKey(b));

  const players = await strapi.documents('api::player.player').findMany({ limit: 1000 });
  const byFullName = new Map(players.map((player) => [`${player.firstName} ${player.lastName}`, player.documentId]));

  for (const season of seasons) {
    counter.add(
      'season',
      await upsert('api::season.season', { key: season.key }, { key: season.key, league: season.league, preface: season.preface })
    );
    const seasonId = (await strapi.documents('api::season.season').findFirst({ filters: { key: season.key } })).documentId;

    for (const row of season.standings) {
      counter.add(
        'standing',
        await upsert('api::standing.standing', { season: { key: season.key }, team: row.team }, { ...row, season: seasonId })
      );
    }

    for (const row of season.scorers) {
      const player = byFullName.get(row.name) ?? null;
      if (!player && row.name !== 'Eigentor') report.push(`season scorer without player: ${season.key} ${row.name}`);
      counter.add(
        'scorer',
        await upsert('api::scorer.scorer', { season: { key: season.key }, name: row.name }, { ...row, season: seasonId, player })
      );
    }

    // Each existing match is matched at most once, so repeated pairings (home and away games) stay apart.
    const existing = await strapi.documents('api::match.match').findMany({
      filters: { season: { key: season.key } },
      sort: 'id:asc',
      limit: 1000,
    });
    const used = new Set();
    for (const row of season.matches) {
      const match = existing.find(
        (candidate) =>
          !used.has(candidate.documentId) && sameTeam(candidate.homeTeam, row.homeTeam) && sameTeam(candidate.awayTeam, row.awayTeam)
      );
      if (match) {
        used.add(match.documentId);
        const { homeTeam, awayTeam, ...result } = row;
        await strapi.documents('api::match.match').update({ documentId: match.documentId, data: result });
        counter.add('match', 'updated');
      } else {
        await strapi.documents('api::match.match').create({ data: { ...row, season: seasonId } });
        counter.add('match', 'created');
      }
    }
  }

  for (const type of ['season', 'standing', 'scorer', 'match']) {
    await setPublicPermissions(type, ['find', 'findOne']);
  }
  counter.report();
  if (report.length) {
    console.log(`Check in the admin (${report.length}):`);
    report.forEach((line) => console.log(`  ${line}`));
  }
})
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
