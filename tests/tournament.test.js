'use strict';

/** Unit tests of the Turnierplaner engine (src/utils/tournament). Run with `npm test`. */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { outcome, rankTeams, rankBest, rankLosers, computeStats } = require('../src/utils/tournament/standings');
const { draw, swapLots, crossGroups, roundRobin, knockout, groupRankBlocks, groupStageEntrants, sourceLabel, bracketOrder } = require('../src/utils/tournament/structure');
const { schedule, checkSwap, viennaTime } = require('../src/utils/tournament/schedule');
const { buildPlan } = require('../src/utils/tournament/plan');
const { resolve } = require('../src/utils/tournament/advance');
const { swapSlots, setSlot, resetSlot } = require('../src/utils/tournament/knockout');
const { swapPlaces, setPlace, resetPlace } = require('../src/utils/tournament/group-places');
const { walkover, settledWithoutPlay } = require('../src/utils/tournament/standings');
const { canteenTable, publicCanteen } = require('../src/utils/tournament/canteen');

/** Deterministic rng for tests. */
const seeded = (seed = 1) => () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};

const result = (homeTeam, awayTeam, homeScore, awayScore, extra = {}) => ({
  key: `${homeTeam}-${awayTeam}`,
  homeTeam,
  awayTeam,
  homeScore,
  awayScore,
  status: 'finished',
  ...extra,
});

describe('outcome', () => {
  it('decides by score, then by penalties', () => {
    assert.equal(outcome(result('a', 'b', 2, 1)), 'home');
    assert.equal(outcome(result('a', 'b', 0, 3)), 'away');
    assert.equal(outcome(result('a', 'b', 1, 1)), 'draw');
    assert.equal(outcome(result('a', 'b', 1, 1, { homePenalties: 3, awayPenalties: 4 })), 'away');
    assert.equal(outcome({ ...result('a', 'b', 1, 0), status: 'live' }), null);
  });
});

describe('rankTeams', () => {
  it('ranks by points, then goal difference, then goals', () => {
    const matches = [result('a', 'b', 1, 0), result('c', 'd', 3, 0), result('a', 'c', 0, 0), result('b', 'd', 2, 2), result('a', 'd', 0, 1), result('b', 'c', 1, 2)];
    const table = rankTeams(['a', 'b', 'c', 'd'], matches, { tiebreakers: ['diff', 'scored'] });
    assert.deepEqual(table.map((row) => row.team), ['c', 'a', 'd', 'b']);
    assert.deepEqual(
      { points: table[0].points, won: table[0].won, drawn: table[0].drawn, scored: table[0].scored, conceded: table[0].conceded },
      { points: 7, won: 2, drawn: 1, scored: 5, conceded: 1 }
    );
  });

  it('uses the direct comparison before goal difference when configured', () => {
    // a and b both have 6 points; b has the better difference, but a beat b.
    const matches = [result('a', 'b', 1, 0), result('a', 'c', 1, 0), result('b', 'c', 5, 0), result('c', 'a', 1, 0), result('b', 'd', 1, 0), result('d', 'c', 0, 0)];
    assert.deepEqual(
      rankTeams(['a', 'b', 'c', 'd'], matches, { tiebreakers: ['diff'] }).map((row) => row.team).slice(0, 2),
      ['b', 'a']
    );
    assert.deepEqual(
      rankTeams(['a', 'b', 'c', 'd'], matches, { tiebreakers: ['headToHead', 'diff'] }).map((row) => row.team).slice(0, 2),
      ['a', 'b']
    );
  });

  it('counts fair-play points from event types', () => {
    const eventTypes = [{ key: 'yellow', penaltyPoints: 1 }, { key: 'red', penaltyPoints: 5 }];
    const matches = [result('a', 'b', 1, 1, { events: [{ type: 'red', side: 'home' }, { type: 'yellow', side: 'away' }] })];
    const table = rankTeams(['a', 'b'], matches, { tiebreakers: ['diff', 'fairPlay'], eventTypes });
    assert.deepEqual(table.map((row) => [row.team, row.fairPlay]), [['b', 1], ['a', 5]]);
  });

  it('is deterministic for lots and keeps the draw order without tiebreakers', () => {
    const one = rankTeams(['a', 'b', 'c'], [], { tiebreakers: ['lots'], seed: 'x' }).map((row) => row.team);
    const two = rankTeams(['a', 'b', 'c'], [], { tiebreakers: ['lots'], seed: 'x' }).map((row) => row.team);
    assert.deepEqual(one, two);
    assert.deepEqual(rankTeams(['c', 'a', 'b'], [], { tiebreakers: [] }).map((row) => row.team), ['c', 'a', 'b']);
  });

  it('ranks the best third-placed teams across groups', () => {
    const tables = [
      { group: 'Gruppe A', rows: [{ team: 'a1', points: 9 }, { team: 'a2', points: 6 }, { team: 'a3', points: 3, diff: -1, scored: 2, won: 1 }] },
      { group: 'Gruppe B', rows: [{ team: 'b1', points: 9 }, { team: 'b2', points: 6 }, { team: 'b3', points: 4, diff: -2, scored: 1, won: 1 }] },
      { group: 'Gruppe C', rows: [{ team: 'c1', points: 9 }, { team: 'c2', points: 6 }, { team: 'c3', points: 3, diff: 0, scored: 3, won: 1 }] },
    ];
    assert.deepEqual(rankBest(tables, 3).map((row) => row.team), ['b3', 'c3', 'a3']);
  });
});

describe('draw', () => {
  const teams = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, pot: Math.floor(i / 3) + 1 }));

  it('puts every team in exactly one group, balanced, with each pot spread over the groups', () => {
    for (let seed = 1; seed < 20; seed++) {
      const sequence = draw(teams, 3, { rng: seeded(seed) });
      assert.equal(new Set(sequence.map((entry) => entry.team)).size, 12);
      for (let group = 0; group < 3; group++) {
        const members = sequence.filter((entry) => entry.group === group).map((entry) => teams.find((team) => team.id === entry.team));
        assert.equal(members.length, 4);
        assert.deepEqual(members.map((team) => team.pot).sort(), [1, 2, 3, 4]);
      }
      assert.deepEqual(sequence.slice(0, 3).map((entry) => entry.team).sort(), ['t0', 't1', 't2']);
    }
  });

  it('returns a seeding order without groups for a KO-only tournament', () => {
    const sequence = draw(teams.slice(0, 5), 0, { usePots: false, rng: seeded(3) });
    assert.equal(sequence.length, 5);
    assert.ok(sequence.every((entry) => entry.group === null));
  });
});

describe('rankLosers', () => {
  const ko = (homeTeam, awayTeam, homeScore, awayScore, extra = {}) => ({ ...result(homeTeam, awayTeam, homeScore, awayScore, extra), group: null });

  it('ranks by the closest defeat, then the own score, then lots', () => {
    const matches = [ko('a', 'b', 3, 0), ko('c', 'd', 2, 1), ko('e', 'f', 1, 3), ko('g', 'h', 1, 1, { homePenalties: 4, awayPenalties: 3 })];
    // h lost on penalties (0), d by one goal, e by two with one goal, b by three.
    assert.deepEqual(rankLosers(matches, { seed: 'x' }), ['h', 'd', 'e', 'b']);
  });

  it('follows the tiebreakers that apply to a single match, e.g. legs in darts', () => {
    const sets = (home, away) => Array.from({ length: home.length }, (_, i) => ({ home: home[i], away: away[i] }));
    // Both lost 1:3 in sets; d won more legs.
    const matches = [ko('a', 'b', 3, 1, { sets: sets([3, 3, 1, 3], [0, 0, 3, 0]) }), ko('c', 'd', 3, 1, { sets: sets([3, 3, 2, 3], [2, 2, 3, 2]) })];
    assert.deepEqual(rankLosers(matches, { tiebreakers: ['diff', 'scored', 'legs'], seed: 'x' }), ['d', 'b']);
    // Without the scores' tiebreakers only legs count: a defeat by three legs beats one by five.
    const close = [ko('a', 'b', 3, 2, { sets: sets([3, 3, 3, 1, 1], [0, 0, 0, 3, 3]) }), ko('c', 'd', 3, 0, { sets: sets([3, 3, 3], [2, 2, 2]) })];
    assert.deepEqual(rankLosers(close, { tiebreakers: ['legs'], seed: 'x' }), ['d', 'b']);
  });

  it('waits for every match and leaves out the loser of a walkover', () => {
    assert.equal(rankLosers([ko('a', 'b', 1, 0), { ...ko('c', 'd'), status: 'scheduled', homeScore: null, awayScore: null }]), null);
    const walkover = { key: 'w', group: null, homeTeam: 'c', awayTeam: null, status: 'scheduled', awaySource: { type: 'bye' } };
    assert.deepEqual(rankLosers([ko('a', 'b', 1, 0), walkover]), ['b']);
  });
});

describe('roundRobin', () => {
  const pairsOf = (rounds) => rounds.flat().map((pair) => [...pair].sort().join('-'));

  it('pairs every team once with every other team', () => {
    const rounds = roundRobin(['a', 'b', 'c', 'd']);
    assert.equal(rounds.length, 3);
    assert.ok(rounds.every((pairs) => pairs.length === 2));
    assert.equal(new Set(pairsOf(rounds)).size, 6);
  });

  it('gives each team one round off with an odd number of teams', () => {
    const rounds = roundRobin(['a', 'b', 'c', 'd', 'e']);
    assert.equal(rounds.length, 5);
    assert.equal(new Set(pairsOf(rounds)).size, 10);
    for (const team of ['a', 'b', 'c', 'd', 'e']) {
      assert.equal(rounds.filter((pairs) => !pairs.flat().includes(team)).length, 1);
    }
  });

  it('adds return matches with swapped home and away', () => {
    const rounds = roundRobin(['a', 'b', 'c', 'd'], { double: true });
    assert.equal(rounds.length, 6);
    assert.deepEqual(rounds[3][0], [...rounds[0][0]].reverse());
  });
});

describe('swapLots', () => {
  const sequence = () => [
    { team: 'a', group: 0 },
    { team: 'b', group: 1 },
    { team: 'c', group: 0 },
    { team: 'd', group: 1 },
  ];
  const teamsOf = (lots, group) => lots.filter((lot) => lot.group === group).map((lot) => lot.team);

  it('moves two teams into the group and place of the other', () => {
    const lots = sequence();
    assert.equal(swapLots(lots, 'a', 'd'), true);
    assert.deepEqual([teamsOf(lots, 0), teamsOf(lots, 1)], [['d', 'c'], ['b', 'a']]);
  });

  it('changes the order within a group (it sets the pairings)', () => {
    const lots = sequence();
    swapLots(lots, 'a', 'c');
    assert.deepEqual(teamsOf(lots, 0), ['c', 'a']);
    assert.deepEqual(roundRobin(teamsOf(lots, 0))[0][0], ['c', 'a']);
  });

  it('refuses a team that is not drawn', () => {
    assert.equal(swapLots(sequence(), 'a', 'x'), false);
  });
});

describe('knockout', () => {
  const teams = (n) => Array.from({ length: n }, (_, i) => ({ type: 'team', team: `t${i + 1}` }));

  it('builds a full bracket with a third-place match', () => {
    const matches = knockout(teams(8), { places: [3] });
    assert.deepEqual(
      matches.map((match) => match.label),
      ['Viertelfinale 1', 'Viertelfinale 2', 'Viertelfinale 3', 'Viertelfinale 4', 'Halbfinale 1', 'Halbfinale 2', 'Spiel um Platz 3', 'Finale']
    );
    assert.deepEqual(bracketOrder(8), [1, 8, 4, 5, 2, 7, 3, 6]);
    assert.deepEqual(matches[0].homeSource, { type: 'team', team: 't1' });
    assert.deepEqual(matches[0].awaySource, { type: 'team', team: 't8' });
  });

  it('gives the top seeds a bye when the field is not a power of two', () => {
    const matches = knockout(teams(6));
    assert.equal(matches.length, 5);
    const semis = matches.filter((match) => match.roundName === 'Halbfinale');
    assert.deepEqual(semis.map((match) => match.homeSource), [{ type: 'team', team: 't1' }, { type: 'team', team: 't2' }]);
  });

  it('avoids first-round matches between teams of the same group', () => {
    const entrants = groupStageEntrants(['Gruppe A', 'Gruppe B', 'Gruppe C'], 2, 2);
    const first = knockout(entrants).filter((match) => match.round === 1);
    for (const match of first) {
      const groups = [match.homeSource, match.awaySource].filter((source) => source.type === 'group').map((source) => source.group);
      assert.equal(new Set(groups).size, groups.length, `${match.label}: ${JSON.stringify(groups)}`);
    }
  });

  it('plays out the selected places with the losers of each round', () => {
    const matches = knockout(teams(8), { places: [3, 5, 7] });
    assert.deepEqual(
      matches.map((match) => match.label),
      [
        'Viertelfinale 1', 'Viertelfinale 2', 'Viertelfinale 3', 'Viertelfinale 4',
        'Platzierung 5–8 1', 'Platzierung 5–8 2', 'Halbfinale 1', 'Halbfinale 2',
        'Spiel um Platz 7', 'Spiel um Platz 5', 'Spiel um Platz 3', 'Finale',
      ]
    );
    const byKey = new Map(matches.map((match) => [match.key, match]));
    assert.deepEqual(byKey.get('KO-P5-1-1').homeSource, { type: 'loser', key: 'KO-1-1' });
    assert.deepEqual(byKey.get('KO-P7').homeSource, { type: 'loser', key: 'KO-P5-1-1' });
    assert.equal(byKey.get('KO-P5').place, 5);
    assert.equal(byKey.get('KO-2-1').place, null);
    // Every source is played before the match that needs it.
    const index = new Map(matches.map((match, i) => [match.key, i]));
    for (const match of matches) {
      for (const source of [match.homeSource, match.awaySource].filter((entry) => entry.key)) {
        assert.ok(index.get(source.key) < index.get(match.key), `${match.key} before ${source.key}`);
      }
    }
  });

  it('plays out the places only down to the chosen one', () => {
    const labels = knockout(teams(8), { places: [3, 5] }).map((match) => match.roundName);
    assert.ok(labels.includes('Spiel um Platz 5'));
    assert.ok(!labels.includes('Spiel um Platz 7'));
    assert.equal(labels.filter((name) => name === 'Platzierung 5–8').length, 2);
    assert.ok(!knockout(teams(8), { places: [3] }).some((match) => match.place > 3));
    assert.equal(knockout(teams(8)).length, 7);
    assert.equal(knockout(teams(8), { places: [3] }).at(-2).key, 'KO-P3');
  });

  it('lets the two losers of a field with byes play for their place directly', () => {
    const matches = knockout(teams(6), { places: [3, 5] });
    const fifth = matches.filter((match) => match.place === 5);
    assert.deepEqual(fifth.map((match) => match.label), ['Spiel um Platz 5']);
  });

  it('plays out the places of the teams that are out after the groups', () => {
    const groups = ['Gruppe A', 'Gruppe B'].map((name) => ({ name, teams: ['a', 'b', 'c', 'd'] }));
    const entrants = groupStageEntrants(['Gruppe A', 'Gruppe B'], 2);
    const blocks = groupRankBlocks(groups, 2, 0, entrants.length);
    assert.deepEqual(blocks.map((block) => block.base), [5, 7]);
    const matches = knockout(entrants, { places: [3, 5, 7], blocks });
    const fifth = matches.find((match) => match.label === 'Spiel um Platz 5');
    assert.deepEqual(fifth.homeSource, { type: 'group', group: 'Gruppe A', rank: 3 });
    assert.deepEqual(fifth.awaySource, { type: 'group', group: 'Gruppe B', rank: 3 });
    assert.equal(fifth.round, 1);
    assert.ok(matches.some((match) => match.label === 'Spiel um Platz 7'));
    assert.equal(matches.at(-1).label, 'Finale');

    const four = ['A', 'B', 'C', 'D'].map((letter) => ({ name: `Gruppe ${letter}`, teams: ['a', 'b', 'c'] }));
    const koEntrants = groupStageEntrants(four.map((group) => group.name), 2).length;
    const thirds = knockout(groupStageEntrants(four.map((group) => group.name), 2), {
      places: [3, 5, 7, 9, 11],
      blocks: groupRankBlocks(four, 2, 0, koEntrants),
    }).filter((match) => match.place >= 9);
    assert.deepEqual(thirds.map((match) => match.label), ['Platzierung 9–12 1', 'Platzierung 9–12 2', 'Spiel um Platz 11', 'Spiel um Platz 9']);
    // With "best thirds" the rank is split: no games by group rank.
    assert.deepEqual(groupRankBlocks(groups, 2, 1, 5), []);
  });

  it('plays a selected place without the games above it', () => {
    const labels = knockout(teams(8), { places: [7] }).map((match) => match.label);
    assert.deepEqual(labels.filter((label) => /Platz|Platzierung/.test(label)), ['Platzierung 5–8 1', 'Platzierung 5–8 2', 'Spiel um Platz 7']);
    assert.equal(knockout(teams(16), { places: [3] }).length, 16);
  });

  it('ranks the losers of a round in "ranked" mode instead of a placement round', () => {
    const matches = knockout(teams(8), { places: [3, 5, 7], mode: 'ranked' });
    assert.deepEqual(
      matches.map((match) => match.label),
      [
        'Viertelfinale 1', 'Viertelfinale 2', 'Viertelfinale 3', 'Viertelfinale 4',
        'Spiel um Platz 7', 'Spiel um Platz 5', 'Halbfinale 1', 'Halbfinale 2', 'Spiel um Platz 3', 'Finale',
      ]
    );
    const quarters = ['KO-1-1', 'KO-1-2', 'KO-1-3', 'KO-1-4'];
    const byKey = new Map(matches.map((match) => [match.key, match]));
    assert.deepEqual(byKey.get('KO-P5').homeSource, { type: 'rankedLoser', keys: quarters, rank: 1 });
    assert.deepEqual(byKey.get('KO-P7').awaySource, { type: 'rankedLoser', keys: quarters, rank: 4 });
    assert.equal(byKey.get('KO-P5').round, 2);
    // The semi-final losers are only two: they play for Platz 3 directly.
    assert.deepEqual(byKey.get('KO-P3').homeSource, { type: 'loser', key: 'KO-2-1' });
    assert.equal(sourceLabel(byKey.get('KO-P5').awaySource, byKey), '2. bester Verlierer Viertelfinale');
    assert.equal(knockout(teams(8), { places: [5], mode: 'ranked' }).length, 8);
  });

  it('ranks a rank of more than two groups across the groups in "ranked" mode', () => {
    const four = ['A', 'B', 'C', 'D'].map((letter) => ({ stage: 's1', name: `Gruppe ${letter}`, teams: ['a', 'b', 'c'] }));
    const blocks = groupRankBlocks(four, 2, 0, 8);
    assert.deepEqual(blocks[0].entrants[1], { type: 'group', group: 'Gruppe B', rank: 3 });
    assert.deepEqual(blocks[0].ranked[1], { type: 'best', stage: 's1', rank: 3, index: 2 });
    const entrants = groupStageEntrants(four.map((group) => group.name), 2);
    const games = knockout(entrants, { places: [9, 11], mode: 'ranked', blocks });
    const ninth = games.find((match) => match.label === 'Spiel um Platz 9');
    assert.deepEqual(games.filter((match) => match.place >= 9).map((match) => match.label), ['Spiel um Platz 11', 'Spiel um Platz 9']);
    assert.deepEqual([ninth.homeSource.index, ninth.awaySource.index], [1, 2]);
    // Two groups are paired by group in either mode.
    assert.equal(groupRankBlocks(four.slice(0, 2), 2, 0, 4)[0].ranked, null);
  });

  it('labels placeholders', () => {
    const byKey = new Map([['KO-1-1', { label: 'Viertelfinale 1' }]]);
    assert.equal(sourceLabel({ type: 'group', group: 'Gruppe A', rank: 1 }), '1. Gruppe A');
    assert.equal(sourceLabel({ type: 'best', rank: 3, index: 1 }), 'Bester Dritter');
    assert.equal(sourceLabel({ type: 'best', rank: 3, index: 2 }), '2. bester Dritter');
    assert.equal(sourceLabel({ type: 'winner', key: 'KO-1-1' }, byKey), 'Sieger Viertelfinale 1');
  });
});

describe('schedule', () => {
  it('uses all fields, never puts a team twice in a slot and respects dependencies', () => {
    const matches = [
      { key: 'm1', homeTeam: 'a', awayTeam: 'b' },
      { key: 'm2', homeTeam: 'c', awayTeam: 'd' },
      { key: 'm3', homeTeam: 'a', awayTeam: 'c' },
      { key: 'm4', homeTeam: 'b', awayTeam: 'd' },
      { key: 'final', deps: ['m3', 'm4'] },
    ];
    const start = new Date('2027-01-16T08:30:00Z');
    const slots = schedule(matches, { fields: ['Feld 1', 'Feld 2'], start, matchMinutes: 10, breakMinutes: 2 });
    assert.equal(slots.get('m1').slot, 0);
    assert.equal(slots.get('m2').slot, 0);
    assert.equal(slots.get('m2').field, 'Feld 2');
    assert.equal(slots.get('m3').slot, 1);
    assert.equal(slots.get('final').slot, 2);
    assert.equal(slots.get('final').scheduledAt, '2027-01-16T08:54:00.000Z');
  });

  it('gives teams a slot off when another match can be played instead', () => {
    const matches = [
      { key: 'm1', homeTeam: 'a', awayTeam: 'b' },
      { key: 'm2', homeTeam: 'a', awayTeam: 'c' },
      { key: 'm3', homeTeam: 'd', awayTeam: 'e' },
    ];
    const slots = schedule(matches, { fields: ['Feld 1'], start: new Date(0) });
    assert.deepEqual(['m1', 'm2', 'm3'].map((key) => slots.get(key).slot), [0, 2, 1]);
  });

  it('keeps the field and the teams of a longer match for as many slots as it needs', () => {
    const matches = [
      { key: 'final', homeTeam: 'a', awayTeam: 'b', duration: 20 },
      { key: 'm2', homeTeam: 'c', awayTeam: 'd' },
      { key: 'm3', homeTeam: 'e', awayTeam: 'f' },
      { key: 'm4', homeTeam: 'a', awayTeam: 'c' },
    ];
    const slots = schedule(matches, { fields: ['Feld 1', 'Feld 2'], start: new Date(0), matchMinutes: 10, breakMinutes: 2 });
    // 20 + 2 minutes need two slots of 12: Feld 1 is busy in slots 0 and 1.
    assert.deepEqual([slots.get('final').field, slots.get('final').slot], ['Feld 1', 0]);
    assert.deepEqual([slots.get('m2').field, slots.get('m2').slot], ['Feld 2', 0]);
    assert.deepEqual([slots.get('m3').field, slots.get('m3').slot], ['Feld 2', 1]);
    // Team a plays again only after the final has ended.
    assert.equal(slots.get('m4').slot, 2);
  });

  it('adds the half-time break to every slot', () => {
    const matches = [
      { key: 'm1', homeTeam: 'a', awayTeam: 'b' },
      { key: 'm2', homeTeam: 'c', awayTeam: 'd' },
    ];
    const slots = schedule(matches, { fields: ['Feld 1'], start: new Date(0), matchMinutes: 10, halftimeMinutes: 3, breakMinutes: 2 });
    assert.equal(slots.get('m2').scheduledAt, new Date(15 * 60 * 1000).toISOString());
  });

  describe('checkSwap', () => {
    const at = (minutes) => new Date(Date.UTC(2027, 0, 16, 8, 0) + minutes * 60 * 1000).toISOString();
    const options = { matchMinutes: 10, breakMinutes: 2 };
    // Two fields, slots of 12 minutes: m1/m2 at 09:00, m3/m4 at 09:12, the final at 09:24 (Vienna).
    const matches = [
      { key: 'm1', homeTeam: 'a', awayTeam: 'b', scheduledAt: at(0), field: 'Feld 1' },
      { key: 'm2', homeTeam: 'c', awayTeam: 'd', scheduledAt: at(0), field: 'Feld 2' },
      { key: 'm3', homeTeam: 'a', awayTeam: 'c', scheduledAt: at(12), field: 'Feld 1' },
      { key: 'm4', homeTeam: 'e', awayTeam: 'f', scheduledAt: at(12), field: 'Feld 2' },
      { key: 'final', deps: ['m1', 'm2', 'm3', 'm4'], scheduledAt: at(24), field: 'Feld 1' },
    ];

    it('allows a swap without conflicts', () => {
      assert.equal(checkSwap(matches, 'm3', 'm4', options), null);
    });

    it('rejects a team playing twice at once', () => {
      assert.equal(checkSwap(matches, 'm2', 'm3', { ...options, teamName: (team) => team.toUpperCase() }), 'A spielt um 09:00 schon (m1).');
    });

    it('rejects a match before or after the matches it depends on', () => {
      assert.equal(checkSwap(matches, 'm4', 'final', options), 'final kann erst nach m4 stattfinden.');
    });

    it('rejects a longer match that runs into the next one on its field', () => {
      const oneField = [
        { key: 'x', homeTeam: 'a', awayTeam: 'b', scheduledAt: at(0), field: 'Feld 1' },
        { key: 'y', homeTeam: 'c', awayTeam: 'd', scheduledAt: at(12), field: 'Feld 1', duration: 20 },
      ];
      assert.equal(checkSwap(oneField, 'x', 'y', options), 'Feld 1 ist um 09:12 noch belegt (y).');
    });

    it('names the time from which the field is taken twice', () => {
      const oneField = [
        { key: 'p', homeTeam: 'a', awayTeam: 'b', scheduledAt: at(0), field: 'Feld 1' },
        { key: 'y', homeTeam: 'e', awayTeam: 'f', scheduledAt: at(12), field: 'Feld 1' },
        { key: 'q', homeTeam: 'c', awayTeam: 'd', scheduledAt: at(36), field: 'Feld 1', duration: 20 },
      ];
      assert.equal(checkSwap(oneField, 'p', 'q', options), 'Feld 1 ist um 09:12 noch belegt (y).');
    });

    it('lets a longer match take whole slots, like the schedule', () => {
      const withFinal = [
        { key: 'final', homeTeam: 'a', awayTeam: 'b', scheduledAt: at(0), field: 'Feld 1', duration: 15 },
        { key: 'u', homeTeam: 'c', awayTeam: 'd', scheduledAt: at(20), field: 'Feld 1' },
        { key: 'v', homeTeam: 'e', awayTeam: 'f', scheduledAt: at(48), field: 'Feld 2' },
      ];
      assert.equal(checkSwap(withFinal, 'u', 'v', options), 'Feld 1 ist um 09:20 noch belegt (final).');
    });

    it('ignores finished matches and those settled without play', () => {
      const running = [
        { key: 'done', homeTeam: 'a', awayTeam: 'b', scheduledAt: at(0), field: 'Feld 1', status: 'finished' },
        { key: 'bye', homeSource: { type: 'bye' }, awayTeam: 'c', scheduledAt: at(0), field: 'Feld 2', status: 'scheduled' },
        { key: 'late', homeTeam: 'a', awayTeam: 'c', scheduledAt: at(24), field: 'Feld 1', status: 'scheduled' },
        { key: 'spare', homeTeam: 'e', awayTeam: 'f', scheduledAt: at(0), field: 'Feld 2', status: 'scheduled' },
      ];
      assert.equal(checkSwap(running, 'late', 'spare', options), null);
    });

    it('rejects unknown matches and matches without a time', () => {
      assert.equal(checkSwap(matches, 'm1', 'unknown', options), 'Spiel nicht gefunden.');
      const untimed = [...matches, { key: 'open', homeTeam: 'g', awayTeam: 'h', scheduledAt: null, field: null }];
      assert.equal(checkSwap(untimed, 'm1', 'open', options), 'Nur Spiele mit Uhrzeit lassen sich tauschen.');
    });
  });

  it('converts Vienna local time to UTC (winter and summer time)', () => {
    assert.equal(viennaTime('2027-01-16', '09:30').toISOString(), '2027-01-16T08:30:00.000Z');
    assert.equal(viennaTime('2027-07-10', '10:00').toISOString(), '2027-07-10T08:00:00.000Z');
  });
});

describe('plan and advancement', () => {
  const teams = Array.from({ length: 12 }, (_, i) => ({ id: `t${i + 1}`, pot: Math.floor(i / 3) + 1 }));
  const stages = [
    { id: 's1', type: 'groups', groupCount: 3, advancePerGroup: 2, advanceBest: 2 },
    { id: 's2', type: 'knockout', placements: [3] },
  ];
  const tournament = { scoring: {}, tiebreakers: ['diff', 'scored'], eventTypes: [], seed: 'test' };

  const setup = () => {
    const plan = buildPlan(stages, draw(teams, 3, { rng: seeded(7) }));
    const groups = plan.groups.map((group) => ({ ...group, id: group.name }));
    const matches = plan.matches.map((match) => ({ ...match, status: 'scheduled' }));
    return { plan, groups, matches };
  };
  const finishAll = (matches, filter) => {
    for (const match of matches.filter(filter)) {
      Object.assign(match, { status: 'finished', homeScore: 2, awayScore: 1 });
    }
  };

  it('creates the groups, the round robin and a KO bracket with placeholders', () => {
    const { plan } = setup();
    assert.equal(plan.groups.length, 3);
    assert.ok(plan.groups.every((group) => group.teams.length === 4));
    assert.equal(plan.matches.filter((match) => match.stage === 's1').length, 18);
    const ko = plan.matches.filter((match) => match.stage === 's2');
    assert.equal(ko.length, 8);
    assert.ok(ko.filter((match) => match.round === 1).every((match) => match.deps.length === 18));
    // The whole plan can be scheduled.
    const slots = schedule(plan.matches, { fields: ['Feld 1', 'Feld 2'], start: new Date(0) });
    assert.equal(slots.size, 26);
  });

  it('fills in the KO teams once groups and matches are decided', () => {
    const { groups, matches } = setup();
    assert.equal(resolve(tournament, groups, matches).updates.length, 0);

    finishAll(matches, (match) => match.group === 'Gruppe A');
    const partial = resolve(tournament, groups, matches).updates;
    assert.ok(partial.length > 0);
    assert.ok(partial.every((update) => update.homeTeam || update.awayTeam));

    finishAll(matches, (match) => match.stage === 's1');
    resolve(tournament, groups, matches);
    const quarterFinals = matches.filter((match) => match.roundName === 'Viertelfinale');
    assert.ok(quarterFinals.every((match) => match.homeTeam && match.awayTeam));
    const qualified = quarterFinals.flatMap((match) => [match.homeTeam, match.awayTeam]);
    assert.equal(new Set(qualified).size, 8);

    finishAll(matches, (match) => match.roundName === 'Viertelfinale');
    resolve(tournament, groups, matches);
    finishAll(matches, (match) => match.roundName === 'Halbfinale');
    resolve(tournament, groups, matches);
    const final = matches.find((match) => match.roundName === 'Finale');
    const third = matches.find((match) => match.roundName === 'Spiel um Platz 3');
    assert.ok(final.homeTeam && final.awayTeam && third.homeTeam && third.awayTeam);
    assert.equal(new Set([final.homeTeam, final.awayTeam, third.homeTeam, third.awayTeam]).size, 4);
  });

  it('clears downstream teams when an upstream result is reopened', () => {
    const { groups, matches } = setup();
    finishAll(matches, (match) => match.stage === 's1');
    resolve(tournament, groups, matches);
    const quarter = matches.find((match) => match.roundName === 'Viertelfinale');
    Object.assign(quarter, { status: 'finished', homeScore: 1, awayScore: 0 });
    resolve(tournament, groups, matches);
    const semi = matches.find((match) => match.homeSource?.key === quarter.key || match.awaySource?.key === quarter.key);
    assert.ok([semi.homeTeam, semi.awayTeam].includes(quarter.homeTeam));

    quarter.status = 'scheduled';
    resolve(tournament, groups, matches);
    assert.ok(![semi.homeTeam, semi.awayTeam].includes(quarter.homeTeam));
  });

  describe('manual KO changes', () => {
    const ko = () => {
      const { groups, matches } = setup();
      for (const match of matches) match.id = match.key;
      finishAll(matches, (match) => match.stage === 's1');
      resolve(tournament, groups, matches);
      return { groups, matches, quarters: matches.filter((match) => match.roundName === 'Viertelfinale') };
    };
    const apply = (matches, changes) => {
      for (const { id, data } of changes) Object.assign(matches.find((match) => match.id === id), data);
    };
    const ids = teams.map((team) => team.id);

    it('swaps two slots of a round and keeps the placeholders dynamic', () => {
      const { groups, matches, quarters } = ko();
      const [first, second] = quarters;
      const [home, away] = [first.homeTeam, second.awayTeam];
      apply(matches, swapSlots(matches, { match: first.id, side: 'home' }, { match: second.id, side: 'away' }));
      assert.ok(first.homeSource.replaces);
      assert.notEqual(first.homeSource.type, 'team');
      resolve(tournament, groups, matches);
      assert.equal(first.homeTeam, away);
      assert.equal(second.awayTeam, home);
    });

    it('swaps the slots of two placement games of a round, but not with the main bracket', () => {
      const plan = buildPlan([stages[0], { ...stages[1], placements: [3, 5, 7], placementMode: 'ranked' }], draw(teams, 3, { rng: seeded(7) }));
      const matches = plan.matches.map((match) => ({ ...match, id: match.key, status: 'scheduled' }));
      const fifth = matches.find((match) => match.label === 'Spiel um Platz 5');
      const seventh = matches.find((match) => match.label === 'Spiel um Platz 7');
      const semi = matches.find((match) => match.roundName === 'Halbfinale');
      const changes = swapSlots(matches, { match: fifth.id, side: 'away' }, { match: seventh.id, side: 'home' });
      apply(matches, changes);
      assert.equal(fifth.awaySource.rank, 3);
      assert.equal(seventh.homeSource.rank, 2);
      assert.throws(() => swapSlots(matches, { match: fifth.id, side: 'home' }, { match: semi.id, side: 'home' }), /innerhalb einer Runde/);
    });

    it('refuses swaps across rounds and changes to started matches', () => {
      const { matches, quarters } = ko();
      const semi = matches.find((match) => match.roundName === 'Halbfinale');
      assert.throws(() => swapSlots(matches, { match: quarters[0].id, side: 'home' }, { match: semi.id, side: 'home' }), /innerhalb einer Runde/);
      quarters[1].status = 'live';
      assert.throws(() => swapSlots(matches, { match: quarters[0].id, side: 'home' }, { match: quarters[1].id, side: 'home' }), /läuft schon/);
    });

    it('puts another team into a slot, but not one that already plays in the round', () => {
      const { groups, matches, quarters } = ko();
      const playing = new Set(quarters.flatMap((match) => [match.homeTeam, match.awayTeam]));
      const outside = ids.find((team) => !playing.has(team));
      assert.throws(() => setSlot(matches, ids, { match: quarters[0].id, side: 'home' }, quarters[1].homeTeam), /schon/);
      assert.throws(() => setSlot(matches, ids, { match: quarters[0].id, side: 'home' }, 'nope'), /nicht im Turnier/);
      apply(matches, setSlot(matches, ids, { match: quarters[0].id, side: 'home' }, outside));
      resolve(tournament, groups, matches);
      assert.equal(quarters[0].homeTeam, outside);
    });

    it('lets the opponent of a Freilos through and finishes without that match', () => {
      const { groups, matches, quarters } = ko();
      const [first] = quarters;
      const opponent = first.awayTeam;
      apply(matches, setSlot(matches, ids, { match: first.id, side: 'home' }, 'bye'));
      assert.throws(() => setSlot(matches, ids, { match: first.id, side: 'away' }, 'bye'), /beiden Seiten/);
      resolve(tournament, groups, matches);
      assert.equal(first.homeTeam, null);
      assert.equal(walkover(first), 'away');
      const semi = matches.find((match) => match.homeSource?.key === first.key || match.awaySource?.key === first.key);
      assert.ok([semi.homeTeam, semi.awayTeam].includes(opponent));

      // The loser of the walkover is a Freilos in the placement game, so the other side goes through there too.
      for (const round of ['Viertelfinale', 'Halbfinale']) {
        finishAll(matches, (match) => match.roundName === round && !settledWithoutPlay(match));
        resolve(tournament, groups, matches);
      }
      finishAll(matches, (match) => match.stage === 's2' && !settledWithoutPlay(match));
      resolve(tournament, groups, matches);
      assert.ok(matches.every((match) => match.status === 'finished' || settledWithoutPlay(match)));
    });

    it('puts a team into a slot only once every slot of the round is known', () => {
      const { groups, matches } = setup();
      for (const match of matches) match.id = match.key;
      resolve(tournament, groups, matches);
      const [first] = matches.filter((match) => match.roundName === 'Viertelfinale');
      assert.throws(() => setSlot(matches, ids, { match: first.id, side: 'home' }, ids[0]), /erst einsetzen/);
      apply(matches, setSlot(matches, ids, { match: first.id, side: 'home' }, 'bye'));
    });

    it('keeps a walkover open only until the match it feeds has started', () => {
      const { groups, matches, quarters } = ko();
      const [first, second] = quarters;
      apply(matches, setSlot(matches, ids, { match: first.id, side: 'home' }, 'bye'));
      resolve(tournament, groups, matches);
      const semi = matches.find((match) => match.homeSource?.key === first.key || match.awaySource?.key === first.key);
      assert.doesNotThrow(() => resetSlot(matches, { match: first.id, side: 'home' }));
      semi.status = 'live';
      assert.throws(() => resetSlot(matches, { match: first.id, side: 'home' }), /folgende Spiel/);
      assert.throws(() => setSlot(matches, ids, { match: first.id, side: 'away' }, 'bye'), /folgende Spiel/);
      assert.throws(() => swapSlots(matches, { match: first.id, side: 'away' }, { match: second.id, side: 'away' }), /folgende Spiel/);
    });

    it('resets a slot and undoes the swap it was part of', () => {
      const { groups, matches, quarters } = ko();
      const [first, second] = quarters;
      const before = [first.homeTeam, second.homeTeam];
      apply(matches, swapSlots(matches, { match: first.id, side: 'home' }, { match: second.id, side: 'home' }));
      apply(matches, resetSlot(matches, { match: first.id, side: 'home' }));
      assert.ok(!('replaces' in first.homeSource) && !('replaces' in second.homeSource));
      resolve(tournament, groups, matches);
      assert.deepEqual([first.homeTeam, second.homeTeam], before);
      assert.throws(() => resetSlot(matches, { match: first.id, side: 'home' }), /nicht geändert/);
    });
  });

  it('builds a KO-only tournament straight from the draw order', () => {
    const plan = buildPlan([{ id: 'ko', type: 'knockout' }], draw(teams.slice(0, 5), 0, { rng: seeded(2) }));
    assert.equal(plan.groups.length, 0);
    assert.equal(plan.matches.length, 4);
    assert.ok(plan.matches[0].homeTeam && plan.matches[0].awayTeam);
  });
});

describe('computeStats', () => {
  it('collects leaders per category and team records', () => {
    const eventTypes = [
      { key: 'goal', stat: 'Torschützen', icon: 'sports_soccer' },
      { key: 'yellow', stat: 'Karten', penaltyPoints: 1 },
      { key: 'red', stat: 'Karten', penaltyPoints: 5 },
    ];
    const matches = [
      result('a', 'b', 3, 0, {
        key: 'm1',
        events: [
          { type: 'goal', side: 'home', player: 'Huber' },
          { type: 'goal', side: 'home', player: 'Huber' },
          { type: 'goal', side: 'home', player: 'Kern' },
          { type: 'red', side: 'away', player: 'Weber' },
        ],
      }),
      result('b', 'c', 1, 1, { key: 'm2', events: [{ type: 'yellow', side: 'away', player: 'Lenz' }] }),
      { key: 'm3', homeTeam: 'a', awayTeam: 'c', status: 'scheduled' },
    ];
    const stats = computeStats(matches, eventTypes, { scoreUnit: 'Tore' });
    assert.equal(stats.played, 2);
    assert.equal(stats.total, 3);
    assert.equal(stats.scoreTotal, 5);
    assert.equal(stats.perMatch, 2.5);
    assert.deepEqual(stats.leaders[0].rows[0], { player: 'Huber', team: 'a', value: 2, byType: { goal: 2 } });
    assert.equal(stats.leaders[1].category, 'Karten');
    assert.deepEqual(
      Object.fromEntries(stats.records.map((record) => [record.key, record.team ?? record.value])),
      { mostScored: 'a', fewestConceded: 'a', biggestWin: '3:0', fairPlay: 'a' }
    );
  });
});

describe('placement games in a plan', () => {
  it('fills the games of the group thirds and fourths and of the semi-final losers', () => {
    const teams = Array.from({ length: 8 }, (_, i) => ({ id: `t${i + 1}` }));
    const stages = [
      { id: 's1', type: 'groups', groupCount: 2, advancePerGroup: 2, advanceBest: 0 },
      { id: 's2', type: 'knockout', placements: [3, 5, 7] },
    ];
    const plan = buildPlan(stages, draw(teams, 2, { rng: seeded(3) }));
    const groups = plan.groups.map((group) => ({ ...group, id: group.name }));
    const matches = plan.matches.map((match) => ({ ...match, status: 'scheduled' }));
    const ko = matches.filter((match) => match.stage === 's2');
    assert.deepEqual(ko.map((match) => match.label), ['Spiel um Platz 7', 'Spiel um Platz 5', 'Halbfinale 1', 'Halbfinale 2', 'Spiel um Platz 3', 'Finale']);
    assert.equal(ko.find((match) => match.label === 'Spiel um Platz 5').deps.length, 12);

    for (const match of matches.filter((entry) => entry.stage === 's1')) {
      Object.assign(match, { status: 'finished', homeScore: 2, awayScore: 1 });
    }
    resolve({ scoring: {}, tiebreakers: ['diff', 'scored'], eventTypes: [], seed: 'x' }, groups, matches);
    const fifth = matches.find((match) => match.label === 'Spiel um Platz 5');
    assert.ok(fifth.homeTeam && fifth.awayTeam);
    assert.notEqual(fifth.homeTeam, fifth.awayTeam);

    const semis = matches.filter((match) => match.roundName === 'Halbfinale');
    semis.forEach((match) => Object.assign(match, { status: 'finished', homeScore: 1, awayScore: 0 }));
    resolve({ scoring: {}, tiebreakers: ['diff'], eventTypes: [], seed: 'x' }, groups, matches);
    const third = matches.find((match) => match.label === 'Spiel um Platz 3');
    assert.deepEqual([third.homeTeam, third.awayTeam], semis.map((match) => match.awayTeam));
    // The whole plan can be scheduled.
    const slots = schedule(plan.matches, { fields: ['Feld 1', 'Feld 2'], start: new Date(0) });
    assert.equal(slots.size, plan.matches.length);
  });
});

describe('ranked placement games in a plan', () => {
  it('fills the games for Platz 5 and 7 with the ranked quarter-final losers', () => {
    const teams = Array.from({ length: 16 }, (_, i) => ({ id: `t${i + 1}` }));
    const stages = [
      { id: 's1', type: 'groups', groupCount: 4, advancePerGroup: 2, advanceBest: 0 },
      { id: 's2', type: 'knockout', placements: [3, 5, 7], placementMode: 'ranked' },
    ];
    const tournament = { scoring: {}, tiebreakers: ['diff', 'scored'], eventTypes: [], seed: 'x' };
    const plan = buildPlan(stages, draw(teams, 4, { rng: seeded(3) }));
    const groups = plan.groups.map((group) => ({ ...group, id: group.name }));
    const matches = plan.matches.map((match) => ({ ...match, status: 'scheduled' }));
    const ko = matches.filter((match) => match.stage === 's2');
    assert.equal(ko.length, 10);
    const fifth = ko.find((match) => match.label === 'Spiel um Platz 5');
    assert.deepEqual(fifth.deps, ['KO-1-1', 'KO-1-2', 'KO-1-3', 'KO-1-4']);

    for (const match of matches.filter((entry) => entry.stage === 's1')) Object.assign(match, { status: 'finished', homeScore: 2, awayScore: 1 });
    resolve(tournament, groups, matches);
    const quarters = ko.filter((match) => match.roundName === 'Viertelfinale');
    quarters.forEach((match, index) => Object.assign(match, { status: 'finished', homeScore: 4, awayScore: 3 - index }));
    resolve(tournament, groups, matches);
    // The closest defeat (4:3 in the first quarter-final) is the best loser.
    assert.equal(fifth.homeTeam, quarters[0].awayTeam);
    assert.equal(fifth.awayTeam, quarters[1].awayTeam);
    const seventh = ko.find((match) => match.label === 'Spiel um Platz 7');
    assert.deepEqual([seventh.homeTeam, seventh.awayTeam], [quarters[2].awayTeam, quarters[3].awayTeam]);

    // A quarter-final that is gone has no loser: the others are still ranked.
    const rest = matches.filter((match) => match !== quarters[3]);
    for (const match of [fifth, seventh]) Object.assign(match, { homeTeam: null, awayTeam: null });
    resolve(tournament, groups, rest);
    assert.equal(fifth.homeTeam, quarters[0].awayTeam);
    assert.equal(seventh.homeTeam, quarters[2].awayTeam);
    assert.ok(seventh.awayBye);
  });
});

describe('placements of a KO stage', () => {
  const teams = Array.from({ length: 7 }, (_, i) => ({ id: `t${i + 1}` }));
  const plan = (placements, placementMode) =>
    buildPlan([{ id: 'ko', name: 'KO-Phase', type: 'knockout', placements, placementMode }], draw(teams, 0, { rng: seeded(2) }));

  it('refuses anything but a list of places', () => {
    for (const placements of [3, '3,5,7', {}, ['x'], [0], [3.5]]) assert.throws(() => plan(placements), /Liste von Plätzen/);
    assert.equal(plan(null).matches.length, 6);
  });

  it('refuses places that are not played out', () => {
    // 7 teams: the third quarter-final loser gets Platz 7 without a game, in either mode.
    assert.throws(() => plan([5, 7], 'ranked'), /nicht ausgespielt: 7/);
    assert.throws(() => plan([3, 9]), /nicht ausgespielt: 9/);
    assert.ok(plan([1, 3, 5], 'ranked').matches.some((match) => match.key === 'KO-P5'));
  });
});

describe('two group stages', () => {
  it('deals the qualified teams snake-wise and keeps teams of one group apart', () => {
    const two = crossGroups(groupStageEntrants(['Gruppe A', 'Gruppe B'], 2), 2);
    assert.deepEqual(
      two.map((group) => group.map((entry) => `${entry.rank}${entry.group.slice(-1)}`)),
      [['1A', '2B'], ['1B', '2A']]
    );
    const three = crossGroups(groupStageEntrants(['Gruppe A', 'Gruppe B', 'Gruppe C'], 2), 2);
    for (const group of three) {
      const names = group.map((entry) => entry.group);
      assert.equal(new Set(names).size, names.length, JSON.stringify(group));
    }
    assert.equal(three.flat().length, 6);
  });

  const stages = [
    { id: 's1', name: 'Vorrunde', type: 'groups', groupCount: 2, advancePerGroup: 2, advanceBest: 0 },
    { id: 's2', name: 'Zwischenrunde', type: 'groups', groupCount: 2, advancePerGroup: 1, advanceBest: 0 },
    { id: 's3', name: 'KO-Phase', type: 'knockout', placements: [3] },
  ];
  const teams = Array.from({ length: 8 }, (_, i) => ({ id: `t${i + 1}` }));
  const tournament = { scoring: {}, tiebreakers: ['diff', 'scored'], eventTypes: [], seed: 'x' };
  const setup = () => {
    const plan = buildPlan(stages, draw(teams, 2, { rng: seeded(5) }));
    const groups = plan.groups.map((group) => ({ ...group, id: group.name }));
    const matches = plan.matches.map((match) => ({ ...match, status: 'scheduled' }));
    return { plan, groups, matches };
  };
  const finish = (matches, stage) => {
    for (const match of matches.filter((entry) => entry.stage === stage)) {
      Object.assign(match, { status: 'finished', homeScore: 2, awayScore: 1 });
    }
  };

  it('plans the second stage with places as placeholders and unique names and keys', () => {
    const { plan } = setup();
    assert.deepEqual(plan.groups.map((group) => group.name), ['Gruppe A', 'Gruppe B', 'Gruppe C', 'Gruppe D']);
    assert.deepEqual(plan.groups[2].sources, [
      { type: 'group', group: 'Gruppe A', rank: 1 },
      { type: 'group', group: 'Gruppe B', rank: 2 },
    ]);
    assert.equal(new Set(plan.matches.map((match) => match.key)).size, plan.matches.length);
    const second = plan.matches.filter((match) => match.stage === 's2');
    assert.equal(second.length, 2);
    assert.ok(second.every((match) => match.deps.length === 12 && match.homeSource && !match.homeTeam));
    const ko = plan.matches.filter((match) => match.stage === 's3');
    assert.deepEqual(ko.map((match) => match.label), ['Spiel um Platz 3', 'Finale']);
    assert.deepEqual(ko[1].homeSource, { type: 'group', group: 'Gruppe C', rank: 1 });
    const slots = schedule(plan.matches, { fields: ['Feld 1', 'Feld 2'], start: new Date(0) });
    assert.equal(slots.size, plan.matches.length);
    assert.ok(Math.min(...second.map((match) => slots.get(match.key).slot)) > Math.max(...plan.matches.filter((m) => m.stage === 's1').map((m) => slots.get(m.key).slot)));
  });

  it('places the teams of the second stage once the first is decided, then the KO', () => {
    const { groups, matches } = setup();
    let result = resolve(tournament, groups, matches);
    const open = result.tables.find((table) => table.group === 'Gruppe C');
    assert.deepEqual([open.rows, open.complete, open.sources.length], [[], false, 2]);
    assert.deepEqual(result.groupUpdates, []);

    finish(matches, 's1');
    result = resolve(tournament, groups, matches);
    const winnerA = result.tables.find((table) => table.group === 'Gruppe A').rows[0].team;
    const c = result.tables.find((table) => table.group === 'Gruppe C');
    assert.equal(c.rows.length, 2);
    assert.equal(c.sources, undefined);
    assert.equal(result.groupUpdates.find((update) => update.id === 'Gruppe C').teams[0], winnerA);
    const secondStage = matches.filter((match) => match.stage === 's2');
    assert.ok(secondStage.every((match) => match.homeTeam && match.awayTeam));

    finish(matches, 's2');
    resolve(tournament, groups.map((group) => ({ ...group, teams: group.sources ? [] : group.teams })), matches);
    const final = matches.find((match) => match.label === 'Finale');
    assert.ok(final.homeTeam && final.awayTeam && final.homeTeam !== final.awayTeam);
  });

  describe('manual Zwischenrunde changes', () => {
    const ids = teams.map((team) => team.id);
    // Stage 1 decided, stage 2 not started; `final` makes the second stage one group of four.
    const decided = (final = false) => {
      const plan = buildPlan(
        final ? stages.slice(0, 2).map((stage, i) => (i ? { ...stage, groupCount: 1, name: 'Finalrunde' } : stage)) : stages,
        draw(teams, 2, { rng: seeded(5) })
      );
      const groups = plan.groups.map((group) => ({ ...group, id: group.name }));
      const matches = plan.matches.map((match) => ({ ...match, id: match.key, status: 'scheduled' }));
      finish(matches, 's1');
      const state = { groups, matches };
      state.resolve = () => {
        const result = resolve(tournament, groups, matches);
        for (const { id, teams: placed } of result.groupUpdates) groups.find((group) => group.id === id).teams = placed;
        return result;
      };
      state.apply = (changes) => {
        for (const { id, data } of changes.groups) Object.assign(groups.find((group) => group.id === id), data);
        for (const { id, data } of changes.matches) Object.assign(matches.find((match) => match.id === id), data);
        return state.resolve();
      };
      state.tables = state.resolve().tables;
      return state;
    };
    const teamsOf = (groups, name) => groups.find((group) => group.id === name).teams;
    const sidesOf = (matches, name) => matches.filter((match) => match.group === name).flatMap((match) => [match.homeTeam, match.awayTeam]);

    it('swaps places across groups, with the group and its matches, and keeps them dynamic', () => {
      const { groups, matches, apply } = decided();
      const [c, d] = [teamsOf(groups, 'Gruppe C'), teamsOf(groups, 'Gruppe D')];
      apply(swapPlaces(groups, matches, { group: 'Gruppe C', index: 0 }, { group: 'Gruppe D', index: 1 }));
      const source = groups.find((group) => group.id === 'Gruppe C').sources[0];
      assert.equal(source.type, 'group');
      assert.ok(source.replaces);
      assert.deepEqual(teamsOf(groups, 'Gruppe C'), [d[1], c[1]]);
      assert.deepEqual(teamsOf(groups, 'Gruppe D'), [d[0], c[0]]);
      assert.ok(sidesOf(matches, 'Gruppe C').includes(d[1]) && !sidesOf(matches, 'Gruppe C').includes(c[0]));
    });

    it('puts another team into a place, but not one that already plays in the stage, and not after the start', () => {
      const { groups, matches, tables, apply } = decided();
      const playing = new Set(groups.filter((group) => group.sources).flatMap((group) => group.teams));
      const outside = ids.find((team) => !playing.has(team));
      const place = { group: 'Gruppe C', index: 1 };
      assert.throws(() => setPlace(groups, matches, tables, ids, place, teamsOf(groups, 'Gruppe D')[0]), /schon/);
      assert.throws(() => setPlace(groups, matches, tables, ids, place, 'nope'), /nicht im Turnier/);
      assert.throws(() => setPlace(groups, matches, tables, ids, { group: 'Gruppe A', index: 0 }, outside), /Zwischenrunde/);
      apply(setPlace(groups, matches, tables, ids, place, outside));
      assert.equal(teamsOf(groups, 'Gruppe C')[1], outside);
      assert.ok(sidesOf(matches, 'Gruppe C').includes(outside));
      matches.find((match) => match.stage === 's2').status = 'live';
      assert.throws(() => resetPlace(groups, matches, place), /begonnen/);
    });

    it('drops a place with a Freilos: its matches are not played and the group completes without it', () => {
      const { groups, matches, tables, apply } = decided(true);
      const final = groups.find((group) => group.id === 'Finalrunde');
      const gone = final.teams[0];
      const result = apply(setPlace(groups, matches, tables, ids, { group: 'Finalrunde', index: 0 }, 'bye'));
      assert.equal(final.teams.length, 3);
      assert.ok(!final.teams.includes(gone));
      const stage2 = matches.filter((match) => match.stage === 's2');
      assert.equal(stage2.filter(settledWithoutPlay).length, 3);
      assert.equal(result.tables.find((table) => table.group === 'Finalrunde').places[0], null);
      for (const match of stage2.filter((entry) => !settledWithoutPlay(entry))) {
        Object.assign(match, { status: 'finished', homeScore: 1, awayScore: 0 });
      }
      const table = resolve(tournament, groups, matches).tables.find((entry) => entry.group === 'Finalrunde');
      assert.equal(table.complete, true);
      assert.equal(table.rows.length, 3);
      assert.throws(() => setPlace(groups, matches, tables, ids, { group: 'Finalrunde', index: 1 }, 'bye'), /begonnen/);
    });

    it('puts a team into a place only once every place of the stage is known', () => {
      const { groups, matches } = setup();
      const { tables } = resolve(tournament, groups, matches);
      assert.throws(() => setPlace(groups, matches, tables, ids, { group: 'Gruppe C', index: 1 }, ids[0]), /erst einsetzen/);
      assert.doesNotThrow(() => swapPlaces(groups, matches, { group: 'Gruppe C', index: 1 }, { group: 'Gruppe D', index: 1 }));
    });

    it('refuses a place without a whole number as index', () => {
      const { groups, matches, tables } = decided();
      for (const index of [null, '', false, '1', 0.5]) {
        assert.throws(() => setPlace(groups, matches, tables, ids, { group: 'Gruppe C', index }, 'bye'), /Ungültiger Platz/);
      }
    });

    it('makes a rank that a group lost to a Freilos a Freilos too, so the tournament still finishes', () => {
      const plan = buildPlan(
        [{ ...stages[0], advancePerGroup: 3 }, stages[1], { ...stages[2], placements: [3, 5] }],
        draw(teams, 2, { rng: seeded(5) })
      );
      const groups = plan.groups.map((group) => ({ ...group, id: group.name }));
      const matches = plan.matches.map((match) => ({ ...match, id: match.key, status: 'scheduled' }));
      const run = () => {
        const result = resolve(tournament, groups, matches);
        for (const { id, teams: placed } of result.groupUpdates) groups.find((group) => group.id === id).teams = placed;
        return result;
      };
      finish(matches, 's1');
      const { tables } = run();
      const changes = setPlace(groups, matches, tables, ids, { group: 'Gruppe C', index: 2 }, 'bye');
      for (const { id, data } of changes.groups) Object.assign(groups.find((group) => group.id === id), data);
      for (const { id, data } of changes.matches) Object.assign(matches.find((match) => match.id === id), data);
      run();
      for (const stage of ['s2', 's3']) {
        for (const match of matches.filter((entry) => entry.stage === stage && !settledWithoutPlay(entry))) {
          Object.assign(match, { status: 'finished', homeScore: 2, awayScore: 1 });
        }
        run();
      }
      const fifth = matches.find((match) => match.label === 'Spiel um Platz 5');
      assert.equal(fifth.homeTeam, null);
      assert.equal(walkover(fifth), 'away');
      assert.ok(matches.every((match) => match.status === 'finished' || settledWithoutPlay(match)));
    });

    it('keeps at least two teams in a group', () => {
      const { groups, matches, tables } = decided();
      assert.throws(() => setPlace(groups, matches, tables, ids, { group: 'Gruppe C', index: 0 }, 'bye'), /mindestens 2/);
    });

    it('resets a place and undoes the swap it was part of', () => {
      const { groups, matches, apply } = decided();
      const before = [...teamsOf(groups, 'Gruppe C'), ...teamsOf(groups, 'Gruppe D')];
      apply(swapPlaces(groups, matches, { group: 'Gruppe C', index: 0 }, { group: 'Gruppe D', index: 0 }));
      apply(resetPlace(groups, matches, { group: 'Gruppe D', index: 0 }));
      assert.ok(groups.filter((group) => group.sources).every((group) => group.sources.every((source) => !('replaces' in source))));
      assert.deepEqual([...teamsOf(groups, 'Gruppe C'), ...teamsOf(groups, 'Gruppe D')], before);
      assert.throws(() => resetPlace(groups, matches, { group: 'Gruppe C', index: 0 }), /nicht geändert/);
    });
  });

  it('supports two group stages without KO, and refuses other combinations', () => {
    const plan = buildPlan(stages.slice(0, 2).map((stage, i) => (i ? { ...stage, groupCount: 1, name: 'Finalrunde' } : stage)), draw(teams, 2, { rng: seeded(2) }));
    assert.equal(plan.groups.at(-1).name, 'Finalrunde');
    assert.equal(plan.groups.at(-1).sources.length, 4);
    assert.throws(() => buildPlan([{ id: 'k', type: 'knockout' }, { id: 'g', type: 'groups' }], []), /Unterstützt/);
  });
});

describe('Kantinenwertung', () => {
  const teams = [
    { id: 'a', name: 'Alpha' },
    { id: 'b', name: 'Beta' },
    { id: 'c', name: 'Gamma' },
    { id: 'd', name: 'Delta' },
  ];
  const bookings = [
    { team: 'a', quantity: 3, price: '3.50' },
    { team: 'b', quantity: 2, price: 4.2 },
    { team: 'b', quantity: 1, price: 2.1 },
    { team: 'c', quantity: 1, price: 10.5 },
    { team: 'x', quantity: 9, price: 1 },
  ];

  it('ranks the teams by total, then by drinks, and shares ranks on a tie', () => {
    const table = canteenTable(teams, bookings);
    assert.deepEqual(table, [
      { team: 'a', total: 10.5, drinks: 3, rank: 1 },
      { team: 'b', total: 10.5, drinks: 3, rank: 1 },
      { team: 'c', total: 10.5, drinks: 1, rank: 3 },
      { team: 'd', total: 0, drinks: 0, rank: 4 },
    ]);
  });

  it('shows amounts only when the tournament allows it', () => {
    const table = canteenTable(teams, bookings);
    assert.deepEqual(publicCanteen(table, 'amounts').rows[0], { team: 'a', rank: 1, total: 10.5, drinks: 3 });
    assert.deepEqual(publicCanteen(table, 'ranking').rows[2], { team: 'c', rank: 3 });
    const bars = publicCanteen(table, 'bars').rows;
    assert.deepEqual(bars.map((row) => row.share), [1, 1, 1, 0]);
    assert.ok(bars.every((row) => !('total' in row) && !('drinks' in row)));
    assert.deepEqual(publicCanteen(canteenTable(teams, []), 'bars').rows.map((row) => row.share), [0, 0, 0, 0]);
  });
});

