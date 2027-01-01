/**
 * Helpers to try the limits with the figures of production. The test has to
 * replace the configuration itself:
 *
 *   jest.mock('../v2/config/environment', () => require('./productionLimits').config());
 */

const config = () => {
  const real = jest.requireActual('../v2/config/environment');
  return { ...real, env: { ...real.env, isDevelopment: false } };
};

/** Runs `task` `times` times, a few at once, and returns the results. */
const repeat = async (times, task) => {
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < times) {
      const i = next++;
      results[i] = await task(i);
    }
  };
  await Promise.all(Array.from({ length: 10 }, worker));
  return results;
};

const tally = (values) =>
  values.reduce((counts, value) => ({ ...counts, [value]: (counts[value] || 0) + 1 }), {});

const ORIGIN = 'http://localhost:3000';

// Each test comes from its own addresses, so that they don't share a quota
let network = 0;
const newIp = () => `198.51.100.${++network}`;

let people = 0;
const newAccount = () => {
  const name = `figures_${process.pid}_${++people}`;
  return require('./helpers').createTestUser(name, `${name}@test.com`);
};

/** A request of the site, the way it arrives in production. */
const call = (method, path, { ip, token, body, ...headers }) => {
  const { throughCloudflare } = require('./throughCloudflare');
  const sent = require('supertest')(require('./helpers').app)[method](path)
    .set({ ...throughCloudflare(ip), Origin: ORIGIN, ...headers });
  if (token) sent.set('Cookie', [`token=${token}`]);
  return body ? sent.send(body) : sent;
};

module.exports = { config, repeat, tally, ORIGIN, newIp, newAccount, call };
