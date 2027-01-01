/**
 * Passwords of links: how many wrong ones are allowed in an hour, and only one
 * comparison at a time for each link.
 *
 * Only a password that was compared and didn't match counts. Taking turns makes
 * the count exact: many attempts sent at once can't get ahead of it, and many
 * people with the right password don't use it up. It costs no time, because
 * comparing keeps the only thread of the server busy anyway.
 */

const config = require("../config/environment");
const { createQuota } = require("./quota");

const HOUR = 60 * 60 * 1000;
const figure = (max) => (config.env.isDevelopment ? 1000 : max);

const wrongByAddress = createQuota({ windowMs: HOUR, max: figure(5) });
// The one that stops guessing, wherever it comes from
const wrongByLink = createQuota({ windowMs: HOUR, max: figure(20) });

// Link -> the last one waiting for its turn
const queues = new Map();
const inTurn = (linkId, task) => {
  const turn = (queues.get(linkId) ?? Promise.resolve()).then(task);
  const done = turn.catch(() => {}).then(() => {
    if (queues.get(linkId) === done) queues.delete(linkId);
  });
  queues.set(linkId, done);
  return turn;
};

/**
 * @param {{ linkId: number, address: string, compare: () => Promise<boolean> }} attempt
 * @returns {Promise<"right" | "wrong" | "address_limit" | "link_limit">}
 */
const tryPassword = ({ linkId, address, compare }) =>
  inTurn(linkId, async () => {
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
