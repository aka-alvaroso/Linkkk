const { spawn } = require('child_process');
const net = require('net');
const os = require('os');
const path = require('path');

const BACKEND = path.resolve(__dirname, '..');
const START_TIMEOUT_MS = 20000;

// Production refuses to start without these. None of them is real.
const DUMMY_ENV = {
  FRONTEND_URL: 'https://frontend.test',
  STRIPE_SECRET_KEY: 'sk_test_dummy',
  STRIPE_WEBHOOK_SECRET: 'whsec_dummy',
  STRIPE_PRO_PRICE_ID: 'price_dummy_monthly',
  STRIPE_PRO_YEARLY_PRICE_ID: 'price_dummy_yearly',
  CLOUDINARY_CLOUD_NAME: 'dummy',
  CLOUDINARY_API_KEY: 'dummy',
  CLOUDINARY_API_SECRET: 'dummy',
};

// Only what node and the database need is inherited, so a real key in the
// developer's shell never reaches this server
const INHERITED = [
  'PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE',
  'DATABASE_URL', 'V2_AUTH_SECRET_KEY', 'V2_GUEST_SECRET_KEY',
];

// Services that would leave this machine. Empty rather than absent, because a
// .env file only fills in what is not defined.
const DISABLED = [
  'SENTRY_DSN', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'RESEND_API_KEY',
  'GOOGLE_SAFE_BROWSING_KEY', 'CLOUDINARY_URL',
];

const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

/**
 * Start the real server in its own process with NODE_ENV=production from the
 * first line, because the configuration is read only once, when it loads.
 * Its scheduled jobs are not started (see productionPreload.js).
 * @returns {Promise<{ url: string, env: object, log: string, api: object, stop: () => Promise<void> }>}
 *   `api` is what listRoutes reads from the application in production
 */
const startProductionServer = async () => {
  const port = await freePort();
  const pick = (names, value) => Object.fromEntries(names.map((name) => [name, value(name)]));
  const env = {
    ...pick(INHERITED.filter((name) => process.env[name]), (name) => process.env[name]),
    ...pick(DISABLED, () => ''),
    ...DUMMY_ENV,
    NODE_ENV: 'production',
    ENV: 'production',
    PORT: String(port),
  };

  // Started from another folder so that it does not read backend/.env
  const preload = path.join(__dirname, 'productionPreload.js');
  const args = ['--require', preload, path.join(BACKEND, 'v2.js')];
  const child = spawn(process.execPath, args, { cwd: os.tmpdir(), env });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const stop = async () => {
    child.kill('SIGKILL');
    await exited;
  };

  let output = '';
  let stdout = '';
  const started = new Promise((resolve, reject) => {
    const fail = (reason) => reject(new Error(`The production server ${reason}:\n${output}`));
    const timer = setTimeout(() => fail('did not start in time'), START_TIMEOUT_MS);
    const read = (chunk) => {
      output += chunk;
      if (output.includes(`Server running on port ${port}`)) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      read(chunk);
    });
    child.stderr.on('data', read);
    child.once('error', reject);
    child.once('exit', () => {
      clearTimeout(timer);
      fail('stopped');
    });
  });

  try {
    await started;
  } catch (error) {
    child.kill('SIGKILL');
    throw error;
  }

  const api = JSON.parse(/^API map: (.*)$/m.exec(stdout)[1]);
  return { url: `http://127.0.0.1:${port}`, env, log: output, api, stop };
};

module.exports = { startProductionServer };
