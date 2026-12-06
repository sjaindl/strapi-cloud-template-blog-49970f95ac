'use strict';

/**
 * Fills in the teams of KO matches once their sources are decided: a group is complete, all groups of the
 * stage are complete (best thirds), or the referenced match has a winner. Matches that are live or finished
 * are never changed; for the others the teams follow their sources, so a corrected result upstream also
 * corrects (or clears) the teams downstream.
 */

const { decidedTeam, rankBest, rankTeams } = require('./standings');

/**
 * tournament: { scoring, tiebreakers, eventTypes, seed }
 * groups: [{ id, name, stage, teams: [id] }]
 * matches: [{ key, stage, group, homeTeam, awayTeam, homeSource, awaySource, status, … }]
 * Returns the group tables and the updates [{ key, homeTeam, awayTeam }].
 */
function resolve(tournament, groups, matches) {
  const options = { scoring: tournament.scoring, tiebreakers: tournament.tiebreakers, eventTypes: tournament.eventTypes, seed: tournament.seed };
  const byKey = new Map(matches.map((match) => [match.key, match]));

  const tables = new Map();
  for (const group of groups) {
    const groupMatches = matches.filter((match) => match.group === group.id);
    tables.set(group.name, {
      group: group.name,
      stage: group.stage,
      complete: groupMatches.length > 0 && groupMatches.every((match) => match.status === 'finished'),
      rows: rankTeams(group.teams, groupMatches, options),
    });
  }
  const stageGroups = (stage) => [...tables.values()].filter((table) => table.stage === stage);
  // A "best" source refers to the group stage before the KO stage: the one whose groups the other sources name.
  const groupStageOf = (match) => {
    const named = [match.homeSource, match.awaySource].find((source) => source?.type === 'group');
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
        const stage = groupStageOf(match);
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
  return { tables: [...tables.values()], updates };
}

module.exports = { resolve };
