const { spawn } = require('child_process');
const path = require('path');

/**
 * Run a snippet in its own node process and stop it if it takes too long, so a
 * check that never ends fails the test instead of blocking the whole suite.
 * The snippet prints its result as JSON with `done(value)`.
 * @param {string} code - Snippet, run from the backend folder
 * @param {number} [timeoutMs]
 * @returns {Promise<{ timedOut: boolean, result: any, stderr: string }>}
 */
const runIsolated = (code, timeoutMs = 5000) =>
  new Promise((resolve) => {
    const script = `
      const done = (value) => { process.stdout.write(JSON.stringify(value)); process.exit(0); };
      (async () => { ${code} })().catch((error) => { console.error(error); process.exit(1); });
    `;
    const child = spawn(process.execPath, ['--max-old-space-size=256', '-e', script], {
      cwd: path.resolve(__dirname, '..'),
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('close', () => {
      clearTimeout(timer);
      resolve({ timedOut, result: stdout ? JSON.parse(stdout) : null, stderr });
    });
  });

module.exports = { runIsolated };
