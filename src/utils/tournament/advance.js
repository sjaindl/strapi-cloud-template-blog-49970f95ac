'use strict';

/**
 * Fills in the teams of matches with placeholders once their sources are decided: a group is complete, all groups
 * of the stage are complete (best thirds), or the referenced match has a winner. The same goes for the groups of
 * a second group stage, whose places (`sources`) become their teams once the first stage is decided. Matches that
 * are live or finished are never changed; for the others the teams follow their sources, so a corrected result
 * upstream also corrects (or clears) the teams downstream.
 * A Freilos (source `{ type: 'bye' }`, set by the admin) lets the other side through without playing; the loser
 * of such a walkover is a Freilos again (`homeBye`/`awayBye` on the match). In a group, a place with a Freilos
 * drops out: its matches are not played and it is not in the table. A rank that a decided group (or stage) does not
 * have, because a place dropped out, is a Freilos as well.
 */

const { decidedTeam, isBye, rankBest, rankLosers, rankTeams, settledWithoutPlay, walkover } = require('./standings');
const { matchKeys } = require('./sources');

/**
 * tournament: { scoring, tiebreakers, eventTypes, seed }
 * groups: [{ id, name, stage, teams: [id], sources: [source] | null }]
 * matches: [{ key, stage, group, homeTeam, awayTeam, homeSource, awaySource, status, … }]
 * Returns the group tables ({ group, stage, complete, rows, places (team per place of a second group stage),
 * byes (per place: drops out), sources (while the places are open) }), the match updates [{ key, homeTeam, awayTeam }] and the group updates
 * [{ id, teams }]. The matches get their teams and `homeBye`/`awayBye` in place.
 */
function resolve(tournament, groups, matches) {
  const options = { scoring: tournament.scoring, tiebreakers: tournament.tiebreakers, eventTypes: tournament.eventTypes, seed: tournament.seed };
  const byKey = new Map(matches.map((match) => [match.key, match]));

  const tables = new Map();
  const stageGroups = (stage) => [...tables.values()].filter((table) => table.stage === stage);
  // A "best" source names its group stage; older ones refer to the stage whose groups the other sources name.
  const groupStageOf = (source, match) => {
    if (source.stage) return source.stage;
    const named = match && [match.homeSource, match.awaySource].find((entry) => entry?.type === 'group');
    return named ? tables.get(named.group)?.stage : [...tables.values()][0]?.stage;
  };

  // The losers of a round, ranked once all its matches are decided ("ranked" placement games). A match that is no
  // longer there has no loser. Kept per round: the matches of a round are resolved before the games their losers
  // play, so the ranking doesn't change while the games are resolved.
  const rankings = new Map();
  const rankedLosers = (source) => {
    const keys = matchKeys(source);
    if (!rankings.has(keys.join())) {
      rankings.set(keys.join(), rankLosers(keys.map((key) => byKey.get(key)).filter(Boolean), options));
    }
    return rankings.get(keys.join());
  };

  const teamOf = (source, match) => {
    if (!source) return null;
    switch (source.type) {
      case 'team':
        return source.team;
      case 'bye':
        return null;
      case 'group': {
        const table = tables.get(source.group);
        return table?.complete ? (table.rows[source.rank - 1]?.team ?? null) : null;
      }
      case 'best': {
        const stage = groupStageOf(source, match);
        const stageTables = stageGroups(stage);
        if (!stageTables.length || !stageTables.every((table) => table.complete)) return null;
        return rankBest(stageTables, source.rank, tournament.seed)[source.index - 1]?.team ?? null;
      }
      case 'winner':
      case 'loser': {
        const upstream = byKey.get(source.key);
        return upstream ? decidedTeam(upstream, source.type) : null;
      }
      case 'rankedLoser':
        return rankedLosers(source)?.[source.rank - 1] ?? null;
      default:
        return null;
    }
  };

  // A group, "best" or "rankedLoser" source that is decided but names a rank nobody holds (a place of the group
  // dropped out, the loser of a walkover).
  const missing = (source, match) => {
    if (source?.type === 'group') {
      const table = tables.get(source.group);
      return Boolean(table?.complete) && table.rows.length < source.rank;
    }
    if (source?.type === 'best') {
      const stageTables = stageGroups(groupStageOf(source, match));
      if (!stageTables.length || !stageTables.every((table) => table.complete)) return false;
      return rankBest(stageTables, source.rank, tournament.seed).length < source.index;
    }
    if (source?.type === 'rankedLoser') {
      const ranked = rankedLosers(source);
      return Boolean(ranked) && ranked.length < source.rank;
    }
    return false;
  };
  // A side or place without a team: a Freilos the admin set, or a rank nobody holds.
  const dropped = (source, match) => source?.type === 'bye' || missing(source, match);

  // The first group stage, then the groups whose teams come from it.
  const groupUpdates = [];
  for (const group of [...groups.filter((entry) => !entry.sources), ...groups.filter((entry) => entry.sources)]) {
    const groupMatches = matches.filter((match) => match.group === group.id);
    let teams = group.teams;
    let places = null;
    let byes = null;
    if (group.sources) {
      // A place with a Freilos stays empty: the group plays without it.
      places = group.sources.map((source) => teamOf(source, null));
      byes = group.sources.map((source) => dropped(source, null));
      const playing = places.filter((_, index) => !byes[index]);
      // Its matches are settled without play before the table is checked for completeness.
      for (const match of groupMatches) {
        match.homeBye = dropped(match.homeSource, null);
        match.awayBye = dropped(match.awaySource, null);
      }
      teams = playing.every(Boolean) ? playing : [];
      if (teams.join() !== group.teams.join()) groupUpdates.push({ id: group.id, teams });
    }
    tables.set(group.name, {
      group: group.name,
      stage: group.stage,
      complete:
        teams.length > 0 &&
        groupMatches.length > 0 &&
        groupMatches.every((match) => match.status === 'finished' || settledWithoutPlay(match)),
      rows: rankTeams(teams, groupMatches, options),
      ...(places ? { places, byes } : {}),
      ...(group.sources && !teams.length ? { sources: group.sources } : {}),
    });
  }

  const updates = [];
  // Matches are in play order, so a match's sources are resolved before the match itself.
  // A side is a Freilos when the admin set one, when it takes a rank nobody holds, or when it takes the loser of a
  // walkover or anyone from a match without play on both sides.
  const byeOf = (source, match) => {
    if (dropped(source, match)) return true;
    if (source?.type !== 'winner' && source?.type !== 'loser') return false;
    const upstream = byKey.get(source.key);
    if (!upstream) return false;
    return (isBye(upstream, 'home') && isBye(upstream, 'away')) || (source.type === 'loser' && Boolean(walkover(upstream)));
  };
  for (const match of matches) {
    if (!match.homeSource && !match.awaySource) continue;
    match.homeBye = byeOf(match.homeSource, match);
    match.awayBye = byeOf(match.awaySource, match);
    if (match.status === 'live' || match.status === 'finished') continue;
    const homeTeam = match.homeSource ? teamOf(match.homeSource, match) : match.homeTeam;
    const awayTeam = match.awaySource ? teamOf(match.awaySource, match) : match.awayTeam;
    if (homeTeam !== (match.homeTeam ?? null) || awayTeam !== (match.awayTeam ?? null)) {
      updates.push({ key: match.key, homeTeam, awayTeam });
      match.homeTeam = homeTeam;
      match.awayTeam = awayTeam;
    }
  }
  return { tables: [...tables.values()], updates, groupUpdates };
}

module.exports = { resolve };
