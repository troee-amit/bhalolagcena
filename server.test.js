'use strict';

/*
 * সার্ভারের সংযোগ ও HTTP পরীক্ষা।
 * socket.io প্যাকেজ না থাকলেও চলে — এখানে একটা নকল socket.io বসানো হয়েছে,
 * যাতে server.js কীভাবে ইভেন্টগুলো ইঞ্জিনের সাথে জোড়ে তা যাচাই করা যায়।
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const Module = require('node:module');

class FakeServer {
  constructor(httpServer, opts) {
    this.opts = opts;
    this.handlers = {};
    FakeServer.last = this;
  }
  on(ev, fn) {
    this.handlers[ev] = fn;
  }
  close(cb) {
    if (cb) cb();
  }
}

const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'socket.io') return { Server: FakeServer };
  return origLoad.call(this, request, ...rest);
};
const { start } = require('./server');
Module._load = origLoad;

function fakeSocket(id, deviceId) {
  const handlers = {};
  const sent = [];
  return {
    id,
    handshake: { auth: { deviceId } },
    on: (ev, fn) => { handlers[ev] = fn; },
    emit: (ev, payload) => sent.push([ev, payload]),
    trigger: (ev, data) => handlers[ev] && handlers[ev](data),
    sent,
  };
}

function get(port, path) {
  return new Promise((resolve, reject) => {
    http.get({ port, path, host: '127.0.0.1' }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

test('server.js: HTTP পেজ, নিরাপত্তা হেডার ও সকেট-ইঞ্জিন সংযোগ ঠিকঠাক', async () => {
  const app = start(0);
  await new Promise((r) => app.httpServer.once('listening', r));
  const port = app.httpServer.address().port;
  try {
    // স্ট্যাটিক ফাইল
    const home = await get(port, '/');
    assert.equal(home.status, 200);
    assert.match(home.headers['content-type'], /text\/html/);
    assert.match(home.body, /Bhalolagcena/);
    assert.equal(home.headers['x-content-type-options'], 'nosniff');
    assert.match(home.headers['content-security-policy'], /script-src 'self'/);
    for (const f of ['/app.js', '/style.css', '/i18n.js']) assert.equal((await get(port, f)).status, 200, f);
    assert.equal((await get(port, '/healthz')).body, 'ok');
    const countries = JSON.parse((await get(port, '/countries.json')).body);
    assert.ok(countries.some((c) => c.code === 'BD'));
    assert.deepEqual(Object.keys(JSON.parse((await get(port, '/stats')).body)).sort(), ['online', 'queued', 'rooms']);

    // পাথ ট্রাভার্সাল আটকায়
    assert.equal((await get(port, '/../package.json')).status === 200 && /socket\.io/.test((await get(port, '/../package.json')).body), false);
    assert.notEqual((await get(port, '/%2e%2e/%2e%2e/etc/passwd')).status, 200);
    assert.equal((await get(port, '/nope.txt')).status, 404);
    // সার্ভারের কোড ও কনফিগ ফাইল ব্রাউজারে পাওয়া যায় না
    for (const f of ['/server.js', '/engine.js', '/filter.js', '/package.json', '/README.md', '/engine.test.js']) {
      assert.equal((await get(port, f)).status, 404, f);
    }

    // সকেট ইভেন্ট ইঞ্জিনে পৌঁছায়
    assert.equal(FakeServer.last.opts.maxHttpBufferSize, 16 * 1024);
    const connect = FakeServer.last.handlers.connection;
    const s1 = fakeSocket('s1', 'device-aaaaaaaa-1');
    const s2 = fakeSocket('s2', 'device-bbbbbbbb-2');
    connect(s1);
    connect(s2);
    const prof = { age: 21, gender: 'female', country: 'BD', genderPref: 'any', countryPref: 'any', interests: ['music'] };
    s1.trigger('find', prof);
    s2.trigger('find', Object.assign({}, prof, { gender: 'male' }));
    assert.ok(s1.sent.some((x) => x[0] === 'matched'));
    assert.ok(s2.sent.some((x) => x[0] === 'matched'));
    s1.trigger('msg', { text: 'হ্যালো', cid: 'a1' });
    assert.equal(s2.sent.filter((x) => x[0] === 'msg').pop()[1].text, 'হ্যালো');
    assert.equal(app.engine.stats().rooms, 1);

    // ইঞ্জিনে ভুল ঘটলেও সার্ভার ক্র্যাশ করে না
    assert.doesNotThrow(() => s1.trigger('msg', null));
    s2.trigger('disconnect');
    assert.ok(s1.sent.some((x) => x[0] === 'partner_left'));
    assert.equal(app.engine.stats().rooms, 0);
  } finally {
    await new Promise((r) => app.stop(r));
    await new Promise((r) => app.httpServer.close(r));
  }
});
