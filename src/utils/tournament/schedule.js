'use strict';

/**
 * Time slots and fields for the matches of a tournament. Matches are placed in the given order into slots of
 * `matchMinutes + halftimeMinutes + breakMinutes` with one match per field; a longer match (`duration`) keeps
 * its field and teams for as many slots as it needs. A team never plays twice at once and, where possible,
 * gets a slot off between two matches. A match is only placed after every match listed in its `deps` has
 * ended (e.g. a quarter-final after the whole group stage).
 *
 * match: { key, homeTeam, awayTeam, deps: [key], duration? } — unknown teams (KO placeholders) never conflict.
 */

const { settledWithoutPlay } = require('./standings');

/** UTC Date of a local date and time in Europe/Vienna ("2027-01-16", "09:30"). */
function viennaTime(date, time = '09:00') {
  const [hours, minutes] = String(time).split(':').map(Number);
  const guess = new Date(`${String(date).slice(0, 10)}T${String(hours).padStart(2, '0')}:${String(minutes || 0).padStart(2, '0')}:00Z`);
  const local = new Date(guess.toLocaleString('en-US', { timeZone: 'Europe/Vienna' }));
  const utc = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }));
  return new Date(guess.getTime() - (local.getTime() - utc.getTime()));
}

function schedule(matches, { fields = ['Feld 1'], start, matchMinutes = 10, halftimeMinutes = 0, breakMinutes = 2 }) {
  const fieldNames = fields.length ? fields : ['Feld 1'];
  // A slot fits one match of the default length; a longer one (`duration`, e.g. the final) takes several.
  const step = matchMinutes + halftimeMinutes + breakMinutes;
  const spanOf = (match) => Math.max(1, Math.ceil(((match.duration ?? matchMinutes) + halftimeMinutes + breakMinutes) / step));
  const slotOf = new Map();
  const fieldOf = new Map();
  /** First slot after a match. */
  const endOf = new Map();
  const fieldFree = fieldNames.map(() => 0);
  const teamFree = new Map();
  const remaining = [...matches];
  const teamsOf = (match) => [match.homeTeam, match.awayTeam].filter(Boolean);

  for (let slot = 0; remaining.length; slot++) {
    const ready = (match) => (match.deps ?? []).every((key) => endOf.has(key) && endOf.get(key) <= slot);
    const freeFields = fieldNames.map((_, index) => index).filter((index) => fieldFree[index] <= slot);
    const busy = new Set([...teamFree].filter(([, free]) => free > slot).map(([team]) => team));
    const chosen = [];
    for (const rested of [true, false]) {
      for (const match of remaining) {
        if (chosen.length === freeFields.length) break;
        const teams = teamsOf(match);
        if (chosen.includes(match) || !ready(match) || teams.some((team) => busy.has(team))) continue;
        // Teams that played in the slot before get a slot off where possible.
        if (rested && teams.some((team) => teamFree.get(team) === slot)) continue;
        chosen.push(match);
        teams.forEach((team) => busy.add(team));
      }
    }
    if (!chosen.length && fieldFree.every((free) => free <= slot)) {
      throw new Error(`Spielplan: ${remaining.length} Spiele lassen sich nicht einplanen (Abhängigkeiten prüfen).`);
    }
    chosen.forEach((match, index) => {
      const end = slot + spanOf(match);
      slotOf.set(match.key, slot);
      fieldOf.set(match.key, freeFields[index]);
      endOf.set(match.key, end);
      fieldFree[freeFields[index]] = end;
      teamsOf(match).forEach((team) => teamFree.set(team, end));
      remaining.splice(remaining.indexOf(match), 1);
    });
  }

  const result = new Map();
  for (const match of matches) {
    const slot = slotOf.get(match.key);
    result.set(match.key, {
      scheduledAt: new Date(start.getTime() + slot * step * 60 * 1000).toISOString(),
      field: fieldNames[fieldOf.get(match.key)],
      slot,
    });
  }
  return result;
}

/** "09:30" in Europe/Vienna. */
const viennaClock = (iso) =>
  new Intl.DateTimeFormat('de-AT', { timeZone: 'Europe/Vienna', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

/**
 * Checks swapping the times and fields of two matches (keys `a` and `b`) and returns why it can't be done, or null.
 * Only conflicts of the two swapped matches count: a team playing twice at once, a field taken twice, a match
 * before a match it depends on (`deps`) has ended or after one that depends on it has begun. Finished matches and
 * those settled without play (Freilos) take no field or team any more. A match lasts its `duration` (else
 * `matchMinutes`) plus the half-time break and the break after it, rounded up to whole slots like in `schedule()`.
 * `matchName(match)` and `teamName(team)` name them in the message.
 */
function checkSwap(matches, a, b, { matchMinutes = 10, halftimeMinutes = 0, breakMinutes = 2, matchName = (match) => match.key, teamName = (team) => team } = {}) {
  const first = matches.find((match) => match.key === a);
  const second = matches.find((match) => match.key === b);
  if (!first || !second || first === second) return 'Spiel nicht gefunden.';
  if (!first.scheduledAt || !second.scheduledAt) return 'Nur Spiele mit Uhrzeit lassen sich tauschen.';
  const swapped = matches.map((match) =>
    match === first ? { ...match, scheduledAt: second.scheduledAt, field: second.field } : match === second ? { ...match, scheduledAt: first.scheduledAt, field: first.field } : match
  );
  const timed = swapped.filter((match) => match.scheduledAt && match.status !== 'finished' && !settledWithoutPlay(match));
  const step = matchMinutes + halftimeMinutes + breakMinutes;
  const startOf = (match) => new Date(match.scheduledAt).getTime();
  const endOf = (match) => startOf(match) + Math.max(1, Math.ceil(((match.duration ?? matchMinutes) + halftimeMinutes + breakMinutes) / step)) * step * 60 * 1000;
  const overlap = (x, y) => startOf(x) < endOf(y) && startOf(y) < endOf(x);
  const byKey = new Map(timed.map((match) => [match.key, match]));

  for (const moved of timed.filter((match) => match.key === a || match.key === b)) {
    for (const other of timed) {
      if (other.key === moved.key || !overlap(moved, other)) continue;
      const team = [moved.homeTeam, moved.awayTeam].find((entry) => entry && [other.homeTeam, other.awayTeam].includes(entry));
      if (team) return `${teamName(team)} spielt um ${viennaClock(other.scheduledAt)} schon (${matchName(other)}).`;
      // From the later of the two starts on, both want the field.
      const taken = Math.max(startOf(moved), startOf(other));
      if (moved.field && moved.field === other.field) return `${moved.field} ist um ${viennaClock(taken)} noch belegt (${matchName(other)}).`;
    }
    for (const dep of (moved.deps ?? []).map((key) => byKey.get(key)).filter(Boolean)) {
      if (startOf(moved) < endOf(dep)) return `${matchName(moved)} kann erst nach ${matchName(dep)} stattfinden.`;
    }
    for (const later of timed.filter((match) => (match.deps ?? []).includes(moved.key))) {
      if (startOf(later) < endOf(moved)) return `${matchName(later)} kann erst nach ${matchName(moved)} stattfinden.`;
    }
  }
  return null;
}

module.exports = { schedule, checkSwap, viennaTime };
