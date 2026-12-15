'use strict';

/**
 * Fills in the teams of matches with placeholders once their sources are decided: a group is complete, all groups
 * of the stage are complete (best thirds), or the referenced match has a winner. The same goes for the groups of
 * a second group stage, whose places (`sources`) become their teams once the first stage is decided. Matches that
 * are live or finished are never changed; for the others the teams follow their sources, so a corrected result
 * upstream also corrects (or clears) the teams downstream.
 */

const { decidedTeam, rankBest, rankTeams } = require('./standings');

/**
 * tournament: { scoring, tiebreakers, eventTypes, seed }
 * groups: [{ id, name, stage, teams: [id], sources: [source] | null }]
 * matches: [{ key, stage, group, homeTeam, awayTeam, homeSource, awaySource, status, … }]
 * Returns the group tables ({ group, stage, complete, rows, sources (while the places are open) }), the match
 * updates [{ key, homeTeam, awayTeam }] and the group updates [{ id, teams }].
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

  const teamOf = (source, match) => {
    if (!source) return null;
    switch (source.type) {
      case 'team':
        return source.team;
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
      default:
        return null;
    }
  };

  // The first group stage, then the groups whose teams come from it.
  const groupUpdates = [];
  for (const group of [...groups.filter((entry) => !entry.sources), ...groups.filter((entry) => entry.sources)]) {
    const groupMatches = matches.filter((match) => match.group === group.id);
    let teams = group.teams;
    if (group.sources) {
      const placed = group.sources.map((source) => teamOf(source, null));
      teams = placed.every(Boolean) ? placed : [];
      if (teams.join() !== group.teams.join()) groupUpdates.push({ id: group.id, teams });
    }
    tables.set(group.name, {
      group: group.name,
      stage: group.stage,
      complete: teams.length > 0 && groupMatches.length > 0 && groupMatches.every((match) => match.status === 'finished'),
      rows: rankTeams(teams, groupMatches, options),
      ...(group.sources && !teams.length ? { sources: group.sources } : {}),
    });
  }

  const updates = [];
  // Matches are in play order, so a match's sources are resolved before the match itself.
  for (const match of matches) {
    if (!match.homeSource && !match.awaySource) continue;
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
