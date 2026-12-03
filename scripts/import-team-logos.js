'use strict';

/**
 * Imports the opponents' logos into the `team` collection (media library folder "Mannschaften").
 *
 * Usage:
 *   node scripts/import-team-logos.js --images <folder with the logo files>
 *
 * Team names in standings and matches are free text with varying spellings; the website matches them
 * against `name` and `aliases` (ignoring case, umlauts and punctuation, so "Fuerndoerfler" needs no alias).
 * Safe to re-run: teams are matched by name; aliases are added to the ones set in the admin, and an existing
 * logo is kept (a missing logo file never removes it).
 */

const {
  createCounter,
  createMediaUploader,
  parseArgs,
  runMigration,
  setPublicPermissions,
  upsert,
} = require('./lib/migrate-utils');

const TEAMS = [
  { name: 'GSV St. Oswald', logo: 'gsvstoswald.gif', aliases: ['GSV St. Oswald bei Plankenwarth'] },
  { name: 'HF Hirschegg', logo: 'HF Hirschegg.gif', aliases: ['HFV Hirschegg'] },
  {
    name: 'HFC Gößnitz',
    logo: 'HFC Gößnitz.gif',
    aliases: ['HFC Mein Lokal Gößnitz', 'STT Mein Lokal Gössnitz'],
  },
  { name: 'HFC Mochart', logo: 'hfcmochart.png' },
  { name: 'HFC Graz', logo: 'hfcgraz.png', aliases: ['HFC Graz 1999'] },
  { name: 'HFC Studio A', logo: 'HFC Studio A.gif', aliases: ['HFC Studio A Köflach'] },
  { name: 'FC Montagskicker', logo: 'Montagskicker.gif', aliases: ['1. FC Montagskicker', 'Montagskicker'] },
  { name: 'STT Multitask', logo: 'multitask.png' },
  { name: 'Sporting Pettersdorf II', logo: 'petersdorfII.gif' },
  { name: 'Pistorf', logo: 'pistorf.gif', aliases: ['FC Schatz Pistorf'] },
  { name: 'SK Hohenburg', logo: 'SK Hohenburg.gif' },
  { name: 'SK UP Voitsberg', logo: 'SK UP Voitsberg.gif' },
  {
    name: 'SPG HFC St. Johann',
    logo: 'spghfcpizzburgstjohann.png',
    aliases: ['FC Diner Pizzburg St. Johann', 'FC St. Johann/Köppling', 'St. Johann/Köppling'],
  },
  { name: 'STT Fürndörfler', logo: 'STT Fürndörfler.gif' },
  { name: 'STT Pichler', logo: 'STT Pichler.gif' },
  { name: 'GH Prettenthaler', logo: 'STT Prettenhaler.gif', aliases: ['STT Prettenthaler'] },
  { name: 'STT Dorfwirt Müller', logo: 'sttdorfwirtmueller.png' },
  { name: 'STT Mauser', logo: 'sttmausser.png', aliases: ['STT Mausser'] },
  { name: 'STT Mühlhuber', logo: 'sttmuehlhuberg.png' },
  { name: 'STT Wörgötter', logo: 'sttwoergoetter.png' },
  { name: 'SV Geistthal', logo: 'SV Geistthal.gif' },
  { name: 'USV St. Josef', logo: 'usvstjosef.gif', aliases: ['USV St. Josef 1B'] },
  { name: 'Aqua Line Groß St. Florian', logo: 'aqualine.png', aliases: ['Aqua-Line Groß St. Florian', 'Aqua-line', 'HC Aqua Line'] },
  { name: 'FC Holzhacker', logo: 'holzhacker.png', aliases: ['FC Holzhacker 07'] },
  { name: 'USG Berndorf', logo: 'berndorf.jpg' },
  { name: 'SG Schilcherland', logo: 'schilcherland.jpg', aliases: ['Schilcherland II', 'SG Schilcherland Stainz II'] },
  { name: 'Sportunion Hitzendorf', logo: 'hitzendorf.png', aliases: ['SV Hitzendorf 1B', 'SV Hitzendorf'] },
  { name: 'HFC Schilcher', logo: 'hfcschilcher.png' },
  { name: 'HFC Leutschach', logo: 'leutschach.jpg' },
  { name: 'FC Stainztal', logo: 'stainztal.jpg' },
  { name: 'HC Kaindorf/Oberhaag', logo: 'kaindorf.png', aliases: ['SV Kaindorf'] },
  { name: 'SK Rapid Wien', logo: 'rapidwien.png', aliases: ['SK Rapid Wien Allstars', 'Rapid Wien Allstars'] },
  {
    name: 'FK Austria Wien',
    logo: 'austriawien.png',
    aliases: ['FK Austria Wien Allstars', 'Austria Wien Allstars'],
  },
  { name: 'FC Red Bull Salzburg', logo: 'redbullsalzburg.png' },
  { name: 'SC Stainz', logo: 'scstainz.png', aliases: ['SC Stainz U17', 'SC Strasser Bau Stainz 1922'] },
  { name: 'FC Preding', logo: 'preding.png', aliases: ['FC Preding 1B', 'FC Erhart Preding'] },
  { name: 'UFC Wettmannstätten', logo: 'wettmannstaetten.png', aliases: ['UFC Wettmannstätten 1B'] },
  { name: 'SV Kitzeck', logo: 'kitzeck.png', aliases: ['SV Fresing-Kitzeck'] },
  { name: 'FV St. Andrä/Höch', logo: 'standraehoech.png', aliases: ['FV St. Andrä', 'FC St. Andrä'] },
  // The former SV Sulmtal-Koralm; its reserve played as "FC Schwanberg II".
  {
    name: 'SV Bad Schwanberg',
    logo: 'badschwanberg.png',
    aliases: ['Sulmtal-Koralm', 'Sulmtal-Koralm II', 'SV Sulmtal-Koralm', 'FC Schwanberg II'],
  },
  { name: 'FC Rossegg', logo: 'rossegg.jpg', aliases: ['SV Rossegg'] },
  { name: 'FC Superis Obervogau', logo: 'obervogau.png' },
  { name: 'HFC Gratwein-Straßengel', logo: 'gratwein.png', aliases: ['SV Gratwein-Straßengel'] },
  { name: 'STT Buschenschank Haas', logo: 'haas.jpg', aliases: ['STT Haas'] },
  { name: 'HC Pro Gralla', logo: 'gralla.jpg', aliases: ['Hobbyclub Pro Gralla'] },
  { name: 'Borussia Graz', logo: 'borussiagraz.gif', aliases: ['Borussia Graz 08'] },
];

runMigration(async () => {
  const args = parseArgs(['images']);
  const media = createMediaUploader({ images: args.images });
  const counter = createCounter();

  for (const team of TEAMS) {
    const existing = await strapi.documents('api::team.team').findFirst({ filters: { name: team.name }, populate: ['logo'] });
    const logo = await media.get(team.logo, `team ${team.name}`, `Logo ${team.name}`, { folder: 'Mannschaften' });
    // Aliases added in the admin are kept; a logo replaced in the admin is not overwritten.
    const aliases = [...new Set([...(existing?.aliases ?? '').split('\n').map((alias) => alias.trim()), ...(team.aliases ?? [])])];
    const result = await upsert(
      'api::team.team',
      { name: team.name },
      { name: team.name, aliases: aliases.filter(Boolean).join('\n') || null, logo: existing?.logo?.id ?? logo?.id ?? null }
    );
    counter.add('team', result);
  }

  await setPublicPermissions('team', ['find', 'findOne']);

  counter.report();
  await media.report();
})
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
