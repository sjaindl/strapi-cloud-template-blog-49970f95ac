'use strict';

/**
 * Structure of a tournament: the draw, round-robin pairings, KO brackets and the placeholders ("sources") of
 * matches whose teams are not known yet. Pure functions; `rng` returns a number in [0, 1) (crypto by default).
 *
 * source: { type: 'team', team } | { type: 'group', group, rank } | { type: 'best', rank, index }
 *       | { type: 'winner', key } | { type: 'loser', key }
 * (`best` may name its group stage: { type: 'best', stage, rank, index }.)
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
 * Swaps two teams in a draw: each takes the other's lot, i.e. its group and its place in the draw order. The
 * order counts within a group too (it sets the round-robin pairings), and in a KO draw it is the seeding.
 * Returns false when a team is not in the draw.
 */
function swapLots(sequence, a, b) {
  const first = sequence.find((entry) => entry.team === a);
  const second = sequence.find((entry) => entry.team === b);
  if (!first || !second) return false;
  [first.team, second.team] = [second.team, first.team];
  return true;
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

/** A block of the places [base, last] is needed when a selected game ("um Platz p" decides p and p + 1) lies in it. */
const wanted = (places, base, last) => [...places].some((place) => place >= base && place < last);

/**
 * Games of an already ranked block ("ranked" mode): 1. against 2. for place `base`, 3. against 4. for `base + 2`
 * …, only the selected places.
 */
function rankedPairs(entrants, { base, depth, prefix, places }, out) {
  for (let i = 0; i + 1 < entrants.length; i += 2) {
    const place = base + i;
    if (!places.has(place)) continue;
    const key = `${prefix}-P${place}`;
    out.push({ key, round: depth, slot: 1, roundName: `Spiel um Platz ${place}`, place, homeSource: entrants[i], awaySource: entrants[i + 1] });
  }
}

/**
 * One bracket for the places [base, base + entrants - 1], appended to `out` as { …match, depth }. The winners
 * of a round play on for the upper places; its losers form a block of their own for the places below. A block is
 * only built when one of the selected `places` lies in it, and a game "um Platz p" only when p is selected.
 * base 1 is the main bracket (Viertelfinale … Finale); other blocks are "Platzierung 5–8" and, for two teams,
 * "Spiel um Platz 5". In "ranked" mode the losers of a round don't play a bracket of their own: they are ranked
 * (`rankedLoser`, see `rankLosers` in standings.js) and play 1. against 2., 3. against 4. …
 */
function bracket(entrants, { base, depth, prefix, places, mode }, out) {
  const last = base + entrants.length - 1;
  if (entrants.length < 2 || (base > 1 && !wanted(places, base, last))) return;
  if (base > 1 && mode === 'ranked' && entrants.length > 2) {
    rankedPairs(entrants, { base, depth, prefix, places }, out);
    return;
  }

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

  const main = base === 1;
  let current = pairs.flat();
  for (let round = 1; current.length > 1; round++) {
    const count = current.length / 2;
    const next = [];
    const losers = [];
    for (let i = 0; i < count; i++) {
      const [home, away] = [current[2 * i], current[2 * i + 1]];
      if (!home || !away) {
        next.push(home ?? away);
        continue;
      }
      let key;
      let name;
      if (main) {
        key = `${prefix}-${round}-${i + 1}`;
        name = roundName(count);
      } else if (count === 1) {
        key = `${prefix}-P${base}`;
        name = `Spiel um Platz ${base}`;
      } else {
        key = `${prefix}-P${base}-${round}-${i + 1}`;
        name = `Platzierung ${base}–${last}`;
      }
      next.push({ type: 'winner', key });
      losers.push({ type: 'loser', key });
      if (!main && count === 1 && !places.has(base)) continue;
      out.push({ key, round: depth + round - 1, slot: i + 1, roundName: name, place: main ? null : base, homeSource: home, awaySource: away });
    }
    const ranked =
      mode === 'ranked' && losers.length > 2
        ? losers.map((_, index) => ({ type: 'rankedLoser', keys: losers.map((loser) => loser.key), rank: index + 1 }))
        : losers;
    bracket(ranked, { base: base + count, depth: depth + round, prefix, places, mode }, out);
    current = next;
  }
}

/**
 * KO bracket for the given entrants (in seeding order). Seeds beyond the number of entrants are byes: their
 * opponent goes straight to the next round. First-round pairings of two teams from the same group are swapped
 * where possible. `places` are the placement games played (3 = Spiel um Platz 3, 5 and 7 = the quarter-final
 * losers …), the final always; `mode` is how the losers of a round with more than two games reach them: "bracket"
 * (a placement round of their own, "Platzierung 5–8") or "ranked" (ranked, then 1. against 2. …). `blocks` adds
 * brackets of their own for lower places (e.g. the group thirds for Platz 5); in "ranked" mode a block plays by its
 * `ranked` entrants where it has them (see `groupRankBlocks`). Returns matches { key, round, slot,
 * roundName, label, place, homeSource, awaySource } in play order: by round, the lower places first, the final
 * last. `place` is the best place of a placement game's block, null in the main bracket.
 */
function knockout(entrants, { places = [], mode = 'bracket', prefix = 'KO', blocks = [] } = {}) {
  if (entrants.length < 2) return [];
  const selected = new Set(places.map(Number));
  const matches = [];
  bracket(entrants, { base: 1, depth: 1, prefix, places: selected, mode }, matches);
  for (const block of blocks) {
    const blockEntrants = mode === 'ranked' && block.ranked ? block.ranked : block.entrants;
    bracket(blockEntrants, { base: block.base, depth: 1, prefix, places: selected, mode }, matches);
  }

  matches.sort((a, b) => a.round - b.round || (b.place ?? 1) - (a.place ?? 1) || a.slot - b.slot);
  const perRound = new Map();
  for (const match of matches) perRound.set(match.roundName, (perRound.get(match.roundName) ?? 0) + 1);
  for (const match of matches) {
    const numbered = matches.filter((other) => other.roundName === match.roundName);
    match.label = perRound.get(match.roundName) > 1 ? `${match.roundName} ${numbered.indexOf(match) + 1}` : match.roundName;
  }
  return matches;
}

/**
 * Blocks of the teams that are out after the group stage, one per rank ("3. der Gruppen" plays for the places
 * after the KO teams, then the fourths …). Only when whole ranks are out: with "best thirds" a rank is split.
 * Returns [{ entrants, base, ranked }]: `entrants` by group, and for a rank of more than two groups `ranked`, the
 * same teams ordered across the groups ("Bester Dritter", "2. bester Dritter" …) for the "ranked" mode of `knockout`.
 */
function groupRankBlocks(groups, advancePerGroup, advanceBest, koEntrants) {
  if (advanceBest) return [];
  const blocks = [];
  let base = koEntrants + 1;
  // Groups of a second group stage have their places (`sources`) before their teams are known.
  const size = (group) => (group.sources ?? group.teams).length;
  const largest = Math.max(0, ...groups.map(size));
  const stage = groups[0]?.stage;
  for (let rank = advancePerGroup + 1; rank <= largest; rank++) {
    const entrants = groups.filter((group) => size(group) >= rank).map((group) => ({ type: 'group', group: group.name, rank }));
    const ranked = entrants.length > 2 ? entrants.map((_, index) => ({ type: 'best', ...(stage ? { stage } : {}), rank, index: index + 1 })) : null;
    blocks.push({ entrants, base, ranked });
    base += entrants.length;
  }
  return blocks;
}

/**
 * Entrants of a KO stage after a group stage, in seeding order: all group winners, all runners-up, …, then the
 * best teams of the next rank ("2 beste Dritte").
 */
function groupStageEntrants(groupNames, advancePerGroup, advanceBest = 0, stage = undefined) {
  const entrants = [];
  for (let rank = 1; rank <= advancePerGroup; rank++) {
    for (const group of groupNames) entrants.push({ type: 'group', group, rank });
  }
  for (let index = 1; index <= advanceBest; index++) {
    entrants.push({ type: 'best', ...(stage ? { stage } : {}), rank: advancePerGroup + 1, index });
  }
  return entrants;
}

/**
 * The groups of a second group stage from the qualified teams of the first (in seeding order: all winners, all
 * runners-up, …): dealt snake-wise (A, B, B, A …) so the winners are spread, then teams from the same first-stage
 * group are swapped apart where possible. Returns the places of each group.
 */
function crossGroups(entrants, groupCount) {
  const count = Math.max(1, Math.min(groupCount, Math.floor(entrants.length / 2) || 1));
  const groups = Array.from({ length: count }, () => []);
  entrants.forEach((entrant, index) => {
    const position = index % count;
    groups[Math.floor(index / count) % 2 ? count - 1 - position : position].push(entrant);
  });

  const clashes = (group) => {
    let total = 0;
    for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) if (sameGroup(group[i], group[j])) total++;
    return total;
  };
  // Swap a clashing place with one of another group (same rank first) while that lowers the clashes.
  for (let improved = true; improved; ) {
    improved = false;
    for (const group of groups) {
      const clashing = group.findIndex((entry, i) => group.some((other, j) => j < i && sameGroup(entry, other)));
      if (clashing < 0) continue;
      const entry = group[clashing];
      const candidates = groups
        .filter((other) => other !== group)
        .flatMap((other) => other.map((candidate, index) => ({ other, index, candidate })))
        .sort((a, b) => Number(b.candidate.rank === entry.rank) - Number(a.candidate.rank === entry.rank));
      for (const { other, index, candidate } of candidates) {
        const before = clashes(group) + clashes(other);
        group[clashing] = candidate;
        other[index] = entry;
        if (clashes(group) + clashes(other) < before) {
          improved = true;
          break;
        }
        group[clashing] = entry;
        other[index] = candidate;
      }
    }
  }
  return groups;
}

const PLACES = { 1: 'Erster', 2: 'Zweiter', 3: 'Dritter', 4: 'Vierter', 5: 'Fünfter' };

/**
 * Readable placeholder: "1. Gruppe A", "Bester Dritter", "2. bester Dritter", "Sieger Viertelfinale 1",
 * "2. bester Verlierer Viertelfinale".
 */
function sourceLabel(source, matchesByKey = new Map(), teamName = (id) => id) {
  if (!source) return 'Freilos';
  switch (source.type) {
    case 'bye':
      return 'Freilos';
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
    case 'rankedLoser': {
      const first = matchesByKey.get(source.keys?.[0]);
      const round = first?.roundName ?? first?.label?.replace(/ \d+$/, '') ?? 'Runde';
      return source.rank === 1 ? `Bester Verlierer ${round}` : `${source.rank}. bester Verlierer ${round}`;
    }
    default:
      return '';
  }
}

module.exports = { draw, swapLots, crossGroups, shuffle, groupName, roundRobin, roundName, bracketOrder, knockout, groupRankBlocks, groupStageEntrants, sourceLabel };
