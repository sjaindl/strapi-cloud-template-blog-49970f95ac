'use strict';

/**
 * Kantinenwertung: which team spent the most at the canteen. Pure functions; amounts are in the tournament's
 * currency (`canteenCurrency`), rounded to cents.
 */

const cents = (amount) => Math.round(Number(amount) * 100) / 100;

/**
 * teams: [{ id, name }], bookings: [{ team, quantity, price }]
 * Returns every team as { team, total, drinks, rank }: highest total first, then more drinks, then by name;
 * teams with the same total and number of drinks share a rank.
 */
function canteenTable(teams, bookings) {
  const totals = new Map(teams.map((team) => [team.id, { team: team.id, name: team.name, total: 0, drinks: 0 }]));
  for (const booking of bookings) {
    const row = totals.get(booking.team);
    if (!row) continue;
    row.total = cents(row.total + Number(booking.quantity) * Number(booking.price));
    row.drinks += Number(booking.quantity);
  }
  const rows = [...totals.values()].sort(
    (a, b) => b.total - a.total || b.drinks - a.drinks || a.name.localeCompare(b.name, 'de')
  );
  let rank = 0;
  return rows.map((row, index) => {
    const previous = rows[index - 1];
    if (!previous || previous.total !== row.total || previous.drinks !== row.drinks) rank = index + 1;
    return { team: row.team, total: row.total, drinks: row.drinks, rank };
  });
}

/**
 * The public table: `amounts` with totals and drinks, `ranking` only the order, `bars` only each team's share of
 * the highest total (0–1). Amounts never leave the server unless the tournament shows them.
 */
function publicCanteen(table, display) {
  const max = Math.max(0, ...table.map((row) => row.total));
  return {
    display,
    rows: table.map((row) => {
      if (display === 'ranking') return { team: row.team, rank: row.rank };
      if (display === 'bars') return { team: row.team, rank: row.rank, share: max ? Math.round((row.total / max) * 1000) / 1000 : 0 };
      return { team: row.team, rank: row.rank, total: row.total, drinks: row.drinks };
    }),
  };
}

module.exports = { canteenTable, publicCanteen };
