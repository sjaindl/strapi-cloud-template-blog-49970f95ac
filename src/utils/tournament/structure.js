'use strict';

/**
 * Structure of a tournament: the draw, round-robin pairings, KO brackets and the placeholders ("sources") of
 * matches whose teams are not known yet. Pure functions; `rng` returns a number in [0, 1) (crypto by default).
 *
 * source: { type: 'team', team } | { type: 'group', group, rank } | { type: 'best', rank, index }
 *       | { type: 'winner', key } | { type: 'loser', key }
 */

const { randomInt } = require('crypto');

const cryptoRng = () => randomInt(0, 2 ** 32) / 2 ** 32;

const pick = (items, rng) => items[Math.floor(rng() * items.length)];

function shuffle(items, rng = cryptoRng) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** "Gruppe A", "Gruppe B", … */
const groupName = (index) => `Gruppe ${String.fromCharCode(65 + index)}`;

/**
 * The draw as a sequence of { team, group } (group index, or null for a KO-only tournament, where the order is
 * the seeding). With pots, pot 1 is drawn first and each team goes to one of the groups with the fewest teams,
 * so the teams of a pot end up in different groups. Teams without a pot are drawn last.
 */
function draw(teams, groupCount, { usePots = true, rng = cryptoRng } = {}) {
  const potOf = (team) => (usePots && Number.isInteger(team.pot) ? team.pot : Infinity);
  const pots = [...new Set(teams.map(potOf))].sort((a, b) => a - b).map((pot) => teams.filter((team) => potOf(team) === pot));
  const order = pots.flatMap((pot) => shuffle(pot, rng));

  if (!groupCount) return order.map((team) => ({ team: team.id, group: null }));

  const sizes = Array(groupCount).fill(0);
  return order.map((team) => {
    const smallest = Math.min(...sizes);
    const group = pick(
      sizes.map((size, index) => (size === smallest ? index : -1)).filter((index) => index >= 0),
      rng
    );
    sizes[group]++;
    return { team: team.id, group };
  });
}

/**
 * Round-robin pairings (circle method): rounds of [home, away]; with an odd number of teams one team rests
 * per round. `double` adds the return matches with home and away swapped.
 */
function roundRobin(teamIds, { double = false } = {}) {
  const ids = teamIds.length % 2 ? [...teamIds, null] : [...teamIds];
  const n = ids.length;
  const rounds = [];
  for (let round = 0; round < n - 1; round++) {
    const pairs = [];
    for (let i = 0; i < n / 2; i++) {
      const pair = [ids[i], ids[n - 1 - i]];
      if (pair[0] === null || pair[1] === null) continue;
      // Alternate home and away so no team is always listed first.
      pairs.push((round + i) % 2 ? pair.reverse() : pair);
    }
    rounds.push(pairs);
    ids.splice(1, 0, ids.pop());
  }
  return double ? [...rounds, ...rounds.map((pairs) => pairs.map(([home, away]) => [away, home]))] : rounds;
}

/** Name of a KO round by the number of its matches. */
function roundName(matchCount) {
  const names = { 1: 'Finale', 2: 'Halbfinale', 4: 'Viertelfinale', 8: 'Achtelfinale', 16: 'Sechzehntelfinale' };
  return names[matchCount] ?? `Runde der letzten ${matchCount * 2}`;
}

/** Seed order of a bracket of `size` (a power of two) so that seeds 1 and 2 can only meet in the final. */
function bracketOrder(size) {
  let order = [1];
  while (order.length < size) {
    const next = order.length * 2 + 1;
    order = order.flatMap((seed) => [seed, next - seed]);
  }
  return order;
}

const sameGroup = (a, b) => a?.type === 'group' && b?.type === 'group' && a.group === b.group;

/**
 * KO bracket for the given entrants (in seeding order). Seeds beyond the number of entrants are byes: their
 * opponent goes straight to the next round. First-round pairings of two teams from the same group are swapped
 * where possible. Returns matches { key, round, slot, roundName, label, homeSource, awaySource } in play order.
 */
function knockout(entrants, { thirdPlace = false, prefix = 'KO' } = {}) {
  if (entrants.length < 2) return [];
  let size = 1;
  while (size < entrants.length) size *= 2;

  const seeds = bracketOrder(size).map((seed) => (seed <= entrants.length ? entrants[seed - 1] : null));
  const pairs = [];
  for (let i = 0; i < seeds.length; i += 2) pairs.push([seeds[i], seeds[i + 1]]);
  for (const pair of pairs) {
    if (!sameGroup(pair[0], pair[1])) continue;
    const other = pairs.find((candidate) => candidate !== pair && candidate[1] && !sameGroup(pair[0], candidate[1]) && !sameGroup(candidate[0], pair[1]));
    if (other) [pair[1], other[1]] = [other[1], pair[1]];
  }

  const matches = [];
  let current = pairs.flat();
  let round = 1;
  let lastRound = [];
  while (current.length > 1) {
    const count = current.length / 2;
    const next = [];
    lastRound = [];
    for (let i = 0; i < count; i++) {
      const [home, away] = [current[2 * i], current[2 * i + 1]];
      if (!home || !away) {
        next.push(home ?? away);
        continue;
      }
      const key = `${prefix}-${round}-${i + 1}`;
      const match = { key, round, slot: i + 1, roundName: roundName(count), homeSource: home, awaySource: away };
      matches.push(match);
      lastRound.push(match);
      next.push({ type: 'winner', key });
    }
    current = next;
    round++;
  }

  const final = matches[matches.length - 1];
  const semis = matches.filter((match) => match.round === final.round - 1);
  if (thirdPlace && semis.length === 2) {
    matches.splice(matches.length - 1, 0, {
      key: `${prefix}-P3`,
      round: final.round,
      slot: 0,
      roundName: 'Spiel um Platz 3',
      homeSource: { type: 'loser', key: semis[0].key },
      awaySource: { type: 'loser', key: semis[1].key },
    });
  }
  const perRound = new Map();
  for (const match of matches) perRound.set(match.roundName, (perRound.get(match.roundName) ?? 0) + 1);
  for (const match of matches) {
    const numbered = matches.filter((other) => other.roundName === match.roundName);
    match.label = perRound.get(match.roundName) > 1 ? `${match.roundName} ${numbered.indexOf(match) + 1}` : match.roundName;
  }
  return matches;
}

/**
 * Entrants of a KO stage after a group stage, in seeding order: all group winners, all runners-up, …, then the
 * best teams of the next rank ("2 beste Dritte").
 */
function groupStageEntrants(groupNames, advancePerGroup, advanceBest = 0) {
  const entrants = [];
  for (let rank = 1; rank <= advancePerGroup; rank++) {
    for (const group of groupNames) entrants.push({ type: 'group', group, rank });
  }
  for (let index = 1; index <= advanceBest; index++) entrants.push({ type: 'best', rank: advancePerGroup + 1, index });
  return entrants;
}

const PLACES = { 1: 'Erster', 2: 'Zweiter', 3: 'Dritter', 4: 'Vierter', 5: 'Fünfter' };

/** Readable placeholder: "1. Gruppe A", "Bester Dritter", "2. bester Dritter", "Sieger Viertelfinale 1". */
function sourceLabel(source, matchesByKey = new Map(), teamName = (id) => id) {
  if (!source) return 'Freilos';
  switch (source.type) {
    case 'team':
      return teamName(source.team);
    case 'group':
      return `${source.rank}. ${source.group}`;
    case 'best': {
      const place = PLACES[source.rank] ?? `${source.rank}.-Platzierter`;
      return source.index === 1 ? `Bester ${place}` : `${source.index}. bester ${place}`;
    }
    case 'winner':
    case 'loser':
      return `${source.type === 'winner' ? 'Sieger' : 'Verlierer'} ${matchesByKey.get(source.key)?.label ?? source.key}`;
    default:
      return '';
  }
}

module.exports = { draw, shuffle, groupName, roundRobin, roundName, bracketOrder, knockout, groupStageEntrants, sourceLabel };
