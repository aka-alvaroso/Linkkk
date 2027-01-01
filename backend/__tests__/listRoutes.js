// How Express 4 stores app.use('/prefix', ...)
const MOUNT = /^\^((?:\\\/[\w-]+)*)\\\/\?\(\?=\\\/\|\$\)$/;

const mountPath = (layer) => {
  if (layer.regexp.fast_slash) return '';
  const match = MOUNT.exec(layer.regexp.source);
  // Failing is on purpose: a router that cannot be read would go unchecked
  if (!match) throw new Error(`listRoutes cannot read this mount path: ${layer.regexp}`);
  return match[1].replace(/\\\//g, '/');
};

/**
 * List what an Express app answers to, read from the app itself so that a new
 * address cannot be forgotten.
 * @param {import('express').Express} app
 * @returns {{ routes: { method: string, path: string, name: string }[], mounts: string[], globals: string[] }}
 *   `mounts` are the plain functions in app.use('/path', fn), as 'path name': they
 *   are not routes, but could also answer. `globals` are the names of the ones
 *   without a path, in order: they see every request
 */
const listRoutes = (app) => {
  const routes = new Map();
  const mounts = new Set();
  const globals = [];

  const walk = (stack, prefix) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const routePath of [layer.route.path].flat()) {
          if (typeof routePath !== 'string') {
            throw new Error(`listRoutes cannot read this route path: ${routePath}`);
          }
          const path = (prefix + routePath).replace(/(.)\/$/, '$1');
          for (const verb of Object.keys(layer.route.methods)) {
            const method = verb === '_all' ? 'ALL' : verb.toUpperCase();
            const name = `${method} ${path}`;
            routes.set(name, { method, path, name });
          }
        }
      } else if (layer.handle.stack) {
        walk(layer.handle.stack, prefix + mountPath(layer));
      } else if (prefix + mountPath(layer)) {
        mounts.add(`${prefix + mountPath(layer)} ${layer.name}`);
      } else {
        globals.push(layer.name);
      }
    }
  };

  walk(app._router.stack, '');
  return { routes: [...routes.values()], mounts: [...mounts], globals };
};

/** A real address for a route: /link/:shortUrl -> /link/1 */
const exampleUrl = (path) => path.replace(/:\w+/g, '1');

module.exports = { listRoutes, exampleUrl };
