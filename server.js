// Two Strangers clone - zero-dependency Node server.
// Realtime uses Server-Sent Events (server -> browser) + plain POST (browser -> server).
// Chats live only in memory and are deleted when both people leave.
// Only a REPORTED chat is written to reports.jsonl for safety review.

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const PUBLIC = __dirname;
const PAGES = new Set(['index.html', 'terms.html', 'privacy.html']); // only these files are public
const REPORT_FILE = path.join(__dirname, 'reports.jsonl');
const GRACE_MS = 8000; // allow short reconnects before dropping a user

const clients = new Map(); // id -> { res, state, partner, room, blocked:Set, lastMsgAt, timer }
let waiting = [];          // ids waiting for a partner
const rooms = new Map();   // roomId -> { a, b, log: [] }
let roomCounter = 0;

const validId = (s) => typeof s === 'string' && /^[a-zA-Z0-9-]{8,64}$/.test(s);

function emit(id, event, data) {
  const c = clients.get(id);
  if (!c || !c.res) return;
  try { c.res.write(`event: ${event}\ndata: ${JSON.stringify(data || {})}\n\n`); } catch (_) {}
}

function onlineCount() {
  let n = 0;
  for (const c of clients.values()) if (c.res) n++;
  return n;
}

function removeWaiting(id) { waiting = waiting.filter((w) => w !== id); }

function endRoom(id, notifyPartner = true) {
  const c = clients.get(id);
  if (!c || !c.room) return;
  const room = rooms.get(c.room);
  const pid = c.partner;
  rooms.delete(c.room);
  c.room = null; c.partner = null; c.state = 'idle';
  if (pid) {
    const p = clients.get(pid);
    if (p) { p.room = null; p.partner = null; p.state = 'idle'; }
    if (notifyPartner) emit(pid, 'partner_left');
  }
  return room;
}

function tryMatch() {
  for (let i = 0; i < waiting.length; i++) {
    for (let j = i + 1; j < waiting.length; j++) {
      const A = waiting[i], B = waiting[j];
      const a = clients.get(A), b = clients.get(B);
      if (!a || !b) continue;
      if (a.blocked.has(B) || b.blocked.has(A)) continue;
      waiting = waiting.filter((w) => w !== A && w !== B);
      const roomId = 'r' + (++roomCounter);
      rooms.set(roomId, { a: A, b: B, log: [] });
      a.room = b.room = roomId; a.partner = B; b.partner = A;
      a.state = b.state = 'chatting';
      emit(A, 'matched'); emit(B, 'matched');
      return tryMatch();
    }
  }
}

function dropClient(id) {
  const c = clients.get(id);
  if (!c) return;
  endRoom(id, true);
  removeWaiting(id);
  clients.delete(id);
}

// Block phone numbers, links and social handles (rules say no personal info)
function containsPrivateInfo(text) {
  const t = text.replace(/[০-৯]/g, (d) => String(d.charCodeAt(0) - 0x09E6)); // Bangla digits -> ascii
  if (/(https?:\/\/|www\.|\.com\b|\.net\b|\.me\/|t\.me|wa\.me)/i.test(t)) return true;
  if (/\+?\d[\d\s\-().]{8,}\d/.test(t)) return true;
  return false;
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (ch) => { data += ch; if (data.length > 8000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

function serveStatic(req, res) {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  if (p === '/terms') p = '/terms.html';
  if (p === '/privacy') p = '/privacy.html';
  const name = p.replace(/^\//, '');
  if (!PAGES.has(name)) { res.writeHead(404); return res.end('Not found'); }
  const file = path.join(PUBLIC, name);
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');

  // ---- realtime stream ----
  if (req.method === 'GET' && url.pathname === '/events') {
    const id = url.searchParams.get('id');
    if (!validId(id)) { res.writeHead(400); return res.end(); }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');
    let c = clients.get(id);
    if (!c) { c = { res: null, state: 'idle', partner: null, room: null, blocked: new Set(), lastMsgAt: 0, timer: null }; clients.set(id, c); }
    if (c.timer) { clearTimeout(c.timer); c.timer = null; }
    if (c.res) { try { c.res.end(); } catch (_) {} }
    c.res = res;
    emit(id, 'hello', { online: onlineCount(), state: c.state });
    req.on('close', () => {
      const cur = clients.get(id);
      if (!cur || cur.res !== res) return;
      cur.res = null;
      cur.timer = setTimeout(() => dropClient(id), GRACE_MS);
    });
    return;
  }

  // ---- API ----
  if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
    const body = await readBody(req);
    const id = body.id;
    const c = validId(id) ? clients.get(id) : null;
    if (!c) return json(res, 400, { ok: false, error: 'no_session' });
    const action = url.pathname.slice(5);

    switch (action) {
      case 'join':
        endRoom(id, true);
        if (!waiting.includes(id)) waiting.push(id);
        c.state = 'waiting';
        tryMatch();
        return json(res, 200, { ok: true });

      case 'leave':
        endRoom(id, true); removeWaiting(id); c.state = 'idle';
        return json(res, 200, { ok: true });

      case 'send': {
        if (c.state !== 'chatting') return json(res, 409, { ok: false, error: 'not_chatting' });
        let text = String(body.text || '').trim().slice(0, 1000);
        if (!text) return json(res, 400, { ok: false, error: 'empty' });
        const now = Date.now();
        if (now - c.lastMsgAt < 300) return json(res, 429, { ok: false, error: 'slow_down' });
        c.lastMsgAt = now;
        if (containsPrivateInfo(text)) return json(res, 422, { ok: false, error: 'private_info' });
        const room = rooms.get(c.room);
        if (room) {
          room.log.push({ from: room.a === id ? 'A' : 'B', t: now, text });
          if (room.log.length > 100) room.log.shift();
        }
        emit(c.partner, 'message', { text });
        return json(res, 200, { ok: true });
      }

      case 'typing':
        if (c.state === 'chatting') emit(c.partner, 'typing', { on: !!body.on });
        return json(res, 200, { ok: true });

      case 'seen':
        if (c.state === 'chatting') emit(c.partner, 'seen');
        return json(res, 200, { ok: true });

      case 'block': {
        if (c.partner) {
          const p = clients.get(c.partner);
          c.blocked.add(c.partner);
          if (p) p.blocked.add(id);
        }
        endRoom(id, true);
        return json(res, 200, { ok: true });
      }

      case 'report': {
        const room = c.room ? rooms.get(c.room) : null;
        if (room) {
          const entry = { at: new Date().toISOString(), reason: String(body.reason || 'other').slice(0, 40), reporter: room.a === id ? 'A' : 'B', log: room.log };
          fs.appendFile(REPORT_FILE, JSON.stringify(entry) + '\n', () => {});
        }
        return json(res, 200, { ok: true });
      }
    }
    return json(res, 404, { ok: false });
  }

  if (req.method === 'GET') return serveStatic(req, res);
  res.writeHead(405); res.end();
});

setInterval(() => {
  const n = onlineCount();
  for (const [id, c] of clients) {
    if (!c.res) continue;
    try { c.res.write(': ping\n\n'); } catch (_) {}
    emit(id, 'online', { n });
  }
}, 8000);

server.listen(PORT, () => console.log(`Bhalolagcena running on http://localhost:${PORT}`));
