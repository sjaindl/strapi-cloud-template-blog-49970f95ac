'use strict';

/**
 * Turns the confirmed draw into groups and matches: round robin in every group of a group stage, then the KO
 * bracket (from the group places, or from the draw order for a KO-only tournament), all in play order with
 * their dependencies for the schedule. Supported: a group stage (one group = league), a KO stage, a group stage
 * followed by a KO stage, and two group stages (optionally followed by a KO stage). The groups of the second
 * group stage are filled from the places of the first (`sources`, a fixed cross-over); their matches have those
 * places as placeholders until the first stage is decided.
 */

const { crossGroups, groupName, groupRankBlocks, groupStageEntrants, knockout, roundRobin } = require('./structure');
const { matchKeys } = require('./sources');

const SUPPORTED = ['groups', 'knockout', 'groups,knockout', 'groups,groups', 'groups,groups,knockout'];

/** The placement games of a KO stage (a JSON field in the admin): a list of places, e.g. [3, 5, 7] (1 = the final). */
function placementsOf(stage) {
  const places = stage.placements ?? [];
  if (!Array.isArray(places) || !places.every((place) => Number.isInteger(place) && place >= 1)) {
    throw new Error(`„Ausgespielte Plätze“ von „${stage.name ?? 'der KO-Phase'}“ muss eine Liste von Plätzen sein, z. B. [3, 5, 7].`);
  }
  return places;
}

/**
 * stages: [{ id, name, type: 'groups' | 'knockout', groupCount, doubleRoundRobin, advancePerGroup, advanceBest,
 *   placements (placement games of a KO stage, e.g. [3, 5, 7]), placementMode: 'bracket' | 'ranked' }]
 * sequence: the draw [{ team, group }]
 * Returns { groups: [{ stage, name, teams, sources, drawOrder }], matches: [{ key, stage, group (name), round,
 * slot, roundName, label, place, homeTeam, awayTeam, homeSource, awaySource, deps }] }.
 */
function buildPlan(stages, sequence) {
  if (!stages.length) throw new Error('Das Turnier hat keine Stufen.');
  if (!SUPPORTED.includes(stages.map((stage) => stage.type).join(','))) {
    throw new Error('Unterstützt: Gruppenphase, KO-Phase, Gruppenphase mit KO-Phase und zwei Gruppenphasen (mit oder ohne KO-Phase).');
  }

  const groups = [];
  const matches = [];
  let previous = null;

  for (const stage of stages) {
    if (stage.type === 'groups') {
      // Letters go on across the stages (A, B, then C, D), so group names and match keys stay unique.
      const offset = groups.length;
      let places = null;
      let stageDeps = [];
      if (previous) {
        const previousGroups = groups.filter((group) => group.stage === previous.id);
        const entrants = groupStageEntrants(
          previousGroups.map((group) => group.name),
          previous.advancePerGroup || 1,
          previous.advanceBest || 0,
          previous.id
        );
        if (entrants.length < 2) throw new Error(`Für „${stage.name ?? 'die Zwischenrunde'}“ braucht es mindestens 2 Teams.`);
        places = crossGroups(entrants, Math.max(1, stage.groupCount || 1));
        stageDeps = matches.filter((match) => match.stage === previous.id).map((match) => match.key);
      }
      const count = places ? places.length : Math.max(1, stage.groupCount || 1);
      for (let index = 0; index < count; index++) {
        const single = count === 1;
        const name = !single ? groupName(offset + index) : previous ? stage.name || 'Finalrunde' : 'Tabelle';
        groups.push(
          places
            ? { stage: stage.id, name, index: offset + index, teams: [], sources: places[index] }
            : {
                stage: stage.id,
                name,
                index: offset + index,
                teams: sequence.filter((entry) => (entry.group ?? 0) === index).map((entry) => entry.team),
                sources: null,
              }
        );
      }
      const stageGroups = groups.filter((group) => group.stage === stage.id);
      // Pairings by position: teams of the first stage, places ("1. Gruppe A") of the second.
      const rounds = stageGroups.map((group) =>
        roundRobin((group.sources ?? group.teams).map((_, position) => position), { double: stage.doubleRoundRobin })
      );
      const roundCount = Math.max(...rounds.map((list) => list.length));
      for (let round = 0; round < roundCount; round++) {
        stageGroups.forEach((group, g) => {
          (rounds[g][round] ?? []).forEach(([home, away], i) => {
            matches.push({
              key: `G-${String.fromCharCode(65 + group.index)}-${round + 1}-${i + 1}`,
              stage: stage.id,
              group: group.name,
              round: round + 1,
              slot: i + 1,
              roundName: `${round + 1}. Runde`,
              label: group.name,
              homeTeam: group.sources ? null : group.teams[home],
              awayTeam: group.sources ? null : group.teams[away],
              homeSource: group.sources ? group.sources[home] : null,
              awaySource: group.sources ? group.sources[away] : null,
              deps: stageDeps,
            });
          });
        });
      }
    } else {
      let entrants;
      let stageDeps = [];
      let blocks = [];
      if (previous?.type === 'groups') {
        const previousGroups = groups.filter((group) => group.stage === previous.id);
        const names = previousGroups.map((group) => group.name);
        entrants = groupStageEntrants(names, previous.advancePerGroup || 1, previous.advanceBest || 0, previous.id);
        // The teams that are out after the groups play for the places below the KO teams, by group rank.
        blocks = groupRankBlocks(previousGroups, previous.advancePerGroup || 1, previous.advanceBest || 0, entrants.length);
        stageDeps = matches.filter((match) => match.stage === previous.id).map((match) => match.key);
      } else {
        entrants = sequence.map((entry) => ({ type: 'team', team: entry.team }));
      }
      if (entrants.length < 2) throw new Error('Für die KO-Phase braucht es mindestens 2 Teams.');
      const places = placementsOf(stage);
      const games = knockout(entrants, { places, mode: stage.placementMode ?? 'bracket', prefix: 'KO', blocks });
      // A place without a game of its own: beyond the field, or the last place of a block that is decided without one.
      const unplayed = places.filter((place) => place > 1 && !games.some((match) => match.key === `KO-P${place}`));
      if (unplayed.length) throw new Error(`Diese Plätze werden nicht ausgespielt: ${unplayed.join(', ')}.`);
      for (const match of games) {
        const own = [match.homeSource, match.awaySource].flatMap(matchKeys);
        const fromGroups = [match.homeSource, match.awaySource].some((source) => source.type === 'group' || source.type === 'best');
        matches.push({
          ...match,
          stage: stage.id,
          group: null,
          homeTeam: match.homeSource.type === 'team' ? match.homeSource.team : null,
          awayTeam: match.awaySource.type === 'team' ? match.awaySource.team : null,
          deps: [...new Set([...own, ...(fromGroups ? stageDeps : [])])],
        });
      }
    }
    previous = stage;
  }

  return { groups: groups.map(({ index, ...group }) => ({ ...group, drawOrder: index })), matches };
}

module.exports = { buildPlan };
