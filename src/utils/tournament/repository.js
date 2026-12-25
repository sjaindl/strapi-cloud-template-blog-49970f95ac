'use strict';

/**
 * Database side of the Turnierplaner: loads a tournament with all its parts, builds the snapshot the website
 * shows, runs the draw, turns it into groups and a schedule, keeps the KO teams up to date and records match
 * events. The rules themselves live in the pure modules next to this one.
 */

const { computeStats, isBye, rankBest, settledWithoutPlay, walkover, withDefaults } = require('./standings');
const { draw, sourceLabel, swapLots } = require('./structure');
const { buildPlan } = require('./plan');
const { checkSwap, schedule, viennaTime } = require('./schedule');
const { resolve } = require('./advance');
const { resetSlot, setSlot, swapSlots } = require('./knockout');
const { resetPlace, setPlace, swapPlaces } = require('./group-places');
const { manual } = require('./sources');
const { preset } = require('./presets');
const { canteenTable, publicCanteen } = require('./canteen');
const bus = require('./bus');

const UID = {
  tournament: 'api::tournament.tournament',
  team: 'api::tournament-team.tournament-team',
  stage: 'api::tournament-stage.tournament-stage',
  group: 'api::tournament-group.tournament-group',
  match: 'api::tournament-match.tournament-match',
  drink: 'api::tournament-drink.tournament-drink',
  booking: 'api::tournament-canteen-booking.tournament-canteen-booking',
};

/** Raised for requests the current state does not allow; `status` is the HTTP status for the controller. */
class TournamentError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

const id = (relation) => relation?.documentId ?? null;
const ref = { fields: ['documentId'] };

async function load(strapi, filters) {
  const tournament = await strapi.documents(UID.tournament).findFirst({
    filters,
    populate: { image: true, scoring: true, eventTypes: true, timeline: true, clubEvent: { fields: ['documentId', 'slug', 'title'] } },
  });
  if (!tournament) return null;
  const byTournament = { tournament: { documentId: tournament.documentId } };
  const [teams, stages, groups, matches, drinks, bookings] = await Promise.all([
    strapi.documents(UID.team).findMany({ filters: byTournament, populate: { players: true }, sort: ['name:asc'], limit: -1 }),
    strapi.documents(UID.stage).findMany({ filters: byTournament, sort: ['order:asc', 'id:asc'], limit: -1 }),
    strapi.documents(UID.group).findMany({ filters: byTournament, populate: { teams: ref, stage: ref }, sort: ['order:asc', 'name:asc'], limit: -1 }),
    strapi.documents(UID.match).findMany({
      filters: byTournament,
      populate: { events: true, homeTeam: ref, awayTeam: ref, stage: ref, group: ref },
      limit: -1,
    }),
    strapi.documents(UID.drink).findMany({ filters: byTournament, sort: ['order:asc', 'id:asc'], limit: -1 }),
    strapi.documents(UID.booking).findMany({
      filters: byTournament,
      populate: { team: ref, drink: ref },
      sort: ['createdAt:desc', 'id:desc'],
      limit: -1,
    }),
  ]);
  return { tournament, teams, stages, groups, matches, drinks, bookings };
}

const loadById = (strapi, documentId) => load(strapi, { documentId });

/** Settings the engine needs, with the sport's template for anything not set. */
function rules(tournament) {
  const template = preset(tournament.sport);
  return {
    id: tournament.documentId,
    scoring: withDefaults(tournament.scoring ?? template.scoring),
    tiebreakers: Array.isArray(tournament.tiebreakers) ? tournament.tiebreakers : template.tiebreakers,
    eventTypes: (tournament.eventTypes ?? []).map(({ id: _id, ...type }) => type),
    seed: tournament.seed ?? tournament.documentId,
  };
}

/** Matches as engine objects, in play order (stage, round, slot; the third-place match before the final). */
function engineMatches(data) {
  const stageOrder = new Map(data.stages.map((stage, index) => [stage.documentId, index]));
  return data.matches
    .map((match) => ({
      id: match.documentId,
      key: match.key,
      stage: id(match.stage),
      group: id(match.group),
      round: match.round,
      slot: match.slot,
      place: match.place ?? null,
      duration: match.duration ?? null,
      roundName: match.roundName,
      label: match.label,
      homeTeam: id(match.homeTeam),
      awayTeam: id(match.awayTeam),
      homeSource: match.homeSource ?? null,
      awaySource: match.awaySource ?? null,
      status: match.status,
      homeScore: match.homeScore,
      awayScore: match.awayScore,
      homePenalties: match.homePenalties,
      awayPenalties: match.awayPenalties,
      sets: match.sets ?? null,
      events: (match.events ?? []).map(({ id: eventId, type, side, player, minute }) => ({ id: eventId, type, side, player, minute })),
      scheduledAt: match.scheduledAt,
      field: match.field,
      clockStartedAt: match.clockStartedAt,
      clockElapsed: match.clockElapsed ?? 0,
    }))
    .sort(
      (a, b) =>
        (stageOrder.get(a.stage) ?? 0) - (stageOrder.get(b.stage) ?? 0) ||
        (a.round ?? 0) - (b.round ?? 0) ||
        // Within a round the lower places first, so the final comes last.
        (b.place ?? 1) - (a.place ?? 1) ||
        (a.slot ?? 0) - (b.slot ?? 0) ||
        String(a.scheduledAt).localeCompare(String(b.scheduledAt))
    );
}

/** Groups in stage order; a group of a second group stage has its places (`sources`) until its teams are known. */
function engineGroups(data) {
  const stageOrder = new Map(data.stages.map((stage, index) => [stage.documentId, index]));
  return data.groups
    .map((group) => ({
      id: group.documentId,
      name: group.name,
      stage: id(group.stage),
      order: group.order ?? 0,
      teams: (group.teams ?? []).map(id),
      sources: Array.isArray(group.sources) ? group.sources : null,
    }))
    .sort((a, b) => (stageOrder.get(a.stage) ?? 0) - (stageOrder.get(b.stage) ?? 0) || a.order - b.order);
}

/** Name of a match side: its team, or what it waits for ("1. Gruppe A", "Freilos"). */
const sideLabel = (team, source, bye, byKey, teamNames) =>
  team ? (teamNames.get(team) ?? '') : bye ? 'Freilos' : sourceLabel(source, byKey, (teamId) => teamNames.get(teamId));

/** The JSON of GET /api/tournaments/:slug/live. `admin` adds the full draw and the team contacts. */
function snapshot(data, { admin = false } = {}) {
  const { tournament } = data;
  const settings = rules(tournament);
  const matches = engineMatches(data);
  const groups = engineGroups(data);
  const { tables } = resolve(settings, groups, matches);
  const teamNames = new Map(data.teams.map((team) => [team.documentId, team.name]));
  const byKey = new Map(matches.map((match) => [match.key, match]));
  // A KO side or a place of a second group stage: its team, or what it waits for ("1. Gruppe A", "Freilos");
  // `manual` after a change by the admin.
  const entry = (team, source, bye) => ({
    team: team ?? null,
    label: sideLabel(team, source, bye, byKey, teamNames),
    ...(bye ? { bye: true } : {}),
    ...(manual(source) ? { manual: true } : {}),
  });
  const side = (match, which) => entry(match[`${which}Team`], match[`${which}Source`], isBye(match, which));

  return {
    version: bus.version(tournament.documentId),
    tournament: {
      id: tournament.documentId,
      slug: tournament.slug,
      name: tournament.name,
      sport: tournament.sport,
      status: tournament.status,
      date: tournament.date,
      startTime: tournament.startTime,
      venue: tournament.venue,
      lead: tournament.lead,
      description: tournament.description,
      image: tournament.image?.url ?? null,
      livestreamUrl: tournament.livestreamUrl,
      fields: Array.isArray(tournament.fields) ? tournament.fields : [],
      matchDuration: tournament.matchDuration,
      breakDuration: tournament.breakDuration,
      halves: tournament.halves ?? false,
      halftimeBreak: tournament.halftimeBreak ?? 2,
      lastMinuteWarning: tournament.lastMinuteWarning ?? false,
      canteen: tournament.canteen ?? false,
      canteenDisplay: tournament.canteenDisplay ?? 'amounts',
      canteenCurrency: tournament.canteenCurrency ?? 'EUR',
      usePots: tournament.usePots,
      scoring: settings.scoring,
      tiebreakers: settings.tiebreakers,
      eventTypes: settings.eventTypes,
      timeline: (tournament.timeline ?? []).map(({ time, title, text }) => ({ time, title, text })),
      clubEvent: tournament.clubEvent ? { slug: tournament.clubEvent.slug, title: tournament.clubEvent.title } : null,
    },
    teams: data.teams.map((team) => ({
      id: team.documentId,
      name: team.name,
      shortName: team.shortName,
      pot: team.pot,
      players: (team.players ?? []).map(({ name, number }) => ({ name, number })),
      ...(admin ? { contact: team.contact } : {}),
    })),
    stages: data.stages.map((stage) => {
      const stageTables = tables.filter((table) => table.stage === stage.documentId);
      const drawState = stage.draw;
      return {
        id: stage.documentId,
        name: stage.name,
        type: stage.type,
        order: stage.order,
        groupCount: stage.groupCount,
        doubleRoundRobin: stage.doubleRoundRobin,
        advancePerGroup: stage.advancePerGroup,
        advanceBest: stage.advanceBest,
        placements: stage.placements ?? [],
        placementMode: stage.placementMode ?? 'bracket',
        draw: drawState
          ? {
              mode: drawState.mode,
              total: drawState.sequence.length,
              revealed: drawState.revealed,
              confirmed: Boolean(drawState.confirmedAt),
              sequence: admin ? drawState.sequence : drawState.sequence.slice(0, drawState.revealed),
            }
          : null,
        groups: stageTables.map((table) => {
          const group = groups.find((entry) => entry.name === table.group);
          return {
            id: group?.id,
            name: table.group,
            complete: table.complete,
            rows: table.rows,
            // A group of the second stage before its teams are known: its places ("1. Gruppe A").
            placeholders: table.sources ? table.sources.map((source) => sourceLabel(source, byKey)) : null,
            // For the admin: every place with its team so far; `manual` after a change, `bye` for a Freilos.
            ...(admin && group?.sources
              ? { places: group.sources.map((source, index) => entry(table.places?.[index], source, Boolean(table.byes?.[index]))) }
              : {}),
          };
        }),
        best:
          stage.type === 'groups' && stage.advanceBest > 0 && stageTables.length > 1
            ? { rank: stage.advancePerGroup + 1, count: stage.advanceBest, rows: rankBest(stageTables, stage.advancePerGroup + 1, settings.seed) }
            : null,
      };
    }),
    matches: matches.map((match) => ({
      id: match.id,
      key: match.key,
      stage: match.stage,
      group: match.group,
      round: match.round,
      slot: match.slot,
      place: match.place,
      duration: match.duration,
      roundName: match.roundName,
      label: match.label,
      home: side(match, 'home'),
      away: side(match, 'away'),
      walkover: walkover(match),
      scheduledAt: match.scheduledAt,
      field: match.field,
      status: match.status,
      homeScore: match.homeScore ?? null,
      awayScore: match.awayScore ?? null,
      homePenalties: match.homePenalties ?? null,
      awayPenalties: match.awayPenalties ?? null,
      sets: match.sets,
      events: match.events,
      clock: { startedAt: match.clockStartedAt ?? null, elapsed: match.clockElapsed },
    })),
    stats: computeStats(matches, settings.eventTypes, settings.scoring),
    // Kantinenwertung: only what the tournament shows publicly (amounts, the order, or bars).
    canteen: tournament.canteen
      ? publicCanteen(canteenTable(data.teams.map(teamRef), engineBookings(data)), tournament.canteenDisplay ?? 'amounts')
      : null,
  };
}

const teamRef = (team) => ({ id: team.documentId, name: team.name });
const engineBookings = (data) =>
  (data.bookings ?? []).map((booking) => ({ team: id(booking.team), quantity: booking.quantity, price: Number(booking.price) }));

// Tournaments whose groups and matches are being written in bulk right now (draw, admin edit): their updates must
// not start an advancement each. Counted, as several writers may overlap.
const holds = new Map();
const hold = (tournament) => holds.set(tournament, (holds.get(tournament) ?? 0) + 1);
const release = (tournament) => {
  const count = (holds.get(tournament) ?? 1) - 1;
  if (count > 0) holds.set(tournament, count);
  else holds.delete(tournament);
};
const isAdvancing = (tournament) => holds.has(tournament);

/**
 * Writes the teams that `resolve()` worked out for the engine `matches` and `groups` (resolved in place) and moves
 * the tournament status along (drawn → running with the first started match, running → finished when every match
 * is finished or settled without play).
 */
async function writeResolved(strapi, data, matches, { updates, groupUpdates }) {
  // Teams of the second group stage, once the first one has placed them.
  for (const update of groupUpdates) {
    await strapi.documents(UID.group).update({ documentId: update.id, data: { teams: update.teams } });
  }
  const byKey = new Map(matches.map((match) => [match.key, match]));
  for (const update of updates) {
    await strapi.documents(UID.match).update({
      documentId: byKey.get(update.key).id,
      data: { homeTeam: update.homeTeam, awayTeam: update.awayTeam },
    });
  }

  const { status } = data.tournament;
  const started = matches.some((match) => match.status !== 'scheduled');
  const done = matches.every((match) => match.status === 'finished' || settledWithoutPlay(match));
  const next = done ? 'finished' : started && ['drawn', 'finished'].includes(status) ? 'running' : null;
  if (next && next !== status) {
    await strapi.documents(UID.tournament).update({ documentId: data.tournament.documentId, data: { status: next } });
  }
}

// Advancements running right now, and those asked for again meanwhile (they run once more with the new data). An
// advancement's own writes ask for it again too; that run finds nothing left to change.
const running = new Set();
const rerun = new Set();

/** Writes the teams that follow from the current results and moves the tournament status along. */
async function advance(strapi, tournamentId) {
  if (!tournamentId) return;
  if (running.has(tournamentId)) {
    rerun.add(tournamentId);
    return;
  }
  running.add(tournamentId);
  try {
    do {
      rerun.delete(tournamentId);
      const data = await loadById(strapi, tournamentId);
      if (!data || !data.matches.length) return;
      const matches = engineMatches(data);
      await writeResolved(strapi, data, matches, resolve(rules(data.tournament), engineGroups(data), matches));
    } while (rerun.has(tournamentId));
  } finally {
    rerun.delete(tournamentId);
    running.delete(tournamentId);
  }
}

const firstStage = (data) => {
  const stage = data.stages[0];
  if (!stage) throw new TournamentError('Lege zuerst die Turnierstufen an.', 400);
  return stage;
};

const saveDraw = (strapi, stage, drawState) => strapi.documents(UID.stage).update({ documentId: stage.documentId, data: { draw: drawState } });

/** Starts the draw of the first stage: the whole sequence is drawn now, `live` reveals it one lot at a time. */
async function startDraw(strapi, tournamentId, { mode = 'live' } = {}) {
  const data = await loadById(strapi, tournamentId);
  if (!data) throw new TournamentError('Turnier nicht gefunden.', 404);
  if (data.groups.length || data.matches.length) throw new TournamentError('Die Auslosung ist schon bestätigt. Setze sie zuerst zurück.');
  const stage = firstStage(data);
  const groupCount = stage.type === 'groups' ? Math.max(1, stage.groupCount || 1) : 0;
  if (data.teams.length < 2 || (groupCount && data.teams.length < groupCount * 2)) {
    throw new TournamentError(`Zu wenige Teams (${data.teams.length}) für ${groupCount || 'die KO-Phase'}${groupCount ? ' Gruppen' : ''}.`, 400);
  }
  const sequence = draw(
    data.teams.map((team) => ({ id: team.documentId, pot: team.pot })),
    groupCount,
    { usePots: data.tournament.usePots !== false }
  );
  const drawState = { mode: mode === 'instant' ? 'instant' : 'live', sequence, revealed: mode === 'instant' ? sequence.length : 0, startedAt: new Date().toISOString() };
  await saveDraw(strapi, stage, drawState);
  return drawState;
}

/** Reveals the next lot (step 1) or takes the last one back (step -1). */
async function stepDraw(strapi, tournamentId, step) {
  const data = await loadById(strapi, tournamentId);
  const stage = data && firstStage(data);
  const drawState = stage?.draw;
  if (!drawState || drawState.confirmedAt) throw new TournamentError('Keine offene Auslosung.');
  drawState.revealed = Math.min(drawState.sequence.length, Math.max(0, drawState.revealed + step));
  await saveDraw(strapi, stage, drawState);
  return drawState;
}

/** Swaps two teams in the draw: group and order (also within a group), or the seeding of a KO draw. */
async function swapDraw(strapi, tournamentId, a, b) {
  const data = await loadById(strapi, tournamentId);
  const stage = data && firstStage(data);
  const drawState = stage?.draw;
  if (!drawState || drawState.confirmedAt) throw new TournamentError('Keine offene Auslosung.');
  if (!swapLots(drawState.sequence, a, b)) throw new TournamentError('Team nicht in der Auslosung.', 400);
  await saveDraw(strapi, stage, drawState);
  return drawState;
}

/**
 * Dependencies of each match for the schedule: its KO sources, and the whole group stage its group places come
 * from (only that stage: a match of a second group stage doesn't wait for its own stage).
 */
function withDeps(matches, groups) {
  const stageKeys = new Map();
  for (const match of matches) {
    if (match.group) stageKeys.set(match.stage, [...(stageKeys.get(match.stage) ?? []), match.key]);
  }
  const stageOfGroup = new Map(groups.map((group) => [group.name, group.stage]));
  const firstGroupStage = groups[0]?.stage;
  const sourceStage = (source) =>
    source.type === 'group' ? stageOfGroup.get(source.group) : source.type === 'best' ? (source.stage ?? firstGroupStage) : null;
  return matches.map((match) => {
    // A slot the admin changed still waits for what it was planned with.
    const sources = [match.homeSource, match.awaySource].flatMap((source) => [source, source?.replaces]).filter(Boolean);
    const stages = new Set(sources.map(sourceStage).filter((stage) => stage && stage !== match.stage));
    return {
      ...match,
      deps: [
        ...new Set([
          ...sources.flatMap((source) => {
            if (source.type === 'winner' || source.type === 'loser') return [source.key];
            return source.type === 'rankedLoser' ? source.keys : [];
          }),
          ...[...stages].flatMap((stage) => stageKeys.get(stage) ?? []),
        ]),
      ],
    };
  });
}

function scheduleOptions(tournament) {
  if (!tournament.date) throw new TournamentError('Lege zuerst das Datum des Turniers fest.', 400);
  return {
    start: viennaTime(tournament.date, (tournament.startTime ?? '09:00').slice(0, 5)),
    fields: Array.isArray(tournament.fields) && tournament.fields.length ? tournament.fields : ['Feld 1'],
    matchMinutes: tournament.matchDuration ?? 10,
    halftimeMinutes: tournament.halves ? (tournament.halftimeBreak ?? 2) : 0,
    breakMinutes: tournament.breakDuration ?? 2,
  };
}

/** Times and fields for the matches; a plan that cannot be scheduled is reported to the admin. */
function planTimes(matches, tournament) {
  try {
    return schedule(matches, scheduleOptions(tournament));
  } catch (error) {
    if (error instanceof TournamentError) throw error;
    throw new TournamentError(error.message, 400);
  }
}

/** Confirms the revealed draw: creates the groups and all matches with their schedule. */
async function confirmDraw(strapi, tournamentId) {
  const data = await loadById(strapi, tournamentId);
  const stage = data && firstStage(data);
  const drawState = stage?.draw;
  if (!drawState || drawState.confirmedAt) throw new TournamentError('Keine offene Auslosung.');
  if (drawState.revealed < drawState.sequence.length) throw new TournamentError('Es sind noch nicht alle Lose gezogen.');
  if (data.groups.length || data.matches.length) throw new TournamentError('Es gibt schon Gruppen oder Spiele.');

  let plan;
  try {
    plan = buildPlan(
      data.stages.map((entry) => ({
        id: entry.documentId,
        name: entry.name,
        type: entry.type,
        groupCount: entry.groupCount,
        doubleRoundRobin: entry.doubleRoundRobin,
        advancePerGroup: entry.advancePerGroup,
        advanceBest: entry.advanceBest,
        placements: entry.placements,
        placementMode: entry.placementMode,
      })),
      drawState.sequence
    );
  } catch (error) {
    throw new TournamentError(error.message, 400);
  }
  const slots = planTimes(plan.matches, data.tournament);

  hold(tournamentId);
  try {
    await strapi.db.transaction(async () => {
      const groupIds = new Map();
      for (const group of plan.groups) {
        const created = await strapi.documents(UID.group).create({
          data: {
            tournament: tournamentId,
            stage: group.stage,
            name: group.name,
            order: group.drawOrder,
            teams: group.teams,
            sources: group.sources,
          },
        });
        groupIds.set(group.name, created.documentId);
      }
      for (const match of plan.matches) {
        const slot = slots.get(match.key);
        await strapi.documents(UID.match).create({
          data: {
            tournament: tournamentId,
            stage: match.stage,
            group: match.group ? groupIds.get(match.group) : null,
            key: match.key,
            round: match.round,
            slot: match.slot,
            place: match.place,
            roundName: match.roundName,
            label: match.label,
            homeTeam: match.homeTeam,
            awayTeam: match.awayTeam,
            homeSource: match.homeSource,
            awaySource: match.awaySource,
            scheduledAt: slot.scheduledAt,
            field: slot.field,
            status: 'scheduled',
          },
        });
      }
      await saveDraw(strapi, stage, { ...drawState, confirmedAt: new Date().toISOString() });
      if (['draft', 'registration'].includes(data.tournament.status)) {
        await strapi.documents(UID.tournament).update({ documentId: tournamentId, data: { status: 'drawn' } });
      }
    });
  } finally {
    release(tournamentId);
    bus.changed(tournamentId);
  }
  return { groups: plan.groups.length, matches: plan.matches.length };
}

const started = (data) => data.matches.some((match) => match.status !== 'scheduled');

/**
 * Applies a manual change to the planned places (KO slots, see knockout.js; places of a second group stage, see
 * group-places.js) and fills in the teams that follow from it. `edit` gets the engine matches and groups, the
 * group tables and the team ids and returns the source changes per match and group.
 */
async function editPlan(strapi, tournamentId, edit) {
  const data = await loadById(strapi, tournamentId);
  if (!data) throw new TournamentError('Turnier nicht gefunden.', 404);
  const settings = rules(data.tournament);
  let changes;
  try {
    const matches = engineMatches(data);
    const groups = engineGroups(data);
    const { tables } = resolve(settings, groups, matches);
    changes = edit({ matches, groups, tables, teams: data.teams.map((team) => team.documentId) });
  } catch (error) {
    if (error instanceof TournamentError) throw error;
    throw new TournamentError(error.message, 400);
  }
  // The teams that follow from the new sources; `resolve()` changes its input, so on fresh engine data.
  const matches = engineMatches(data);
  const groups = engineGroups(data);
  for (const update of changes.matches ?? []) Object.assign(matches.find((match) => match.id === update.id), update.data);
  for (const update of changes.groups ?? []) Object.assign(groups.find((group) => group.id === update.id), update.data);
  const resolved = resolve(settings, groups, matches);

  hold(tournamentId);
  try {
    await strapi.db.transaction(async () => {
      for (const update of changes.groups ?? []) await strapi.documents(UID.group).update({ documentId: update.id, data: update.data });
      for (const update of changes.matches ?? []) await strapi.documents(UID.match).update({ documentId: update.id, data: update.data });
      await writeResolved(strapi, data, matches, resolved);
    });
  } finally {
    release(tournamentId);
    bus.changed(tournamentId);
  }
}

const swapKnockout = (strapi, tournamentId, a, b) =>
  editPlan(strapi, tournamentId, ({ matches }) => ({ matches: swapSlots(matches, a, b) }));
const setKnockoutSlot = (strapi, tournamentId, slot, team) =>
  editPlan(strapi, tournamentId, ({ matches, teams }) => ({ matches: setSlot(matches, teams, slot, team) }));
const resetKnockoutSlot = (strapi, tournamentId, slot) =>
  editPlan(strapi, tournamentId, ({ matches }) => ({ matches: resetSlot(matches, slot) }));

const swapGroupPlaces = (strapi, tournamentId, a, b) =>
  editPlan(strapi, tournamentId, ({ groups, matches }) => swapPlaces(groups, matches, a, b));
const setGroupPlace = (strapi, tournamentId, place, team) =>
  editPlan(strapi, tournamentId, ({ groups, matches, tables, teams }) => setPlace(groups, matches, tables, teams, place, team));
const resetGroupPlace = (strapi, tournamentId, place) =>
  editPlan(strapi, tournamentId, ({ groups, matches }) => resetPlace(groups, matches, place));

/** Deletes the groups and matches and clears the draw (only before the first match has started). */
async function resetDraw(strapi, tournamentId) {
  const data = await loadById(strapi, tournamentId);
  if (!data) throw new TournamentError('Turnier nicht gefunden.', 404);
  if (started(data)) throw new TournamentError('Es wurden schon Spiele gestartet.');
  hold(tournamentId);
  try {
    await strapi.db.transaction(async () => {
      for (const match of data.matches) await strapi.documents(UID.match).delete({ documentId: match.documentId });
      for (const group of data.groups) await strapi.documents(UID.group).delete({ documentId: group.documentId });
      for (const stage of data.stages) if (stage.draw) await saveDraw(strapi, stage, null);
      if (data.tournament.status === 'drawn') {
        await strapi.documents(UID.tournament).update({ documentId: tournamentId, data: { status: 'registration' } });
      }
    });
  } finally {
    release(tournamentId);
    bus.changed(tournamentId);
  }
}

/** Plans the times and fields again (e.g. after changing the start time or the fields), before the first match. */
async function reschedule(strapi, tournamentId) {
  const data = await loadById(strapi, tournamentId);
  if (!data) throw new TournamentError('Turnier nicht gefunden.', 404);
  if (!data.matches.length) throw new TournamentError('Es gibt noch keinen Spielplan.');
  if (started(data)) throw new TournamentError('Es wurden schon Spiele gestartet; ändere die Zeiten einzeln.');
  const matches = withDeps(engineMatches(data), engineGroups(data));
  const slots = planTimes(matches, data.tournament);
  for (const match of matches) {
    const slot = slots.get(match.key);
    if (slot.scheduledAt !== match.scheduledAt || slot.field !== match.field) {
      await strapi.documents(UID.match).update({ documentId: match.id, data: { scheduledAt: slot.scheduledAt, field: slot.field } });
    }
  }
}

// Swaps running right now per tournament: the next one waits, so it checks against the times the last one wrote.
const swaps = new Map();

/** Swaps the times and fields of two scheduled matches (documentIds); conflicts are reported to the admin. */
function swapMatches(strapi, tournamentId, a, b) {
  const run = (swaps.get(tournamentId) ?? Promise.resolve()).catch(() => {}).then(() => swapNow(strapi, tournamentId, a, b));
  const done = run.catch(() => {});
  swaps.set(tournamentId, done);
  done.then(() => swaps.get(tournamentId) === done && swaps.delete(tournamentId));
  return run;
}

async function swapNow(strapi, tournamentId, a, b) {
  await strapi.db.transaction(async () => {
    const data = await loadById(strapi, tournamentId);
    if (!data) throw new TournamentError('Turnier nicht gefunden.', 404);
    const matches = withDeps(engineMatches(data), engineGroups(data));
    const first = matches.find((match) => match.id === a);
    const second = matches.find((match) => match.id === b);
    if (!first || !second || first === second) throw new TournamentError('Spiel nicht gefunden.', 400);
    if (first.status !== 'scheduled' || second.status !== 'scheduled') throw new TournamentError('Nur geplante Spiele lassen sich tauschen.', 400);
    const teamNames = new Map(data.teams.map((team) => [team.documentId, team.name]));
    const byKey = new Map(matches.map((match) => [match.key, match]));
    const side = (match, which) => sideLabel(match[`${which}Team`], match[`${which}Source`], isBye(match, which), byKey, teamNames);
    const conflict = checkSwap(matches, first.key, second.key, {
      ...scheduleOptions(data.tournament),
      matchName: (match) => `${side(match, 'home')} – ${side(match, 'away')}`,
      teamName: (team) => teamNames.get(team) ?? 'Ein Team',
    });
    if (conflict) throw new TournamentError(conflict, 400);
    // Only while the match is still scheduled: a referee may have started it since. Through the query engine, so
    // the Document Service middleware doesn't start an advancement (times don't change who plays).
    for (const [match, other] of [[first, second], [second, first]]) {
      const { count } = await strapi.db.query(UID.match).updateMany({
        where: { documentId: match.id, status: 'scheduled' },
        data: { scheduledAt: other.scheduledAt, field: other.field, updatedAt: new Date() },
      });
      if (count !== 1) throw new TournamentError('Ein Spiel wurde inzwischen gestartet.', 409);
    }
  });
  bus.changed(tournamentId);
}

/** Creates a team for every registration of the linked event (Veranstaltung) that is not in the tournament yet. */
async function importRegistrations(strapi, tournamentId) {
  const data = await loadById(strapi, tournamentId);
  if (!data) throw new TournamentError('Turnier nicht gefunden.', 404);
  if (!data.tournament.clubEvent) throw new TournamentError('Das Turnier ist mit keiner Veranstaltung verknüpft.', 400);
  const registrations = await strapi.documents('api::club-event-registration.club-event-registration').findMany({
    filters: { event: { documentId: data.tournament.clubEvent.documentId }, teamName: { $notNull: true } },
    sort: ['createdAt:asc'],
    limit: -1,
  });
  const known = new Set(data.teams.map((team) => team.name.trim().toLowerCase()));
  const created = [];
  for (const registration of registrations) {
    const name = registration.teamName.trim();
    if (!name || known.has(name.toLowerCase())) continue;
    known.add(name.toLowerCase());
    await strapi.documents(UID.team).create({ data: { tournament: tournamentId, name, contact: registration.email } });
    created.push(name);
  }
  return { created };
}

async function loadMatch(strapi, documentId) {
  const match = await strapi.documents(UID.match).findOne({
    documentId,
    populate: { events: true, homeTeam: { fields: ['documentId'] }, awayTeam: { fields: ['documentId'] }, tournament: { populate: { eventTypes: true } } },
  });
  if (!match) throw new TournamentError('Spiel nicht gefunden.', 404);
  return match;
}

/** A scheduled match goes live only with both teams: not a walkover, not against a Freilos, not while a team is open. */
function startable(match) {
  if (match.status === 'scheduled' && (!match.homeTeam || !match.awayTeam)) throw new TournamentError('Das Spiel hat noch keine zwei Teams.', 400);
}

const keepEvents = (events) => events.map(({ id: eventId, type, side, player, minute }) => ({ id: eventId, type, side, player, minute }));

/** Score change of an event: a goal counts for its side, an own goal for the other side. */
function scoreEffect(match, type, side, sign) {
  const effect = (match.tournament.eventTypes ?? []).find((entry) => entry.key === type)?.effect;
  const scoring = effect === 'goal' ? side : effect === 'ownGoal' ? (side === 'home' ? 'away' : 'home') : null;
  if (!scoring) return {};
  const field = `${scoring}Score`;
  return { [field]: Math.max(0, (match[field] ?? 0) + sign) };
}

/** Records an event (goal, card, …); goals change the score, and a scheduled match goes live. */
async function addEvent(strapi, matchId, { type, side, player, minute }) {
  const match = await loadMatch(strapi, matchId);
  if (!(match.tournament.eventTypes ?? []).some((entry) => entry.key === type)) throw new TournamentError('Unbekannter Ereignistyp.', 400);
  if (side !== 'home' && side !== 'away') throw new TournamentError('Seite muss home oder away sein.', 400);
  startable(match);
  const event = {
    type,
    side,
    player: player ? String(player).trim().slice(0, 100) : null,
    minute: Number.isInteger(minute) && minute >= 0 ? minute : null,
  };
  return strapi.documents(UID.match).update({
    documentId: matchId,
    data: {
      events: [...keepEvents(match.events ?? []), event],
      homeScore: match.homeScore ?? 0,
      awayScore: match.awayScore ?? 0,
      ...scoreEffect(match, type, side, 1),
      ...(match.status === 'scheduled' ? { status: 'live' } : {}),
    },
    populate: { events: true },
  });
}

/** Removes an event again and takes back its score change. */
async function removeEvent(strapi, matchId, eventId) {
  const match = await loadMatch(strapi, matchId);
  const event = (match.events ?? []).find((entry) => String(entry.id) === String(eventId));
  if (!event) throw new TournamentError('Ereignis nicht gefunden.', 404);
  return strapi.documents(UID.match).update({
    documentId: matchId,
    data: { events: keepEvents(match.events.filter((entry) => entry !== event)), ...scoreEffect(match, event.type, event.side, -1) },
    populate: { events: true },
  });
}

/** Elapsed seconds of a pause at second `at`: not past it, unless the clock had already passed it before this run. */
function capped(elapsed, before, at) {
  const limit = Math.round(Number(at));
  return at === undefined || at === null || !Number.isFinite(limit) || before >= limit ? elapsed : Math.min(elapsed, limit);
}

/**
 * Match clock: start (the match goes live), pause or reset. The running time is clockElapsed + (now − clockStartedAt).
 * A pause may name the second it belongs to (`at`, e.g. half time): the elapsed time stops there even when the pause
 * arrives late (a throttled background tab).
 */
async function clock(strapi, matchId, action, at) {
  const match = await loadMatch(strapi, matchId);
  if (action === 'start') startable(match);
  const now = new Date();
  const running = match.clockStartedAt ? Math.round((now - new Date(match.clockStartedAt)) / 1000) : 0;
  const data =
    action === 'start'
      ? {
          clockStartedAt: match.clockStartedAt ?? now.toISOString(),
          ...(match.status === 'scheduled' ? { status: 'live', homeScore: match.homeScore ?? 0, awayScore: match.awayScore ?? 0 } : {}),
        }
      : action === 'pause'
        ? { clockStartedAt: null, clockElapsed: capped((match.clockElapsed ?? 0) + running, match.clockElapsed ?? 0, at) }
        : action === 'reset'
          ? { clockStartedAt: null, clockElapsed: 0 }
          : null;
  if (!data) throw new TournamentError('Aktion muss start, pause oder reset sein.', 400);
  return strapi.documents(UID.match).update({ documentId: matchId, data });
}

/** The tournaments for the admin list (drafts too), newest first, with the number of teams and matches. */
async function overview(strapi) {
  const tournaments = await strapi.documents(UID.tournament).findMany({
    fields: ['slug', 'name', 'sport', 'status', 'date', 'venue', 'canteen'],
    sort: ['date:desc', 'id:desc'],
    limit: -1,
  });
  const count = (uid, documentId, where = {}) => strapi.db.query(uid).count({ where: { tournament: { documentId }, ...where } });
  return Promise.all(
    tournaments.map(async ({ documentId, slug, name, sport, status, date, venue, canteen }) => {
      const [teams, matches, finished, live] = await Promise.all([
        count(UID.team, documentId),
        count(UID.match, documentId),
        count(UID.match, documentId, { status: 'finished' }),
        count(UID.match, documentId, { status: 'live' }),
      ]);
      return { documentId, slug, name, sport, status, date, venue, canteen: canteen ?? false, teams, matches, finished, live };
    })
  );
}

// Kantinenwertung

/** Tournaments with a Kantinenwertung, newest first (start page of the canteen staff). */
async function canteenOverview(strapi) {
  const tournaments = await strapi.documents(UID.tournament).findMany({
    filters: { canteen: true },
    fields: ['slug', 'name', 'status', 'date'],
    sort: ['date:desc', 'id:desc'],
    limit: -1,
  });
  return tournaments.map(({ documentId, slug, name, status, date }) => ({ documentId, slug, name, status, date }));
}

async function loadCanteen(strapi, tournamentId) {
  const data = await loadById(strapi, tournamentId);
  if (!data) throw new TournamentError('Turnier nicht gefunden.', 404);
  if (!data.tournament.canteen) throw new TournamentError('Das Turnier hat keine Kantinenwertung.', 404);
  return data;
}

/** Everything the Kantine page needs: drinks, teams, the full table (with amounts) and the latest bookings. */
async function canteen(strapi, tournamentId) {
  const data = await loadCanteen(strapi, tournamentId);
  const { tournament } = data;
  return {
    tournament: {
      id: tournament.documentId,
      slug: tournament.slug,
      name: tournament.name,
      status: tournament.status,
      currency: tournament.canteenCurrency ?? 'EUR',
      display: tournament.canteenDisplay ?? 'amounts',
    },
    teams: data.teams.map(teamRef),
    drinks: data.drinks.map((drink) => ({ id: drink.documentId, name: drink.name, price: Number(drink.price), order: drink.order ?? 0 })),
    table: canteenTable(data.teams.map(teamRef), engineBookings(data)),
    bookings: data.bookings.slice(0, 50).map((booking) => ({
      id: booking.documentId,
      team: id(booking.team),
      drink: id(booking.drink),
      quantity: booking.quantity,
      price: Number(booking.price),
      createdAt: booking.createdAt,
    })),
  };
}

/** Books `quantity` of a drink for a team, at the drink's current price. */
async function bookDrink(strapi, tournamentId, { team, drink, quantity }) {
  const data = await loadCanteen(strapi, tournamentId);
  const amount = Number(quantity ?? 1);
  if (!Number.isInteger(amount) || amount < 1 || amount > 99) throw new TournamentError('Ungültige Anzahl.', 400);
  if (!data.teams.some((entry) => entry.documentId === team)) throw new TournamentError('Team nicht im Turnier.', 400);
  const item = data.drinks.find((entry) => entry.documentId === drink);
  if (!item) throw new TournamentError('Getränk nicht im Turnier.', 400);
  const created = await strapi.documents(UID.booking).create({
    data: { tournament: tournamentId, team, drink, quantity: amount, price: Number(item.price) },
  });
  return { id: created.documentId };
}

/** Storno: removes a booking of the tournament. */
async function cancelBooking(strapi, tournamentId, bookingId) {
  const booking = await strapi.db.query(UID.booking).findOne({
    where: { documentId: bookingId, tournament: { documentId: tournamentId } },
    select: ['documentId'],
  });
  if (!booking) throw new TournamentError('Buchung nicht gefunden.', 404);
  await strapi.documents(UID.booking).delete({ documentId: bookingId });
}

/** Fills in the sport's template and a seed for "Los" when a tournament is created without them. */
function applyDefaults(data) {
  const template = preset(data.sport ?? 'football');
  const slug =
    data.slug ||
    String(data.name ?? '')
      .toLowerCase()
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .replace(/ß/g, 'ss')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  return {
    ...data,
    ...(slug ? { slug } : {}),
    scoring: data.scoring ?? template.scoring,
    tiebreakers: data.tiebreakers ?? template.tiebreakers,
    eventTypes: data.eventTypes ?? template.eventTypes,
    fields: data.fields ?? ['Feld 1'],
    seed: data.seed ?? Math.random().toString(36).slice(2, 10),
  };
}

module.exports = {
  UID,
  TournamentError,
  load,
  loadById,
  snapshot,
  overview,
  canteenOverview,
  canteen,
  bookDrink,
  cancelBooking,
  advance,
  isAdvancing,
  startDraw,
  stepDraw,
  swapKnockout,
  setKnockoutSlot,
  resetKnockoutSlot,
  swapGroupPlaces,
  setGroupPlace,
  resetGroupPlace,
  swapDraw,
  confirmDraw,
  resetDraw,
  reschedule,
  swapMatches,
  importRegistrations,
  addEvent,
  removeEvent,
  clock,
  applyDefaults,
};
