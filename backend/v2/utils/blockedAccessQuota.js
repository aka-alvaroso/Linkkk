/**
 * Limits how many blocked accesses are saved, so reloading a blocked link
 * over and over can't fill the database. The visitor is blocked either way:
 * this only decides whether the attempt is written down.
 *
 * In memory only (the backend runs as a single process): a restart starts the
 * count again.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const MAX_PER_IP_AND_LINK = 5; // per hour
const MAX_PER_LINK = 200; // per 24 hours
const MAX_TOTAL = 5000; // per 24 hours

// Saved attempts of the last 24 hours, oldest first. Never longer than MAX_TOTAL.
let saved = [];
let alertedAt = null;

/**
 * Takes a slot when there is one. Synchronous on purpose: simultaneous
 * requests can't all see the same free slot. The slot stays taken while the
 * attempt is being saved; `release` gives it back if that fails.
 *
 * `alert` is true when the total has run out and it wasn't notified in the
 * last 24 hours.
 *
 * @param {{ linkId: number, ip: string }} attempt - `ip` identifies the visitor (see networkKey)
 * @returns {{ allowed: boolean, alert: boolean, release?: () => void }}
 */
const claimBlockedAccess = ({ linkId, ip }, now = Date.now()) => {
  const firstRecent = saved.findIndex((entry) => now - entry.ts < DAY_MS);
  if (firstRecent !== 0) saved = firstRecent === -1 ? [] : saved.slice(firstRecent);

  if (saved.length >= MAX_TOTAL) {
    const alert = alertedAt === null || now - alertedAt >= DAY_MS;
    if (alert) alertedAt = now;
    return { allowed: false, alert };
  }

  let fromLink = 0;
  let fromIp = 0;
  for (const entry of saved) {
    if (entry.linkId !== linkId) continue;
    fromLink++;
    if (entry.ip === ip && now - entry.ts < HOUR_MS) fromIp++;
  }
  if (fromLink >= MAX_PER_LINK || fromIp >= MAX_PER_IP_AND_LINK) {
    return { allowed: false, alert: false };
  }

  const slot = { ts: now, linkId, ip };
  saved.push(slot);
  const release = () => {
    saved = saved.filter((entry) => entry !== slot);
  };
  return { allowed: true, alert: false, release };
};

const _reset = () => {
  saved = [];
  alertedAt = null;
};

module.exports = { claimBlockedAccess, MAX_TOTAL, _reset };
