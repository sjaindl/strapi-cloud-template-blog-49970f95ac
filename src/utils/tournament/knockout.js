'use strict';

/**
 * Manual changes to the KO stage after the draw (a team withdraws, goes home, …): swap two slots of a round, put
 * another team into a slot, give a slot a Freilos, or reset it. A slot's team always follows its source (see
 * advance.js), so the changes are made to the sources; the planned source stays in `replaces` until the slot is
 * reset. Pure functions on the engine matches; they return the source changes per match.
 *
 * slot: { match: documentId, side: 'home' | 'away' }
 */

const { manual, matchKeys, original, sameSource, placed } = require('./sources');
const { isBye } = require('./standings');

const SIDES = ['home', 'away'];

const sourceOf = (match, side) => match[`${side}Source`] ?? null;

function slotOf(matches, slot) {
  if (!slot || !SIDES.includes(slot.side)) throw new Error('Ungültiger Platz.');
  const match = matches.find((entry) => entry.id === slot.match);
  if (!match) throw new Error('Spiel nicht gefunden.');
  if (match.group) throw new Error('Nur Spiele der KO-Runde lassen sich so ändern.');
  if (match.status !== 'scheduled') throw new Error('Das Spiel läuft schon oder ist beendet.');
  // A walkover is never played; it stays open until the match its teams go on to has started.
  const feeds = (source) => matchKeys(source).includes(match.key);
  const next = matches.some(
    (entry) =>
      entry.status !== 'scheduled' &&
      SIDES.some((side) => feeds(sourceOf(entry, side)) || feeds(sourceOf(entry, side)?.replaces))
  );
  if (next) throw new Error('Das folgende Spiel läuft schon oder ist beendet.');
  return { match, side: slot.side };
}

/**
 * Same stage and round, and both in the main bracket or both placement games. All placement games of a round
 * count as one round on purpose, whatever their block: the admin can move teams between e.g. "Spiel um Platz 5"
 * and "Spiel um Platz 7" after the quarter-finals, or between "Platzierung 5–8" and the group thirds' "Platzierung
 * 9–12". Swaps, setting a team and resetting a slot all work on that round, so a team set into a placement game
 * waits until every placement slot of the round is known and is not taken in any of them.
 */
const sameRound = (a, b) => a.stage === b.stage && a.round === b.round && (a.place == null) === (b.place == null);

/** Collects the new sources per match id and checks that no match gets a Freilos on both sides. */
function changes(edits) {
  const byMatch = new Map();
  for (const { match, side, source } of edits) {
    const entry = byMatch.get(match.id) ?? { match, data: {} };
    entry.data[`${side}Source`] = source;
    byMatch.set(match.id, entry);
  }
  for (const { match, data } of byMatch.values()) {
    const home = data.homeSource !== undefined ? data.homeSource : match.homeSource;
    const away = data.awaySource !== undefined ? data.awaySource : match.awaySource;
    if (home?.type === 'bye' && away?.type === 'bye') throw new Error('Ein Spiel kann nicht auf beiden Seiten ein Freilos haben.');
  }
  return [...byMatch.values()].map(({ match, data }) => ({ id: match.id, data }));
}

/** Swaps two slots of the same round (main bracket, or placement games among each other, see `sameRound`). */
function swapSlots(matches, a, b) {
  const first = slotOf(matches, a);
  const second = slotOf(matches, b);
  if (first.match === second.match && first.side === second.side) throw new Error('Wähle zwei verschiedene Plätze.');
  if (!sameRound(first.match, second.match)) throw new Error('Tauschen geht nur innerhalb einer Runde.');
  const firstSource = sourceOf(first.match, first.side);
  const secondSource = sourceOf(second.match, second.side);
  return changes([
    { ...first, source: placed(secondSource, original(firstSource)) },
    { ...second, source: placed(firstSource, original(secondSource)) },
  ]);
}

/** Team id a slot holds or will hold for sure (a team source), otherwise null. */
const teamIn = (match, side) => match[`${side}Team`] ?? (sourceOf(match, side)?.type === 'team' ? sourceOf(match, side).team : null);

/** Puts a team (documentId) or a Freilos (`'bye'`) into a slot. */
function setSlot(matches, teams, slot, team) {
  const target = slotOf(matches, slot);
  const current = sourceOf(target.match, target.side);
  if (team === 'bye') return changes([{ ...target, source: placed({ type: 'bye' }, original(current)) }]);
  if (!teams.includes(team)) throw new Error('Team nicht im Turnier.');
  // Only once the round is known, so the team cannot turn up in another slot later.
  const open = matches.some(
    (match) =>
      !match.group &&
      sameRound(match, target.match) &&
      SIDES.some((side) => !(match === target.match && side === target.side) && !teamIn(match, side) && !isBye(match, side))
  );
  if (open) throw new Error('Ein Team lässt sich erst einsetzen, wenn alle Plätze der Runde feststehen.');
  const taken = matches.some(
    (match) =>
      !match.group &&
      sameRound(match, target.match) &&
      SIDES.some((side) => !(match === target.match && side === target.side) && teamIn(match, side) === team)
  );
  if (taken) throw new Error('Das Team spielt in dieser Runde schon.');
  return changes([{ ...target, source: placed({ type: 'team', team }, original(current)) }]);
}

/**
 * Gives a slot its planned source back. If a slot of the same round holds that source (after a swap), it gets
 * this slot's current source, so the swap is undone and no team plays twice.
 */
function resetSlot(matches, slot) {
  const target = slotOf(matches, slot);
  const current = sourceOf(target.match, target.side);
  if (!manual(current)) throw new Error('Der Platz wurde nicht geändert.');
  const planned = original(current);
  const edits = [{ ...target, source: planned }];
  for (const match of matches) {
    if (match.group || match.status !== 'scheduled' || !sameRound(match, target.match)) continue;
    for (const side of SIDES) {
      if (match === target.match && side === target.side) continue;
      const source = sourceOf(match, side);
      if (manual(source) && sameSource(source, planned)) {
        edits.push({ match, side, source: placed(current, original(source)) });
        return changes(edits);
      }
    }
  }
  return changes(edits);
}

module.exports = { swapSlots, setSlot, resetSlot };
