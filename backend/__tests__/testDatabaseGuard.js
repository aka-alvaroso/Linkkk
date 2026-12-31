/**
 * Test Database Guard
 *
 * The integration tests delete every access, link and guest session of the
 * database they run against. This refuses to start unless that database is
 * unmistakably a throwaway one: on this machine, and named "*_test" or "*_ci".
 */

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const DISPOSABLE_NAME = /^\w+_(test|ci)$/;

const refuse = (reason) => {
  throw new Error(
    `Refusing to run the integration tests: ${reason}. They delete all accesses, links and guest ` +
      'sessions, so DATABASE_URL must point to a local database whose name ends in "_test" or "_ci".'
  );
};

const assertDisposableDatabase = (databaseUrl = "") => {
  let parsed;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    // Never echo the value: it may carry credentials
    return refuse("DATABASE_URL is missing or isn't a valid URL");
  }

  if (!["postgresql:", "postgres:"].includes(parsed.protocol)) {
    return refuse("DATABASE_URL isn't a PostgreSQL URL");
  }

  // "?host=" takes precedence over the host in the URL
  if (!LOCAL_HOSTS.has(parsed.hostname) || parsed.searchParams.has("host")) {
    return refuse(`"${parsed.searchParams.get("host") || parsed.hostname}" isn't a local host`);
  }

  const name = parsed.pathname.slice(1);
  if (!DISPOSABLE_NAME.test(name)) {
    return refuse(`"${name}" isn't a test database`);
  }
};

module.exports = { assertDisposableDatabase };
