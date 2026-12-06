'use strict';

/**
 * In-process change notifications per tournament for the live stream (SSE). Strapi runs as a single pm2 process,
 * so an EventEmitter is enough. Changes are debounced: generating a schedule writes dozens of matches but sends
 * one update. The version is a counter per tournament, prefixed with the process start so clients notice restarts.
 */

const { EventEmitter } = require('events');

const DEBOUNCE_MS = 250;
const emitter = new EventEmitter();
emitter.setMaxListeners(0);
const started = Date.now().toString(36);
const pending = new Map(); // tournament documentId → number of changes
const versions = new Map(); // tournament documentId → number of changes already announced
const timers = new Map();

/** Version of the announced state; it only moves on when subscribers are told, so caches never run ahead. */
const version = (tournament) => `${started}-${versions.get(tournament) ?? 0}`;

/**
 * Marks the tournament as changed; subscribers get the new version after a short pause. Code that writes in a
 * transaction calls this once more after the commit, so the last announcement sees the committed data.
 */
function changed(tournament) {
  if (!tournament) return;
  pending.set(tournament, (pending.get(tournament) ?? 0) + 1);
  clearTimeout(timers.get(tournament));
  timers.set(
    tournament,
    setTimeout(() => {
      timers.delete(tournament);
      versions.set(tournament, pending.get(tournament));
      emitter.emit(tournament, version(tournament));
    }, DEBOUNCE_MS)
  );
}

/** Calls `listener(version)` after every change of the tournament; returns the unsubscribe function. */
function subscribe(tournament, listener) {
  emitter.on(tournament, listener);
  return () => emitter.off(tournament, listener);
}

const subscriberCount = () => emitter.eventNames().reduce((sum, name) => sum + emitter.listenerCount(name), 0);

module.exports = { changed, subscribe, version, subscriberCount };
