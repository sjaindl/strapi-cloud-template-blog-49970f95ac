'use strict';

/**
 * chatbot controller.
 *
 * GET /api/chatbot/:topic answers the tools of the HV TDP Assistant (Flowise, DEPLOY-VPS.md 5d) with plain text, one
 * line per entry: the public REST API returns the same data as JSON with ids and timestamps, which costs the LLM
 * about four times as many tokens. `tabelle`, `torschuetzen` and `spiele` take `?saison=2025-2026` (default: the
 * newest season with entries, `alle` for every season). Answers are cached for a minute.
 */

const CACHE_MS = 60 * 1000;
const cache = new Map(); // topic|saison → { text, expiresAt }

const fullName = (person) => [person?.firstName, person?.lastName].filter(Boolean).join(' ');

/** 2026-11-14 → 14.11.2026 */
const formatDate = (date) => (date ? date.split('-').reverse().join('.') : '');

const formatPrice = (price) => `${Number(price).toFixed(2).replace('.', ',')} €`;

/** 2025/26, 2025-26, 2025/2026 → 2025-2026; anything else unchanged. */
const normalizeSeason = (value) => {
  const match = /^(\d{4})\s*[-/]\s*(\d{2}|\d{4})$/.exec(value);
  return match ? `${match[1]}-${match[2].length === 2 ? match[1].slice(0, 2) + match[2] : match[2]}` : value;
};

const findAll = (uid, params) => strapi.documents(uid).findMany({ limit: -1, ...params });

const lines = (title, rows) => [`# ${title}`, ...rows].join('\n');

/** Rows of one season (default: the newest season that has rows), headed by the season and the available ones. */
const bySeason = (title, columns, entries, saison, toRow) => {
  const seasons = [...new Set(entries.map((entry) => entry.season?.key).filter(Boolean))].sort().reverse();
  const selected = saison === 'alle' ? seasons : [saison || seasons[0]];
  if (!seasons.includes(selected[0])) {
    return null;
  }
  const rows = selected.flatMap((key) => [
    ...(saison === 'alle' ? [`## Saison ${key}`] : []),
    ...entries.filter((entry) => entry.season?.key === key).map(toRow),
  ]);
  const heading = saison === 'alle' ? `${title}, alle Saisonen` : `${title}, Saison ${selected[0]}`;
  return lines(`${heading} (verfügbar: ${seasons.join(', ')})`, [columns, ...rows]);
};

const goalScorers = (goals) =>
  (goals ?? [])
    .map((goal) => {
      const name = goal.player ? fullName(goal.player) : goal.name;
      return goal.count > 1 ? `${name} ${goal.count}` : name;
    })
    .join(', ');

const TOPICS = {
  async spieler() {
    const players = await findAll('api::player.player', {
      fields: ['firstName', 'lastName', 'position', 'squad', 'games', 'goals', 'memberSinceYear', 'leftYear'],
      sort: ['squad:asc', 'lastName:asc'],
    });
    return lines(
      'Spieler: Name | Status (Kader, Aktiv, Ehemalig) | Position | Spiele | Tore | im Verein',
      players.map((p) =>
        [
          fullName(p),
          p.squad,
          p.position ?? '-',
          p.games ?? 0,
          p.goals ?? 0,
          p.memberSinceYear ? `${p.memberSinceYear}–${p.leftYear ?? 'heute'}` : '-',
        ].join(' | '),
      ),
    );
  },

  async vorstand() {
    const board = await findAll('api::board-member.board-member', { sort: ['order:asc'] });
    return lines('Vorstand: Funktion: Name', board.map((b) => `${b.function}: ${fullName(b)}`));
  },

  async mitglieder() {
    const members = await findAll('api::member.member', { sort: ['type:asc', 'lastName:asc'] });
    return lines('Mitglieder: Name | Art (Aktiv, Fördernd, Kids)', members.map((m) => `${fullName(m)} | ${m.type}`));
  },

  async spenden() {
    const donations = await findAll('api::donation.donation', { sort: ['date:desc'] });
    return lines(
      'Matchballspenden, neueste zuerst: Datum | Spiel | Spender',
      donations.map((d) => [formatDate(d.date), d.game, d.donator].join(' | ')),
    );
  },

  async pappfans() {
    const fans = await findAll('api::papp-fan.papp-fan', { sort: ['order:asc'] });
    return lines('Pappfans (Fans als Pappfiguren auf der Tribüne)', fans.map((f) => f.name));
  },

  async fanshop() {
    const items = await findAll('api::shop-item.shop-item', {
      sort: ['order:asc'],
      populate: { optionGroups: { populate: ['choices'] } },
    });
    return lines(
      'Fanshop: Artikel | Kategorie | Preis | Optionen',
      items.map((item) => {
        const options = (item.optionGroups ?? [])
          .map((group) => {
            const choices = (group.choices ?? [])
              .map((c) => (Number(c.price) ? `${c.label} (${formatPrice(c.price)})` : c.label))
              .join(', ');
            return choices ? `${group.label}: ${choices}` : group.label;
          })
          .join('; ');
        const price = item.price != null ? formatPrice(item.price) : '-';
        return [item.name, item.category, item.priceNote ? `${price} (${item.priceNote})` : price, options || '-'].join(
          ' | ',
        );
      }),
    );
  },

  async veranstaltungen() {
    const albums = await findAll('api::album.album', { fields: ['name', 'year', 'date'], sort: ['date:desc'] });
    return lines(
      'Vereinsveranstaltungen (Fotoalben), neueste zuerst: Datum | Name',
      albums.map((a) => `${formatDate(a.date) || a.year} | ${a.name}`),
    );
  },

  async tabelle(saison) {
    const standings = await findAll('api::standing.standing', {
      populate: { season: { fields: ['key'] } },
      sort: ['place:asc'],
    });
    return bySeason('Tabelle', 'Platz | Team | Spiele | S-U-N | Tore | Punkte', standings, saison, (s) =>
      [s.place, s.team, s.games, `${s.wins}-${s.draws}-${s.losses}`, `${s.goalsFor}:${s.goalsAgainst}`, s.points].join(
        ' | ',
      ),
    );
  },

  async torschuetzen(saison) {
    const scorers = await findAll('api::scorer.scorer', {
      fields: ['name', 'goals'],
      populate: { season: { fields: ['key'] }, player: { fields: ['firstName', 'lastName'] } },
      sort: ['goals:desc'],
    });
    return bySeason('Torschützen des HV TDP', 'Name | Tore', scorers, saison, (s) =>
      `${s.player ? fullName(s.player) : s.name} | ${s.goals}`,
    );
  },

  async spiele(saison) {
    const matches = await findAll('api::match.match', {
      fields: [
        'competition',
        'round',
        'stage',
        'title',
        'date',
        'homeTeam',
        'awayTeam',
        'homeScore',
        'awayScore',
        'additionalInfo',
      ],
      populate: {
        season: { fields: ['key'] },
        goals: { populate: { player: { fields: ['firstName', 'lastName'] } } },
      },
      sort: ['date:desc', 'round:desc'],
    });
    const columns = 'Datum Bewerb: Heim Ergebnis Gast (Tore des HV TDP)';
    return bySeason('Spiele, neueste zuerst', columns, matches, saison, (m) => {
      const when = formatDate(m.date) || (m.round ? `Runde ${m.round}` : '');
      const competition = [m.competition, m.round && m.date ? `R${m.round}` : null, m.stage, m.title]
        .filter(Boolean)
        .join(' ');
      const result = m.homeScore != null && m.awayScore != null ? `${m.homeScore}:${m.awayScore}` : '-:-';
      const goals = goalScorers(m.goals);
      return [
        `${when} ${competition}: ${m.homeTeam} ${result} ${m.awayTeam}`.trim(),
        goals ? `(Tore: ${goals})` : '',
        m.additionalInfo ? `– ${m.additionalInfo}` : '',
      ]
        .filter(Boolean)
        .join(' ');
    });
  },
};

module.exports = {
  /** GET /api/chatbot/:topic[?saison=2025-2026|alle] → text/plain */
  async topic(ctx) {
    const { topic } = ctx.params;
    const load = TOPICS[topic];
    if (!load) {
      return ctx.notFound(`Unbekanntes Thema. Verfügbar: ${Object.keys(TOPICS).join(', ')}`);
    }
    const saison = typeof ctx.query.saison === 'string' ? normalizeSeason(ctx.query.saison.trim().toLowerCase()) : '';
    const key = `${topic}|${saison}`;
    let entry = cache.get(key);
    if (!entry || entry.expiresAt < Date.now()) {
      const text = await load(saison);
      if (text === null) {
        return ctx.notFound(`Keine Daten für Saison ${saison}.`);
      }
      entry = { text, expiresAt: Date.now() + CACHE_MS };
      cache.set(key, entry);
    }
    ctx.type = 'text/plain; charset=utf-8';
    ctx.set('Cache-Control', 'public, max-age=60');
    ctx.body = entry.text;
  },
};
