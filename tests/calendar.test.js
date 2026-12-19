'use strict';

/** Unit tests of the club calendar (src/utils/calendar.js). Run with `npm test`. */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { buildCalendar, fromDate } = require('../src/utils/calendar');

const FROM = '2026-09-01';

describe('fromDate', () => {
  it('starts on the 1st of the month three months back, in Vienna time', () => {
    assert.equal(fromDate(new Date('2026-12-15T12:00:00Z')), '2026-09-01');
    assert.equal(fromDate(new Date('2027-02-10T12:00:00Z')), '2026-11-01');
    // 23:30 UTC on 31 Dec is already 1 Jan in Vienna.
    assert.equal(fromDate(new Date('2026-12-31T23:30:00Z')), '2026-10-01');
  });
});

describe('buildCalendar', () => {
  it('maps every source to an entry with its link reference', () => {
    const entries = buildCalendar(
      {
        matches: [
          {
            documentId: 'm1',
            competition: 'Meisterschaft',
            round: 5,
            date: '2026-10-03',
            time: '15:30:00.000',
            venue: 'Stadion Stainz',
            homeTeam: 'HV TDP Stainz',
            awayTeam: 'SV Gams',
            season: { key: '2026-2027' },
          },
        ],
        clubEvents: [{ documentId: 'e1', slug: 'bocciaturnier', title: 'Bocciaturnier', lead: 'Zweierteams', date: '2027-01-09', startTime: '12:30:00.000', location: 'Stockhalle' }],
        hallenturnier: { title: 'Hallenturnier 2027', date: '2027-01-16', location: 'Sporthalle' },
        tournaments: [{ documentId: 't1', slug: 'kicker-cup', name: 'Kicker Cup', date: '2027-02-06', venue: 'Halle' }],
        termine: [{ documentId: 'x1', title: 'Weihnachtsfeier', date: '2026-12-19', startTime: '18:00:00.000', link: '/membership' }],
      },
      FROM,
    );
    assert.deepEqual(
      entries.map((e) => [e.type, e.title, e.date, e.time, e.ref]),
      [
        ['match', 'HV TDP Stainz – SV Gams', '2026-10-03', '15:30', { season: '2026-2027' }],
        ['termin', 'Weihnachtsfeier', '2026-12-19', '18:00', { link: '/membership' }],
        ['club-event', 'Bocciaturnier', '2027-01-09', '12:30', { slug: 'bocciaturnier' }],
        ['hallenturnier', 'Hallenturnier 2027', '2027-01-16', null, {}],
        ['tournament', 'Kicker Cup', '2027-02-06', null, { slug: 'kicker-cup' }],
      ],
    );
    assert.equal(entries[0].description, '5. Runde');
    assert.equal(entries[0].location, 'Stadion Stainz');
    assert.equal(entries[2].description, 'Zweierteams');
  });

  it('leaves out entries before the start, but keeps multi-day termine that end after it', () => {
    const entries = buildCalendar(
      {
        clubEvents: [{ documentId: 'e1', slug: 'bigdarts', title: 'Big Darts', date: '2026-08-31' }],
        hallenturnier: { title: 'Hallenturnier', date: '2026-01-17' },
        termine: [
          { documentId: 'x1', title: 'Trainingslager', date: '2026-08-30', endDate: '2026-09-02' },
          { documentId: 'x2', title: 'Alt', date: '2026-08-01' },
        ],
      },
      FROM,
    );
    assert.deepEqual(
      entries.map((e) => [e.title, e.endDate]),
      [['Trainingslager', '2026-09-02']],
    );
  });

  it('shows a date described by several types once', () => {
    const entries = buildCalendar(
      {
        matches: [{ documentId: 'm1', competition: 'Event', title: 'Entenrennen', date: '2026-09-20', homeTeam: null, awayTeam: null }],
        clubEvents: [
          { documentId: 'e1', slug: 'entenrennen', title: 'Entenrennen', date: '2026-09-20' },
          { documentId: 'e2', slug: 'bocciaturnier', title: 'Bocciaturnier', date: '2027-01-09' },
        ],
        hallenturnier: { title: 'Hallenturnier', date: '2027-01-16' },
        tournaments: [
          { documentId: 't1', slug: 'bocciaturnier-2027', name: 'Bocciaturnier 2027', date: '2027-01-09', clubEvent: { slug: 'bocciaturnier' } },
          { documentId: 't2', slug: 'hallenturnier-2027', name: 'Hallenturnier 2027', date: '2027-01-16' },
          { documentId: 't3', slug: 'bocciaturnier-2027-b', name: 'Bocciaturnier B', date: '2027-01-10', clubEvent: { slug: 'bocciaturnier' } },
        ],
      },
      FROM,
    );
    assert.deepEqual(
      entries.map((e) => e.key),
      ['club-event-e1', 'club-event-e2', 'tournament-t3', 'hallenturnier'],
    );
  });

  it('sorts all-day entries before timed ones on the same day', () => {
    const entries = buildCalendar(
      {
        termine: [
          { documentId: 'a', title: 'Abend', date: '2026-10-10', startTime: '19:00:00.000' },
          { documentId: 'b', title: 'Ganztags', date: '2026-10-10' },
          { documentId: 'c', title: 'Früh', date: '2026-10-10', startTime: '09:00:00.000' },
        ],
      },
      FROM,
    );
    assert.deepEqual(entries.map((e) => e.title), ['Ganztags', 'Früh', 'Abend']);
  });

  it('marks Event matches and Ausflug termine with a category', () => {
    const entries = buildCalendar(
      {
        matches: [
          { documentId: 'm1', competition: 'Event', title: 'Entenrennen', date: '2026-09-20' },
          { documentId: 'm2', competition: 'Meisterschaft', round: 1, date: '2026-09-27', homeTeam: 'A', awayTeam: 'B' },
        ],
        termine: [
          { documentId: 'x1', title: 'Wandertag', date: '2026-10-03', category: 'Ausflug' },
          { documentId: 'x2', title: 'Generalversammlung', date: '2026-10-04', category: 'Sonstiges' },
        ],
      },
      FROM,
    );
    assert.deepEqual(
      entries.map((e) => [e.title, e.category]),
      [
        ['Entenrennen', 'event'],
        ['A – B', null],
        ['Wandertag', 'ausflug'],
        ['Generalversammlung', null],
      ],
    );
  });

  it('repeats birthdays every year from the start on, with the name but without the year', () => {
    const entries = buildCalendar(
      {
        players: [
          { documentId: 'p1', firstName: 'Jan', lastName: 'Walter', birthday: '1995-12-26' },
          { documentId: 'p2', firstName: 'Niklas', lastName: 'Lesky', birthday: '1998-08-28' },
          { documentId: 'p3', firstName: 'Leap', lastName: 'Year', birthday: '2000-02-29' },
          { documentId: 'p4', firstName: 'Ohne', birthday: null },
        ],
      },
      FROM,
    );
    assert.deepEqual(
      entries.map((e) => [e.key, e.type, e.title, e.date, e.time]),
      [
        ['birthday-p1-2026', 'birthday', 'Geburtstag Jan Walter', '2026-12-26', null],
        ['birthday-p3-2027', 'birthday', 'Geburtstag Leap Year', '2027-02-28', null],
        ['birthday-p2-2027', 'birthday', 'Geburtstag Niklas Lesky', '2027-08-28', null],
        ['birthday-p1-2027', 'birthday', 'Geburtstag Jan Walter', '2027-12-26', null],
      ],
    );
    assert.ok(entries.every((e) => !JSON.stringify(e).includes('1995')));
  });
});
