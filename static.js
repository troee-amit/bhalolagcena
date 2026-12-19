'use strict';

const fs = require('fs');
const path = require('path');
const { COUNTRIES } = require('./countries');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

// শুধু এই ফাইলগুলোই ব্রাউজারকে দেওয়া হয় (সার্ভারের কোড ফাঁস হয় না)
const PUBLIC_FILES = new Set(['/index.html', '/style.css', '/app.js', '/i18n.js']);

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function createStaticHandler(root, getStats) {
  const rootDir = path.resolve(root);
  const countriesJson = JSON.stringify(COUNTRIES);

  function reply(res, status, type, body, extra) {
    res.writeHead(status, Object.assign({ 'Content-Type': type, 'Cache-Control': 'no-cache' }, SECURITY_HEADERS, extra));
    res.end(body);
  }

  return function handler(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return reply(res, 405, 'text/plain; charset=utf-8', 'Method Not Allowed');
    }
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch (_) {
      return reply(res, 400, 'text/plain; charset=utf-8', 'Bad Request');
    }

    if (pathname === '/healthz') return reply(res, 200, 'text/plain; charset=utf-8', 'ok');
    if (pathname === '/stats' && getStats) return reply(res, 200, MIME['.json'], JSON.stringify(getStats()));
    if (pathname === '/countries.json') return reply(res, 200, MIME['.json'], countriesJson);

    if (pathname === '/') pathname = '/index.html';
    if (!PUBLIC_FILES.has(pathname)) return reply(res, 404, 'text/plain; charset=utf-8', 'Not Found');
    const file = path.join(rootDir, path.normalize(pathname));
    if (file !== rootDir && !file.startsWith(rootDir + path.sep)) {
      return reply(res, 403, 'text/plain; charset=utf-8', 'Forbidden');
    }
    fs.readFile(file, (err, data) => {
      if (err) return reply(res, 404, 'text/plain; charset=utf-8', 'Not Found');
      const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      reply(res, 200, type, req.method === 'HEAD' ? undefined : data);
    });
  };
}

module.exports = { createStaticHandler };
