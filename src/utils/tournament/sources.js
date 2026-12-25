'use strict';

/**
 * Manual changes to planned places (KO slots, places of a second group stage): the new source keeps the planned
 * one in `replaces` until the place is reset.
 */

const manual = (source) => Boolean(source) && Object.hasOwn(source, 'replaces');
const plain = (source) => {
  if (!manual(source)) return source ?? null;
  const { replaces: _replaces, ...rest } = source;
  return rest;
};
/** The source the plan gave the place. */
const original = (source) => (manual(source) ? source.replaces : (source ?? null));

const canonical = (value) =>
  value && typeof value === 'object'
    ? `{${Object.keys(value)
        .sort()
        .map((key) => `${key}:${canonical(value[key])}`)
        .join(',')}}`
    : JSON.stringify(value ?? null);
const sameSource = (a, b) => canonical(plain(a)) === canonical(plain(b));

/** Keys of the matches a source waits for: the match of a winner/loser, all matches of a "rankedLoser". */
const matchKeys = (source) => {
  if (source?.type === 'winner' || source?.type === 'loser') return [source.key];
  return source?.type === 'rankedLoser' ? (source.keys ?? []) : [];
};

/** `source` for a place that was planned with `planned`: marked as manual unless it is the planned one. */
const placed = (source, planned) => (sameSource(source, planned) ? planned : { ...plain(source), replaces: planned });

module.exports = { manual, plain, original, canonical, sameSource, placed, matchKeys };
