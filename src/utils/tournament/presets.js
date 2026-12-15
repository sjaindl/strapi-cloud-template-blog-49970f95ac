'use strict';

/**
 * Templates per sport: scoring, tiebreakers and event types. Applied to a new tournament that has none of
 * them set; everything can be changed afterwards in the admin.
 */

const FOOTBALL_EVENTS = [
  { key: 'goal', label: 'Tor', icon: 'sports_soccer', color: '#e60076', effect: 'goal', stat: 'Torschützen', penaltyPoints: 0 },
  { key: 'ownGoal', label: 'Eigentor', icon: 'sports_soccer', color: '#6a7282', effect: 'ownGoal', stat: null, penaltyPoints: 0 },
  { key: 'yellow', label: 'Gelbe Karte', icon: 'style', color: '#eab308', effect: 'none', stat: 'Karten', penaltyPoints: 1 },
  { key: 'blue', label: 'Blaue Karte', icon: 'crop_portrait', color: '#2563eb', effect: 'none', stat: 'Karten', penaltyPoints: 2 },
  { key: 'yellowRed', label: 'Gelb-Rote Karte', icon: 'style', color: '#f97316', effect: 'none', stat: 'Karten', penaltyPoints: 3 },
  { key: 'red', label: 'Rote Karte', icon: 'crop_portrait', color: '#ef4444', effect: 'none', stat: 'Karten', penaltyPoints: 5 },
];

const PRESETS = {
  football: {
    scoring: { pointsWin: 3, pointsDraw: 1, pointsLoss: 0, drawsAllowed: true, scoreUnit: 'Tore', setsMode: false },
    tiebreakers: ['diff', 'scored', 'headToHead', 'fairPlay', 'lots'],
    eventTypes: FOOTBALL_EVENTS,
  },
  darts: {
    scoring: { pointsWin: 2, pointsDraw: 1, pointsLoss: 0, drawsAllowed: false, scoreUnit: 'Sätze', setsMode: true },
    tiebreakers: ['diff', 'legs', 'headToHead', 'lots'],
    eventTypes: [
      { key: 'oneEighty', label: '180', icon: 'adjust', color: '#e60076', effect: 'none', stat: 'Meiste 180er', penaltyPoints: 0 },
      { key: 'highFinish', label: 'High Finish', icon: 'bolt', color: '#1f2fb8', effect: 'none', stat: 'High Finishes', penaltyPoints: 0 },
    ],
  },
  boccia: {
    scoring: { pointsWin: 2, pointsDraw: 1, pointsLoss: 0, drawsAllowed: false, scoreUnit: 'Punkte', setsMode: false },
    tiebreakers: ['diff', 'scored', 'headToHead', 'lots'],
    eventTypes: [],
  },
  other: {
    scoring: { pointsWin: 3, pointsDraw: 1, pointsLoss: 0, drawsAllowed: true, scoreUnit: 'Punkte', setsMode: false },
    tiebreakers: ['diff', 'scored', 'headToHead', 'lots'],
    eventTypes: [],
  },
};

const preset = (sport) => PRESETS[sport] ?? PRESETS.other;

module.exports = { PRESETS, preset };
