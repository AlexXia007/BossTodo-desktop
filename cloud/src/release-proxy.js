const http = require('node:http');
const https = require('node:https');

function registerReleaseProxy(app, origin) {
  if (!origin) return;
  const base = new URL(origin);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password
    || base.pathname !== '/' || base.search || base.hash) throw new Error('Invalid internal release origin');
  app.get('/releases/*', async (request, reply) => {
    const path = new URL(request.raw.url, 'http://local');
    const match = /^\/releases\/(?:windows-x64\/(?:current|latest\.yml)|files\/[a-f0-9-]{36}\/([^/]+))$/.exec(path.pathname);
    let filename;
    try { filename = match?.[1] ? decodeURIComponent(match[1]) : ''; } catch {}
    if (!match || filename === undefined || /[\\/\u0000-\u001f]/.test(filename)) return reply.code(404).send({ code: 'RELEASE_NOT_FOUND' });
    const headers = {};
    for (const key of ['range', 'if-range']) if (request.headers[key]) headers[key] = request.headers[key];
    const target = new URL(`${path.pathname}${path.search}`, base);
    const upstream = await new Promise((resolve, reject) => {
      const call = (base.protocol === 'https:' ? https : http).request(target, { method: request.method, headers }, resolve);
      call.once('error', reject);
      call.setTimeout(30000, () => call.destroy(new Error('Release service timeout')));
      request.raw.once('aborted', () => call.destroy());
      call.end();
    }).catch(() => null);
    if (!upstream) return reply.code(503).send({ code: 'RELEASE_SERVICE_UNAVAILABLE' });
    reply.code(upstream.statusCode);
    for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'content-disposition']) {
      if (upstream.headers[key]) reply.header(key, upstream.headers[key]);
    }
    reply.header('Cache-Control', 'no-store');
    return reply.send(upstream);
  });
}

module.exports = { registerReleaseProxy };
