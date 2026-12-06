'use strict';

/** Unit tests of the Turnierplaner engine (src/utils/tournament). Run with `npm test`. */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { outcome, rankTeams, rankBest, computeStats } = require('../src/utils/tournament/standings');
const { draw, roundRobin, knockout, groupStageEntrants, sourceLabel, bracketOrder } = require('../src/utils/tournament/structure');
const { schedule, viennaTime } = require('../src/utils/tournament/schedule');
const { buildPlan } = require('../src/utils/tournament/plan');
const { resolve } = require('../src/utils/tournament/advance');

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

describe('knockout', () => {
  const teams = (n) => Array.from({ length: n }, (_, i) => ({ type: 'team', team: `t${i + 1}` }));

  it('builds a full bracket with a third-place match', () => {
    const matches = knockout(teams(8), { thirdPlace: true });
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

  it('converts Vienna local time to UTC (winter and summer time)', () => {
    assert.equal(viennaTime('2027-01-16', '09:30').toISOString(), '2027-01-16T08:30:00.000Z');
    assert.equal(viennaTime('2027-07-10', '10:00').toISOString(), '2027-07-10T08:00:00.000Z');
  });
});

describe('plan and advancement', () => {
  const teams = Array.from({ length: 12 }, (_, i) => ({ id: `t${i + 1}`, pot: Math.floor(i / 3) + 1 }));
  const stages = [
    { id: 's1', type: 'groups', groupCount: 3, advancePerGroup: 2, advanceBest: 2 },
    { id: 's2', type: 'knockout', thirdPlace: true },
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
