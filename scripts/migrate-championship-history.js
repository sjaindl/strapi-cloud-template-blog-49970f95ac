'use strict';

/**
 * Adds the seasons 2014-2015 to 2020-2021 from the club's spreadsheet (Meisterschaften.xls, extracted
 * to scripts/data/championship-history.json): seasons with league and notes, standings (only 2014-2015,
 * 2019-2020 and 2020-2021 have a table), season scorers (players linked by name) and matches
 * (league matches and test matches; the spreadsheet has no dates or rounds).
 *
 * Usage: node scripts/migrate-championship-history.js [--source <json>]
 * Run the club, championship and video migrations and the team logo import first (players, existing
 * matches, team aliases). Safe to re-run: seasons are matched by key, standings and scorers by season
 * and name, matches by season, competition and teams. League, notes, scorer links and match notes set in
 * the admin are kept. A match that already exists (e.g. from the video migration) gets the score and keeps
 * its competition, date, round, team names and videos; repeated pairings go to the match with the same
 * score, otherwise in the order of play. Rows that cannot be assigned safely are reported, not created.
 */

const path = require('path');
const {
  createCounter,
  createTeamMatcher,
  parseArgs,
  personKey,
  readSource,
  runMigration,
  setPublicPermissions,
  upsert,
} = require('./lib/migrate-utils');

const DEFAULT_SOURCE = path.join(__dirname, 'data', 'championship-history.json');

/** Order of play of existing matches: round, then date, then creation. */
const byOrderOfPlay = (a, b) =>
  (a.round ?? Infinity) - (b.round ?? Infinity) || (a.date ?? '9999').localeCompare(b.date ?? '9999') || a.id - b.id;

const hasScore = (match) => match.homeScore != null && match.awayScore != null;

runMigration(async () => {
  const args = parseArgs([], ['source']);
  const seasons = await readSource(args.source ?? DEFAULT_SOURCE);
  const counter = createCounter();
  const report = [];

  // Spelling variants of a team ("HC Aqua Line", "Aqua Line Groß St. Florian") are matched via the team aliases.
  const sameTeam = await createTeamMatcher();

  const players = await strapi.documents('api::player.player').findMany({ limit: 1000 });
  const byName = new Map(players.map((player) => [personKey(`${player.firstName} ${player.lastName}`), player.documentId]));

  for (const season of seasons) {
    const existingSeason = await strapi.documents('api::season.season').findFirst({ filters: { key: season.key } });
    counter.add(
      'season',
      await upsert(
        'api::season.season',
        { key: season.key },
        { key: season.key, league: existingSeason?.league || season.league, preface: existingSeason?.preface || season.preface }
      )
    );
    const seasonId = (await strapi.documents('api::season.season').findFirst({ filters: { key: season.key } })).documentId;

    for (const row of season.standings) {
      counter.add(
        'standing',
        await upsert('api::standing.standing', { season: { key: season.key }, team: row.team }, { ...row, season: seasonId })
      );
    }

    for (const row of season.scorers) {
      const existingScorer = await strapi.documents('api::scorer.scorer').findFirst({
        filters: { season: { key: season.key }, name: row.name },
        populate: { player: { fields: ['documentId'] } },
      });
      const player = existingScorer?.player?.documentId ?? byName.get(personKey(row.name)) ?? null;
      if (!player && row.name !== 'Eigentor') report.push(`season scorer without player: ${season.key} ${row.name}`);
      counter.add(
        'scorer',
        await upsert('api::scorer.scorer', { season: { key: season.key }, name: row.name }, { ...row, season: seasonId, player })
      );
    }

    // Each existing match is assigned at most once, so repeated pairings (home and away games) stay apart.
    const existing = await strapi.documents('api::match.match').findMany({
      filters: { season: { key: season.key }, competition: { $ne: 'Event' } },
      limit: 1000,
    });
    const used = new Set();
    const assigned = new Map();
    const assign = (row, match) => {
      used.add(match.documentId);
      assigned.set(row, match);
    };
    const samePairing = (a, b) => a.competition === b.competition && sameTeam(a.homeTeam, b.homeTeam) && sameTeam(a.awayTeam, b.awayTeam);
    const label = (row) => `${season.key} ${row.competition} ${row.homeTeam} - ${row.awayTeam} ${row.homeScore}:${row.awayScore}`;

    // 1. The match with the same score (from the video migration or an earlier run).
    for (const row of season.matches) {
      const match = existing.find(
        (candidate) =>
          !used.has(candidate.documentId) &&
          samePairing(candidate, row) &&
          candidate.homeScore === row.homeScore &&
          candidate.awayScore === row.awayScore
      );
      if (match) assign(row, match);
    }

    // 2. The remaining rows of a pairing (in spreadsheet order, which is the order of play) take the remaining
    //    matches without a score in their order of play, if the numbers agree. Otherwise nothing tells which
    //    row belongs to which match.
    const skipped = new Set();
    for (const row of season.matches) {
      if (assigned.has(row) || skipped.has(row)) continue;
      const rows = season.matches.filter((other) => !assigned.has(other) && samePairing(other, row));
      const candidates = existing.filter((candidate) => !used.has(candidate.documentId) && samePairing(candidate, row));
      if (!candidates.length) continue;
      const open = candidates.filter((candidate) => !hasScore(candidate)).sort(byOrderOfPlay);
      if (open.length === rows.length) {
        rows.forEach((other, index) => assign(other, open[index]));
      } else {
        rows.forEach((other) => skipped.add(other));
        const scores = candidates.map((candidate) => (hasScore(candidate) ? `${candidate.homeScore}:${candidate.awayScore}` : '-:-'));
        rows.forEach((other) =>
          report.push(`match not assigned (${rows.length} rows, existing matches ${scores.join(', ')}): ${label(other)}`)
        );
      }
    }

    for (const row of season.matches) {
      if (skipped.has(row)) continue;
      const match = assigned.get(row);
      if (match) {
        const data = { homeScore: row.homeScore, awayScore: row.awayScore, additionalInfo: match.additionalInfo || row.additionalInfo };
        await strapi.documents('api::match.match').update({ documentId: match.documentId, data });
        counter.add('match', 'updated');
      } else {
        await strapi.documents('api::match.match').create({ data: { ...row, season: seasonId } });
        counter.add('match', 'created');
      }
    }

    // The spreadsheet has no cup matches; any other match left over has no or a different score there.
    for (const match of existing.filter((candidate) => !used.has(candidate.documentId) && candidate.competition !== 'Cup')) {
      const score = hasScore(match) ? `${match.homeScore}:${match.awayScore}` : 'no score';
      report.push(`existing match not in the spreadsheet: ${season.key} ${match.competition} ${match.homeTeam} - ${match.awayTeam} (${score})`);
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
