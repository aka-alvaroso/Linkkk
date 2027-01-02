/**
 * Passwords of links: how many wrong ones are allowed in an hour, and only one
 * comparison at a time in the whole server.
 *
 * Comparing keeps the only thread of the server busy, so several at once would not
 * end sooner.
 *
 * Only a password that was compared and didn't match counts. Taking turns makes
 * the count exact: many attempts sent at once can't get ahead of it, and many
 * people with the right password don't use it up.
 */

const config = require("../config/environment");
const { createQuota } = require("./quota");

const HOUR = 60 * 60 * 1000;
const figure = (max) => (config.env.isDevelopment ? 1000 : max);

const wrongByAddress = createQuota({ windowMs: HOUR, max: figure(10) });
// The one that stops guessing, wherever it comes from
const wrongByLink = createQuota({ windowMs: HOUR, max: figure(20) });

// Besides the one being compared
const MAX_WAITING_BY_ADDRESS = 40;
const MAX_WAITING = 60;

// Address -> its attempts. The next turn is for the first address, which then goes
// to the end: whoever sends many waits behind whoever sends one.
const waiting = new Map();
let waitingCount = 0;
let working = false;

const work = async () => {
  working = true;
  while (waiting.size) {
    const [address, own] = waiting.entries().next().value;
    const { task, resolve, reject } = own.shift();
    waiting.delete(address);
    if (own.length) waiting.set(address, own);
    waitingCount--;
    await task().then(resolve, reject);
  }
  working = false;
};

const inTurn = (address, task) =>
  new Promise((resolve, reject) => {
    const own = waiting.get(address) ?? [];
    if (waitingCount >= MAX_WAITING || own.length >= MAX_WAITING_BY_ADDRESS) return resolve("busy");

    own.push({ task, resolve, reject });
    waiting.set(address, own);
    waitingCount++;
    if (!working) work();
  });

/**
 * @param {{ linkId: number, address: string, compare: () => Promise<boolean> }} attempt
 * @returns {Promise<"right" | "wrong" | "address_limit" | "link_limit" | "busy">}
 */
const tryPassword = ({ linkId, address, compare }) =>
  inTurn(address, async () => {
    const fromAddress = `${linkId}:${address}`;
    // The address first: what it is refused doesn't count against the link
    if (wrongByAddress.isSpent(fromAddress)) return "address_limit";
    if (wrongByLink.isSpent(linkId)) return "link_limit";
    if (await compare()) return "right";

    wrongByAddress.add(fromAddress);
    wrongByLink.add(linkId);
    return "wrong";
  });

module.exports = { tryPassword };
