'use strict';

/**
 * Results, tables and statistics of the Turnierplaner. Pure functions on plain objects (ids are Strapi documentIds),
 * shared by the live snapshot and the KO advancement.
 *
 * match: { key, stage, group, homeTeam, awayTeam, status, homeScore, awayScore, homePenalties, awayPenalties, sets, events }
 * scoring: { pointsWin, pointsDraw, pointsLoss, drawsAllowed, scoreUnit, setsMode }
 * eventTypes: [{ key, label, icon, color, effect: 'goal' | 'ownGoal' | 'none', stat, penaltyPoints }]
 */

const DEFAULT_SCORING = { pointsWin: 3, pointsDraw: 1, pointsLoss: 0, drawsAllowed: true, scoreUnit: 'Tore', setsMode: false };

/** Tiebreakers in the order the admin can choose them ("points" always comes first). */
const TIEBREAKERS = ['diff', 'scored', 'headToHead', 'wins', 'legs', 'fairPlay', 'lots'];

const withDefaults = (scoring) => {
  const result = { ...DEFAULT_SCORING };
  for (const [key, value] of Object.entries(scoring ?? {})) {
    if (value !== null && value !== undefined) result[key] = value;
  }
  return result;
};

const hasScore = (match) => Number.isInteger(match.homeScore) && Number.isInteger(match.awayScore);

/** 'home' | 'away' | 'draw' for a finished match with a score, otherwise null. Penalties decide a level score. */
function outcome(match) {
  if (match.status !== 'finished' || !hasScore(match)) return null;
  if (match.homeScore !== match.awayScore) return match.homeScore > match.awayScore ? 'home' : 'away';
  if (Number.isInteger(match.homePenalties) && Number.isInteger(match.awayPenalties) && match.homePenalties !== match.awayPenalties) {
    return match.homePenalties > match.awayPenalties ? 'home' : 'away';
  }
  return 'draw';
}

/**
 * A KO side without an opponent: a Freilos the admin set (`{ type: 'bye' }`), or one that follows from another
 * Freilos (`homeBye`/`awayBye`, set by the advancement).
 */
const isBye = (match, side) => Boolean(match[`${side}Bye`] ?? match[`${side}Source`]?.type === 'bye');

/** 'home' | 'away' for a match whose other side is a Freilos: that side goes through without playing. */
function walkover(match) {
  if (match.group || match.status === 'live' || match.status === 'finished') return null;
  const homeBye = isBye(match, 'home');
  const awayBye = isBye(match, 'away');
  if (homeBye && !awayBye && match.awayTeam) return 'away';
  if (awayBye && !homeBye && match.homeTeam) return 'home';
  return null;
}

/** A match that is not played: a walkover, a Freilos on both sides, or a group match against a Freilos. */
const settledWithoutPlay = (match) => {
  const homeBye = isBye(match, 'home');
  const awayBye = isBye(match, 'away');
  if (match.group) return homeBye || awayBye;
  return Boolean(walkover(match)) || (homeBye && awayBye);
};

/** Team id of the winner (or loser) of a decided match, otherwise null. A walkover has a winner and no loser. */
function decidedTeam(match, which = 'winner') {
  const free = walkover(match);
  if (free) return which === 'winner' ? match[`${free}Team`] : null;
  const result = outcome(match);
  if (result !== 'home' && result !== 'away') return null;
  const winnerSide = result;
  const side = which === 'winner' ? winnerSide : winnerSide === 'home' ? 'away' : 'home';
  return match[`${side}Team`] ?? null;
}

/** Legs (darts) of a match from its sets: [{ home, away }]. */
const legs = (match) =>
  (Array.isArray(match.sets) ? match.sets : []).reduce(
    (sum, set) => ({ home: sum.home + (Number(set?.home) || 0), away: sum.away + (Number(set?.away) || 0) }),
    { home: 0, away: 0 }
  );

const emptyRow = (team) => ({
  team,
  played: 0,
  won: 0,
  drawn: 0,
  lost: 0,
  scored: 0,
  conceded: 0,
  diff: 0,
  points: 0,
  legsFor: 0,
  legsAgainst: 0,
  fairPlay: 0,
});

/** Table rows of the given teams from their finished matches against each other. */
function tally(teamIds, matches, scoring, eventTypes = []) {
  const sc = withDefaults(scoring);
  const rows = new Map(teamIds.map((team) => [team, emptyRow(team)]));
  const penalty = new Map(eventTypes.map((type) => [type.key, Number(type.penaltyPoints) || 0]));

  for (const match of matches) {
    const home = rows.get(match.homeTeam);
    const away = rows.get(match.awayTeam);
    const result = outcome(match);
    if (!home || !away || !result) continue;

    const matchLegs = legs(match);
    for (const [row, side, other] of [
      [home, 'home', 'away'],
      [away, 'away', 'home'],
    ]) {
      row.played++;
      row.scored += match[`${side}Score`];
      row.conceded += match[`${other}Score`];
      row.legsFor += matchLegs[side];
      row.legsAgainst += matchLegs[other];
      if (result === 'draw') {
        row.drawn++;
        row.points += sc.pointsDraw;
      } else if (result === side) {
        row.won++;
        row.points += sc.pointsWin;
      } else {
        row.lost++;
        row.points += sc.pointsLoss;
      }
    }
    for (const event of match.events ?? []) {
      const row = event.side === 'home' ? home : event.side === 'away' ? away : null;
      if (row) row.fairPlay += penalty.get(event.type) ?? 0;
    }
  }
  for (const row of rows.values()) row.diff = row.scored - row.conceded;
  return rows;
}

/** Stable pseudo-random number per team for "Los" (the same for every reload, different per tournament seed). */
function lots(team, seed = '') {
  let hash = 2166136261;
  for (const char of `${seed}:${team}`) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4294967296;
}

/** Comparable value of a row for a criterion (higher is better); arrays compare element by element. */
const VALUES = {
  points: (row) => row.points,
  diff: (row) => row.diff,
  scored: (row) => row.scored,
  wins: (row) => row.won,
  legs: (row) => row.legsFor - row.legsAgainst,
  fairPlay: (row) => -row.fairPlay,
};

const compareValues = (a, b) => {
  const left = [].concat(a);
  const right = [].concat(b);
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return right[i] - left[i];
  }
  return 0;
};

/**
 * Orders the teams of a group: points, then the tiebreakers in order. "headToHead" ranks the tied teams by a
 * table of their matches against each other (points, difference, goals). Teams level on everything keep the
 * given order (the draw order).
 */
function rankTeams(teamIds, matches, { scoring, tiebreakers = ['diff', 'scored'], eventTypes = [], seed = '' } = {}) {
  const rows = tally(teamIds, matches, scoring, eventTypes);
  const criteria = ['points', ...tiebreakers.filter((criterion) => criterion !== 'points')];

  const valueOf = (criterion, ids) => {
    if (criterion === 'lots') return (team) => lots(team, seed);
    if (criterion === 'headToHead') {
      const mini = tally(ids, matches, scoring, eventTypes);
      return (team) => {
        const row = mini.get(team);
        return [row.points, row.diff, row.scored];
      };
    }
    const value = VALUES[criterion];
    return value ? (team) => value(rows.get(team)) : () => 0;
  };

  const sort = (ids, index) => {
    if (ids.length <= 1 || index >= criteria.length) return ids;
    const value = valueOf(criteria[index], ids);
    const sorted = ids
      .map((team, position) => ({ team, position, value: value(team) }))
      .sort((a, b) => compareValues(a.value, b.value) || a.position - b.position);
    const result = [];
    for (let start = 0; start < sorted.length; ) {
      let end = start + 1;
      while (end < sorted.length && compareValues(sorted[start].value, sorted[end].value) === 0) end++;
      result.push(...sort(sorted.slice(start, end).map((entry) => entry.team), index + 1));
      start = end;
    }
    return result;
  };

  return sort(teamIds, 0).map((team, index) => ({ rank: index + 1, ...rows.get(team) }));
}

/** Ranking of the teams placed `rank` in their group ("best thirds"): points, difference, goals, wins, lots. */
function rankBest(groupTables, rank, seed = '') {
  const candidates = groupTables
    .map(({ group, rows }) => (rows[rank - 1] ? { group, ...rows[rank - 1] } : null))
    .filter(Boolean);
  return candidates
    .map((row) => ({ row, value: [row.points, row.diff, row.scored, row.won, lots(row.team, seed)] }))
    .sort((a, b) => compareValues(a.value, b.value))
    .map(({ row }, index) => ({ ...row, rank: index + 1 }));
}

/**
 * The losers of the given KO matches, best first, by the tiebreakers of the tournament that say something about a
 * single match (difference, own score, legs, fair play; a level score decided e.g. by a penalty shoot-out has a
 * difference of 0), then lots. The loser of a walkover (a Freilos) is left out. Returns null while one of the
 * matches is undecided.
 */
function rankLosers(matches, { scoring, tiebreakers = ['diff', 'scored'], eventTypes = [], seed = '' } = {}) {
  const decided = (match) => decidedTeam(match, 'winner') || (isBye(match, 'home') && isBye(match, 'away'));
  if (!matches.length || !matches.every((match) => match && decided(match))) return null;
  const criteria = tiebreakers.filter((criterion) => ['diff', 'scored', 'legs', 'fairPlay'].includes(criterion));
  return matches
    .map((match) => {
      const team = decidedTeam(match, 'loser');
      if (!team) return null;
      const row = tally([match.homeTeam, match.awayTeam], [match], scoring, eventTypes).get(team);
      return { team, value: [...criteria.map((criterion) => VALUES[criterion](row)), lots(team, seed)] };
    })
    .filter(Boolean)
    .sort((a, b) => compareValues(a.value, b.value))
    .map(({ team }) => team);
}

/**
 * Statistics over all finished matches: totals, leaders per statistic category of the event types (e.g.
 * "Torschützen", "Karten") and team records.
 */
function computeStats(matches, eventTypes = [], scoring) {
  const sc = withDefaults(scoring);
  const finished = matches.filter((match) => outcome(match));
  const scoreTotal = finished.reduce((sum, match) => sum + match.homeScore + match.awayScore, 0);

  const categories = new Map();
  const typesByKey = new Map(eventTypes.map((type) => [type.key, type]));
  for (const type of eventTypes) {
    if (type.stat && !categories.has(type.stat)) {
      categories.set(type.stat, { category: type.stat, icon: type.icon ?? null, types: [], rows: new Map() });
    }
    if (type.stat) categories.get(type.stat).types.push(type.key);
  }
  for (const match of matches) {
    for (const event of match.events ?? []) {
      const type = typesByKey.get(event.type);
      const team = event.side === 'home' ? match.homeTeam : event.side === 'away' ? match.awayTeam : null;
      if (!type?.stat || !team) continue;
      const player = (event.player || '').trim() || null;
      const key = `${team}|${player ?? ''}`;
      const rows = categories.get(type.stat).rows;
      const row = rows.get(key) ?? { player, team, value: 0, byType: {} };
      row.value++;
      row.byType[type.key] = (row.byType[type.key] ?? 0) + 1;
      rows.set(key, row);
    }
  }
  const leaders = [...categories.values()].map(({ category, icon, types, rows }) => ({
    category,
    icon,
    types,
    rows: [...rows.values()].sort((a, b) => b.value - a.value || (a.player ?? '').localeCompare(b.player ?? '', 'de')),
  }));

  const teamIds = [...new Set(finished.flatMap((match) => [match.homeTeam, match.awayTeam]).filter(Boolean))];
  const totals = [...tally(teamIds, finished, sc, eventTypes).values()];
  const best = (rows, value) => rows.reduce((top, row) => (top === null || value(row) > value(top) ? row : top), null);
  const records = [];
  const mostScored = best(totals, (row) => row.scored);
  if (mostScored) records.push({ key: 'mostScored', team: mostScored.team, value: mostScored.scored });
  const fewestConceded = best(totals, (row) => -row.conceded / row.played);
  if (fewestConceded) records.push({ key: 'fewestConceded', team: fewestConceded.team, value: fewestConceded.conceded });
  const biggestWin = finished.reduce(
    (top, match) => (Math.abs(match.homeScore - match.awayScore) > Math.abs((top?.homeScore ?? 0) - (top?.awayScore ?? 0)) ? match : top),
    null
  );
  if (biggestWin) {
    records.push({ key: 'biggestWin', match: biggestWin.key, home: biggestWin.homeTeam, away: biggestWin.awayTeam, value: `${biggestWin.homeScore}:${biggestWin.awayScore}` });
  }
  if (eventTypes.some((type) => Number(type.penaltyPoints) > 0)) {
    const fairPlay = best(totals, (row) => -row.fairPlay);
    if (fairPlay) records.push({ key: 'fairPlay', team: fairPlay.team, value: fairPlay.fairPlay });
  }

  return {
    played: finished.length,
    total: matches.length,
    scoreUnit: sc.scoreUnit,
    scoreTotal,
    perMatch: finished.length ? Math.round((scoreTotal / finished.length) * 10) / 10 : 0,
    leaders,
    records,
  };
}

module.exports = {
  DEFAULT_SCORING,
  TIEBREAKERS,
  withDefaults,
  outcome,
  decidedTeam,
  isBye,
  walkover,
  settledWithoutPlay,
  tally,
  rankTeams,
  rankBest,
  rankLosers,
  computeStats,
  lots,
};
