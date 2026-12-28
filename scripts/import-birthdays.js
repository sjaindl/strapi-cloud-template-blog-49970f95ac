'use strict';

/**
 * Players' birthdays for the calendar on the website's home page (private field `birthday`):
 *   reads a list with one line per player, "DD.MM. - Vorname NACHNAME" (other lines are ignored), matches the
 *   players by name (ignoring case and accents) and sets their birthday. The list has no years, so the date is
 *   stored in the year 2000 (a leap year, for 29 Feb) — the calendar only uses day and month.
 *
 * Usage: node scripts/import-birthdays.js <file>
 * The list holds personal data: keep it out of the repo. Safe to re-run: unchanged birthdays are skipped, names
 * without a player are reported, never created.
 */

const fs = require('fs');
const { personKey, runMigration } = require('./lib/migrate-utils');

const LINE = /^\s*(\d{1,2})\.(\d{1,2})\.?\s*[-–]\s*(.+?)\s*$/;

const file = process.argv[2];
if (!file) {
  console.error('Usage: node scripts/import-birthdays.js <file>');
  process.exit(1);
}

/** "08.03. - Thomas STRAUß" → { name: "Thomas STRAUß", birthday: "2000-03-08" }. */
const parseLine = (line) => {
  const match = LINE.exec(line);
  if (!match) return null;
  const [, day, month, name] = match;
  return { name, birthday: `2000-${month.padStart(2, '0')}-${day.padStart(2, '0')}` };
};

runMigration(async () => {
  let updated = 0;
  let unchanged = 0;
  const missing = [];
  const entries = fs.readFileSync(file, 'utf8').split(/\r?\n/).map(parseLine).filter(Boolean);

  const players = await strapi.documents('api::player.player').findMany({ limit: -1 });
  const byName = new Map(players.map((player) => [personKey(`${player.firstName} ${player.lastName}`), player]));

  for (const { name, birthday } of entries) {
    const player = byName.get(personKey(name));
    if (!player) {
      missing.push(name);
      continue;
    }
    if (player.birthday === birthday) {
      unchanged++;
      continue;
    }
    await strapi.documents('api::player.player').update({ documentId: player.documentId, data: { birthday } });
    updated++;
  }

  console.log(`birthdays: ${updated} updated, ${unchanged} unchanged`);
  if (missing.length) console.log(`no player found: ${missing.join(', ')}`);
});
