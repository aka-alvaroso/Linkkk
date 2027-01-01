/**
 * Helpers to try the limits with the figures of production. The test has to
 * replace the configuration itself:
 *
 *   jest.mock('../v2/config/environment', () => require('./productionLimits').config());
 */

const http = require('http');
const { throughCloudflare } = require('./throughCloudflare');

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
  const name = `figures_${Date.now().toString(36)}_${++people}`;
  return require('./helpers').createTestUser(name, `${name}@test.com`);
};

// One server and a few connections for the thousands of requests of these tests:
// with a new one for each, the computer runs out of ports.
const agent = new http.Agent({ keepAlive: true, maxSockets: 40 });
let listening;
const listen = () =>
  (listening ??= new Promise((resolve) => {
    const server = http.createServer(require('./helpers').app).listen(0, '127.0.0.1', () => resolve(server));
  }));
const close = async () => {
  agent.destroy();
  if (listening) (await listening).close();
};

const send = async (method, path, headers, body) => {
  const { port } = (await listen()).address();
  const text = body && JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const sent = http.request(
      {
        agent,
        host: '127.0.0.1',
        port,
        method,
        path,
        headers: {
          ...headers,
          ...(text && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) }),
        },
      },
      (response) => {
        const parts = [];
        response.on('data', (part) => parts.push(part));
        response.on('error', reject);
        response.on('end', () => {
          const answer = Buffer.concat(parts).toString();
          const isJson = /json/.test(response.headers['content-type']);
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: isJson ? JSON.parse(answer) : answer,
          });
        });
      }
    );
    sent.on('error', reject);
    sent.end(text);
  });
};

/** A request of the site, the way it arrives in production. */
const call = (method, path, { ip, token, body, ...headers }) =>
  send(
    method.toUpperCase(),
    path,
    { ...throughCloudflare(ip), Origin: ORIGIN, ...(token && { Cookie: `token=${token}` }), ...headers },
    body
  );

module.exports = { config, repeat, tally, ORIGIN, newIp, newAccount, send, call, close };
