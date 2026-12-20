'use strict';

/**
 * Manual changes to the places of a second group stage ("Zwischenrunde") before it starts: swap two places, put
 * another team into a place, give a place a Freilos (the group plays without it) or reset it. A place is a source
 * in `group.sources`; the group's matches carry the same source per position, so both change together. The
 * planned source stays in `replaces` (see sources.js). Pure functions on the engine groups and matches.
 *
 * place: { group: documentId, index }
 */

const { manual, original, canonical, sameSource, placed } = require('./sources');

const MIN_PLACES = 2;

function placeOf(groups, matches, place) {
  const group = groups.find((entry) => entry.id === place?.group);
  if (!group) throw new Error('Gruppe nicht gefunden.');
  if (!group.sources) throw new Error('Nur die Plätze einer Zwischenrunde lassen sich so ändern.');
  const index = place.index;
  if (!Number.isInteger(index) || index < 0 || index >= group.sources.length) throw new Error('Ungültiger Platz.');
  if (matches.some((match) => match.stage === group.stage && match.status !== 'scheduled')) {
    throw new Error('Die Zwischenrunde hat schon begonnen.');
  }
  return { group, index };
}

/**
 * The updates for the new sources per place: the groups' `sources` and every match side that holds the old
 * source. A place's source is unique in its group (with `replaces`), so a match side is found by its exact source.
 */
function changes(groups, matches, edits) {
  const byGroup = new Map();
  for (const { group, index, source } of edits) {
    const entry = byGroup.get(group.id) ?? { group, sources: [...group.sources], swaps: [] };
    entry.swaps.push({ from: canonical(group.sources[index]), to: source });
    entry.sources[index] = source;
    byGroup.set(group.id, entry);
  }
  const matchUpdates = [];
  for (const { group, sources, swaps } of byGroup.values()) {
    if (sources.filter((source) => source?.type !== 'bye').length < MIN_PLACES) {
      throw new Error(`${group.name} braucht mindestens ${MIN_PLACES} Teams.`);
    }
    for (const match of matches.filter((entry) => entry.group === group.id)) {
      const data = {};
      for (const side of ['home', 'away']) {
        const swap = swaps.find((entry) => entry.from === canonical(match[`${side}Source`]));
        if (swap) data[`${side}Source`] = swap.to;
      }
      if (Object.keys(data).length) matchUpdates.push({ id: match.id, data });
    }
  }
  return {
    groups: [...byGroup.values()].map(({ group, sources }) => ({ id: group.id, data: { sources } })),
    matches: matchUpdates,
  };
}

/** Swaps two places of the same stage (also within one group). */
function swapPlaces(groups, matches, a, b) {
  const first = placeOf(groups, matches, a);
  const second = placeOf(groups, matches, b);
  if (first.group === second.group && first.index === second.index) throw new Error('Wähle zwei verschiedene Plätze.');
  if (first.group.stage !== second.group.stage) throw new Error('Tauschen geht nur innerhalb einer Runde.');
  const firstSource = first.group.sources[first.index];
  const secondSource = second.group.sources[second.index];
  return changes(groups, matches, [
    { ...first, source: placed(secondSource, original(firstSource)) },
    { ...second, source: placed(firstSource, original(secondSource)) },
  ]);
}

/**
 * Puts a team (documentId) or a Freilos (`'bye'`) into a place, once every other place of the stage is known.
 * `tables` are the group tables of `resolve()`, whose `places` and `byes` tell what each place holds so far.
 */
function setPlace(groups, matches, tables, teams, place, team) {
  const target = placeOf(groups, matches, place);
  const current = target.group.sources[target.index];
  if (team === 'bye') return changes(groups, matches, [{ ...target, source: placed({ type: 'bye' }, original(current)) }]);
  if (!teams.includes(team)) throw new Error('Team nicht im Turnier.');
  const others = groups
    .filter((group) => group.stage === target.group.stage)
    .flatMap((group) => {
      const table = tables.find((entry) => entry.group === group.name);
      return group.sources
        .map((source, index) => ({
          team: source?.type === 'team' ? source.team : (table?.places?.[index] ?? null),
          bye: source?.type === 'bye' || Boolean(table?.byes?.[index]),
          target: group === target.group && index === target.index,
        }))
        .filter((entry) => !entry.target);
    });
  if (others.some((entry) => !entry.team && !entry.bye)) {
    throw new Error('Ein Team lässt sich erst einsetzen, wenn alle Plätze der Runde feststehen.');
  }
  const taken = others.some((entry) => entry.team === team);
  if (taken) throw new Error('Das Team spielt in dieser Runde schon.');
  return changes(groups, matches, [{ ...target, source: placed({ type: 'team', team }, original(current)) }]);
}

/**
 * Gives a place its planned source back. If another place of the stage holds that source (after a swap), it gets
 * this place's current source, so the swap is undone.
 */
function resetPlace(groups, matches, place) {
  const target = placeOf(groups, matches, place);
  const current = target.group.sources[target.index];
  if (!manual(current)) throw new Error('Der Platz wurde nicht geändert.');
  const planned = original(current);
  const edits = [{ ...target, source: planned }];
  for (const group of groups) {
    if (group.stage !== target.group.stage || !group.sources) continue;
    const index = group.sources.findIndex(
      (source, i) => !(group === target.group && i === target.index) && manual(source) && sameSource(source, planned)
    );
    if (index >= 0) {
      edits.push({ group, index, source: placed(current, original(group.sources[index])) });
      break;
    }
  }
  return changes(groups, matches, edits);
}

module.exports = { swapPlaces, setPlace, resetPlace };
