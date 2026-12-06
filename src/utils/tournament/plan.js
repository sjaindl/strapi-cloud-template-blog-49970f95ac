'use strict';

/**
 * Turns the confirmed draw into groups and matches: round robin in every group of a group stage, then the KO
 * bracket (from the group places, or from the draw order for a KO-only tournament), all in play order with
 * their dependencies for the schedule. Supported: one group stage (one group = league), a KO stage, or a
 * group stage followed by a KO stage.
 */

const { groupName, groupStageEntrants, knockout, roundRobin } = require('./structure');

/**
 * stages: [{ id, type: 'groups' | 'knockout', groupCount, doubleRoundRobin, advancePerGroup, advanceBest, thirdPlace }]
 * sequence: the draw [{ team, group }]
 * Returns { groups: [{ stage, name, teams, drawOrder }], matches: [{ key, stage, group (name), round, slot,
 * roundName, label, homeTeam, awayTeam, homeSource, awaySource, deps }] }.
 */
function buildPlan(stages, sequence) {
  if (!stages.length) throw new Error('Das Turnier hat keine Stufen.');
  if (stages.length > 2 || stages.slice(1).some((stage) => stage.type !== 'knockout')) {
    throw new Error('Unterstützt: Gruppenphase, KO-Phase oder Gruppenphase mit anschließender KO-Phase.');
  }

  const groups = [];
  const matches = [];
  let previous = null;

  for (const stage of stages) {
    if (stage.type === 'groups') {
      const count = Math.max(1, stage.groupCount || 1);
      for (let index = 0; index < count; index++) {
        const teams = sequence.filter((entry) => (entry.group ?? 0) === index).map((entry) => entry.team);
        groups.push({ stage: stage.id, name: count === 1 ? 'Tabelle' : groupName(index), index, teams });
      }
      const stageGroups = groups.filter((group) => group.stage === stage.id);
      const rounds = stageGroups.map((group) => roundRobin(group.teams, { double: stage.doubleRoundRobin }));
      const roundCount = Math.max(...rounds.map((list) => list.length));
      for (let round = 0; round < roundCount; round++) {
        stageGroups.forEach((group, g) => {
          (rounds[g][round] ?? []).forEach(([homeTeam, awayTeam], i) => {
            matches.push({
              key: `G-${String.fromCharCode(65 + group.index)}-${round + 1}-${i + 1}`,
              stage: stage.id,
              group: group.name,
              round: round + 1,
              slot: i + 1,
              roundName: `${round + 1}. Runde`,
              label: group.name,
              homeTeam,
              awayTeam,
              homeSource: null,
              awaySource: null,
              deps: [],
            });
          });
        });
      }
    } else {
      let entrants;
      let stageDeps = [];
      if (previous?.type === 'groups') {
        const names = groups.filter((group) => group.stage === previous.id).map((group) => group.name);
        entrants = groupStageEntrants(names, previous.advancePerGroup || 1, previous.advanceBest || 0);
        stageDeps = matches.filter((match) => match.stage === previous.id).map((match) => match.key);
      } else {
        entrants = sequence.map((entry) => ({ type: 'team', team: entry.team }));
      }
      if (entrants.length < 2) throw new Error('Für die KO-Phase braucht es mindestens 2 Teams.');
      for (const match of knockout(entrants, { thirdPlace: stage.thirdPlace, prefix: 'KO' })) {
        const own = [match.homeSource, match.awaySource].filter((source) => source.type === 'winner' || source.type === 'loser').map((source) => source.key);
        const fromGroups = [match.homeSource, match.awaySource].some((source) => source.type === 'group' || source.type === 'best');
        matches.push({
          ...match,
          stage: stage.id,
          group: null,
          homeTeam: match.homeSource.type === 'team' ? match.homeSource.team : null,
          awayTeam: match.awaySource.type === 'team' ? match.awaySource.team : null,
          deps: [...own, ...(fromGroups ? stageDeps : [])],
        });
      }
    }
    previous = stage;
  }

  return { groups: groups.map(({ index, ...group }) => ({ ...group, drawOrder: index })), matches };
}

module.exports = { buildPlan };
