/**
 * Headers of a request that reaches the backend the way it does in production:
 * visitor -> Cloudflare -> Caddy. Caddy connects from the same machine, as the
 * test client does, and puts in X-Forwarded-For the address that reached it.
 */
const throughCloudflare = (visitorIp, { edge = '172.70.1.1', host = 'linkkk.dev' } = {}) => ({
  Host: host,
  'X-Forwarded-For': edge,
  'CF-Connecting-IP': visitorIp,
});

module.exports = { throughCloudflare };
