'use strict';

/**
 * The club calendar (GET /api/calendar): merges the dated entries of several types into one list for the website.
 * Each entry: { key, type, title, date, time, endDate, location, description, category, ref } with `date`/`endDate`
 * as "2027-01-09", `time` as "12:30" (null for all-day), `category` picking the website's icon (`event` for an `Event`
 * match, `ausflug` for a termin of that category, else null) and `ref` carrying what the website needs for the link
 * (`season` of a match, `slug` of a club event or tournament, `link` of a termin). Players' birthdays (type
 * `birthday`) repeat every year and show the name, never the year.
 */

/** How far back the calendar reaches, so the widget can still show the last weeks. */
const MONTHS_BACK = 3;

/** Today in Vienna as "2026-12-15". */
const viennaToday = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vienna' }).format(now);

/** The first day the calendar shows: the 1st of the month MONTHS_BACK months ago. */
function fromDate(now = new Date()) {
  const [year, month] = viennaToday(now).split('-').map(Number);
  const first = new Date(Date.UTC(year, month - 1 - MONTHS_BACK, 1));
  return first.toISOString().slice(0, 10);
}

/** "12:30:00.000" → "12:30" */
const hhmm = (time) => (time ? time.slice(0, 5) : null);

/** Same labels as the website ("5. Runde", "Cup Achtelfinale", "Testspiel"). */
function matchLabel(match) {
  const round = match.round ? `${match.round}. Runde` : '';
  const join = (parts, separator) => parts.filter(Boolean).join(separator);
  if (match.competition === 'Cup') return join(['Cup', round, match.stage], ' ');
  if (match.competition === 'Testspiel') return join(['Testspiel', match.stage], ' ');
  return join([match.stage, round], ', ') || 'Meisterschaft';
}

const entry = (key, type, fields) => ({
  key,
  type,
  title: fields.title,
  date: fields.date,
  time: hhmm(fields.time),
  endDate: fields.endDate || null,
  location: fields.location || null,
  description: fields.description || null,
  category: fields.category ?? null,
  ref: fields.ref ?? {},
});

/** "2000-02-29" → "2027-02-28": the birthday in `year`, 29 Feb on the 28th outside leap years. */
function birthdayIn(birthday, year) {
  const [, month, day] = birthday.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1) date.setUTCDate(0);
  return date.toISOString().slice(0, 10);
}

/**
 * Merges the sources into one sorted list from `from` on. A date that several types describe appears once: a
 * tournament is left out when its club event (or, for `hallenturnier-*` tournaments, the Hallenturnier) is on the same
 * day, an `Event` match (e.g. the Entenrennen) when a club event is on that day.
 */
function buildCalendar(
  { matches = [], clubEvents = [], hallenturnier = null, tournaments = [], termine = [], players = [] },
  from,
) {
  const inRange = (item) => item.date && (item.date >= from || (item.endDate && item.endDate >= from));
  const events = clubEvents.filter(inRange);
  const eventDays = new Set(events.map((event) => event.date));
  const eventKeys = new Set(events.map((event) => `${event.slug}|${event.date}`));
  const hallenturnierDate = hallenturnier && inRange(hallenturnier) ? hallenturnier.date : null;

  const entries = [
    ...matches
      .filter(inRange)
      .filter((match) => !(match.competition === 'Event' && eventDays.has(match.date)))
      .map((match) =>
        entry(`match-${match.documentId}`, 'match', {
          title: match.competition === 'Event' ? match.title : `${match.homeTeam} – ${match.awayTeam}`,
          date: match.date,
          time: match.time,
          location: match.venue,
          description: match.competition === 'Event' ? null : matchLabel(match),
          category: match.competition === 'Event' ? 'event' : null,
          ref: { season: match.season?.key ?? null },
        }),
      ),
    ...events.map((event) =>
      entry(`club-event-${event.documentId}`, 'club-event', {
        title: event.title,
        date: event.date,
        time: event.startTime,
        location: event.location,
        description: event.lead,
        ref: { slug: event.slug },
      }),
    ),
    ...(hallenturnierDate
      ? [
          entry('hallenturnier', 'hallenturnier', {
            title: hallenturnier.title || 'Hallenturnier',
            date: hallenturnier.date,
            location: hallenturnier.location,
            description: hallenturnier.lead,
          }),
        ]
      : []),
    ...tournaments
      .filter(inRange)
      .filter((tournament) => !(tournament.clubEvent && eventKeys.has(`${tournament.clubEvent.slug}|${tournament.date}`)))
      .filter((tournament) => !(tournament.slug?.startsWith('hallenturnier-') && tournament.date === hallenturnierDate))
      .map((tournament) =>
        entry(`tournament-${tournament.documentId}`, 'tournament', {
          title: tournament.name,
          date: tournament.date,
          time: tournament.startTime,
          location: tournament.venue,
          description: tournament.lead,
          ref: { slug: tournament.slug },
        }),
      ),
    ...termine.filter(inRange).map((termin) =>
      entry(`termin-${termin.documentId}`, 'termin', {
        title: termin.title,
        date: termin.date,
        time: termin.startTime,
        endDate: termin.endDate && termin.endDate > termin.date ? termin.endDate : null,
        location: termin.location,
        description: termin.description,
        category: termin.category === 'Ausflug' ? 'ausflug' : null,
        ref: { link: termin.link || null },
      }),
    ),
    // This year's and next year's birthdays (from three months back, so at least nine months ahead).
    ...players
      .filter((player) => player.birthday)
      .flatMap((player) =>
        [0, 1].map((offset) => {
          const year = Number(from.slice(0, 4)) + offset;
          return entry(`birthday-${player.documentId}-${year}`, 'birthday', {
            title: `Geburtstag ${[player.firstName, player.lastName].filter(Boolean).join(' ')}`,
            date: birthdayIn(player.birthday, year),
          });
        }),
      )
      .filter(inRange),
  ];

  // All-day entries before timed ones on the same day.
  const sortKey = (item) => `${item.date} ${item.time ?? '00:00'} ${item.title}`;
  return entries.sort((a, b) => sortKey(a).localeCompare(sortKey(b), 'de'));
}

module.exports = { buildCalendar, fromDate, viennaToday, MONTHS_BACK };
