'use strict';

/**
 * Time slots and fields for the matches of a tournament. Matches are placed in the given order into slots of
 * `matchMinutes + breakMinutes` with one match per field; a team never plays twice in a slot and, where
 * possible, gets a slot off between two matches. A match is only placed after every match listed in its
 * `deps` (e.g. a quarter-final after the whole group stage).
 *
 * match: { key, homeTeam, awayTeam, deps: [key] } — unknown teams (KO placeholders) never conflict.
 */

/** UTC Date of a local date and time in Europe/Vienna ("2027-01-16", "09:30"). */
function viennaTime(date, time = '09:00') {
  const [hours, minutes] = String(time).split(':').map(Number);
  const guess = new Date(`${String(date).slice(0, 10)}T${String(hours).padStart(2, '0')}:${String(minutes || 0).padStart(2, '0')}:00Z`);
  const local = new Date(guess.toLocaleString('en-US', { timeZone: 'Europe/Vienna' }));
  const utc = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }));
  return new Date(guess.getTime() - (local.getTime() - utc.getTime()));
}

function schedule(matches, { fields = ['Feld 1'], start, matchMinutes = 10, breakMinutes = 2 }) {
  const fieldNames = fields.length ? fields : ['Feld 1'];
  const slotOf = new Map();
  const remaining = [...matches];
  const teamsOf = (match) => [match.homeTeam, match.awayTeam].filter(Boolean);
  let previous = new Set();

  for (let slot = 0; remaining.length; slot++) {
    const ready = (match) => (match.deps ?? []).every((key) => slotOf.has(key) && slotOf.get(key) < slot);
    const busy = new Set();
    const chosen = [];
    for (const rested of [true, false]) {
      for (const match of remaining) {
        if (chosen.length === fieldNames.length) break;
        const teams = teamsOf(match);
        if (chosen.includes(match) || !ready(match) || teams.some((team) => busy.has(team))) continue;
        if (rested && teams.some((team) => previous.has(team))) continue;
        chosen.push(match);
        teams.forEach((team) => busy.add(team));
      }
    }
    if (!chosen.length) {
      throw new Error(`Spielplan: ${remaining.length} Spiele lassen sich nicht einplanen (Abhängigkeiten prüfen).`);
    }
    for (const match of chosen) {
      slotOf.set(match.key, slot);
      remaining.splice(remaining.indexOf(match), 1);
    }
    previous = busy;
  }

  const step = (matchMinutes + breakMinutes) * 60 * 1000;
  const result = new Map();
  const perSlot = new Map();
  for (const match of matches) {
    const slot = slotOf.get(match.key);
    const index = perSlot.get(slot) ?? 0;
    perSlot.set(slot, index + 1);
    result.set(match.key, { scheduledAt: new Date(start.getTime() + slot * step).toISOString(), field: fieldNames[index], slot });
  }
  return result;
}

module.exports = { schedule, viennaTime };
