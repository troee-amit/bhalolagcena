'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Engine } = require('./engine');
const { checkText } = require('./filter');

// ---- সাহায্যকারী: নকল ঘড়ি ও নকল সংযোগ ----
function makeEngine(opts) {
  const clock = { t: 1_000_000 };
  const engine = new Engine(Object.assign({ now: () => clock.t, rand: () => 0.5 }, opts));
  return { engine, clock };
}

let seq = 0;
function addUser(engine, deviceId) {
  const log = [];
  const conn = { id: 'c' + ++seq, send: (e, p) => log.push([e, p]) };
  engine.connect(conn, deviceId || 'device-' + seq + '-abcdefgh');
  return {
    conn,
    log,
    emit: (e, d) => engine.handle(conn, e, d),
    last: (e) => [...log].reverse().find((x) => x[0] === e),
    all: (e) => log.filter((x) => x[0] === e),
    has: (e) => log.some((x) => x[0] === e),
  };
}

const profile = (over) =>
  Object.assign({ age: 20, gender: 'male', country: 'BD', genderPref: 'any', countryPref: 'any', interests: [] }, over);

function pair(engine, pa, pb) {
  const a = addUser(engine);
  const b = addUser(engine);
  a.emit('find', profile(pa));
  b.emit('find', profile(pb));
  return [a, b];
}

// ---------------------------------------------------------------- ম্যাচিং
test('একই বয়সী দুজন সাথে সাথে মেলে', () => {
  const { engine } = makeEngine();
  const [a, b] = pair(engine, { age: 20 }, { age: 20 });
  assert.ok(a.has('matched') && b.has('matched'));
  assert.equal(a.last('matched')[1].partner.age, 20);
});

test('বয়স আলাদা হলে প্রথম ১২ সেকেন্ড মেলে না, তারপর ±২ এ মেলে', () => {
  const { engine, clock } = makeEngine();
  const [a, b] = pair(engine, { age: 20 }, { age: 22 });
  assert.ok(!a.has('matched'));
  clock.t += 5000;
  engine.tick();
  assert.ok(!a.has('matched'));
  clock.t += 8000; // মোট ১৩ সেকেন্ড
  engine.tick();
  assert.ok(a.has('matched') && b.has('matched'));
});

test('±২ এর বেশি পার্থক্য কখনো মেলে না', () => {
  const { engine, clock } = makeEngine();
  const [a, b] = pair(engine, { age: 20 }, { age: 23 });
  clock.t += 120000;
  engine.tick();
  assert.ok(!a.has('matched') && !b.has('matched'));
});

test('১৭ ও ১৮ কখনো মেলে না (১৮-র সীমা পার হয় না)', () => {
  const { engine, clock } = makeEngine();
  const [a, b] = pair(engine, { age: 17 }, { age: 18 });
  clock.t += 300000;
  engine.tick();
  assert.ok(!a.has('matched') && !b.has('matched'));
});

test('১৭ ও ১৬ বছরের মধ্যে অপেক্ষার পর মেলে', () => {
  const { engine, clock } = makeEngine();
  const [a, b] = pair(engine, { age: 17 }, { age: 16 });
  clock.t += 13000;
  engine.tick();
  assert.ok(a.has('matched') && b.has('matched'));
});

test('জেন্ডার পছন্দ দুই পক্ষেরই মানতে হয়', () => {
  const { engine } = makeEngine();
  const [a, b] = pair(engine, { gender: 'male', genderPref: 'female' }, { gender: 'male', genderPref: 'any' });
  assert.ok(!a.has('matched'));
  const c = addUser(engine);
  c.emit('find', profile({ gender: 'female', genderPref: 'any' }));
  assert.ok(a.has('matched') && c.has('matched'));
  assert.ok(!b.has('matched'));
});

test('"শুধু আমার দেশ" পছন্দ কাজ করে', () => {
  const { engine } = makeEngine();
  const [a, b] = pair(engine, { country: 'BD', countryPref: 'same' }, { country: 'IN' });
  assert.ok(!a.has('matched') && !b.has('matched'));
  const c = addUser(engine);
  c.emit('find', profile({ country: 'BD' }));
  assert.ok(a.has('matched') && c.has('matched'));
});

test('একই আগ্রহ থাকলে অগ্রাধিকার পায় (দেরিতে এলেও)', () => {
  const { engine } = makeEngine();
  // x ও y দুজনেই মেয়ে খোঁজে, দুজনেই ছেলে — তাই নিজেদের মধ্যে মেলে না
  const y = addUser(engine);
  const x = addUser(engine);
  y.emit('find', profile({ gender: 'male', genderPref: 'female', interests: [] }));
  x.emit('find', profile({ gender: 'male', genderPref: 'female', interests: ['music'] }));
  const a = addUser(engine);
  a.emit('find', profile({ gender: 'female', interests: ['music', 'gaming'] }));
  assert.ok(x.has('matched') && a.has('matched'));
  assert.ok(!y.has('matched'));
});

test('ব্লক করা মানুষের সাথে আর মেলে না', () => {
  const { engine } = makeEngine();
  const [a, b] = pair(engine, {}, {});
  b.emit('msg', { text: 'hello', cid: '1' });
  a.emit('block');
  assert.ok(a.has('block_ok') && b.has('partner_left'));
  a.emit('next');
  b.emit('next');
  assert.ok(a.all('matched').length === 1 && b.all('matched').length === 1);
});

test('একই ডিভাইসের দুজন নিজেদের মধ্যে মেলে না', () => {
  const { engine } = makeEngine();
  const a = addUser(engine, 'same-device-0001');
  const b = addUser(engine, 'same-device-0001');
  a.emit('find', profile());
  b.emit('find', profile());
  assert.ok(!a.has('matched') && !b.has('matched'));
});

test('Next দিলে আগের পার্টনারের সাথে সাথে সাথে আবার মেলে না', () => {
  const { engine } = makeEngine();
  const [a, b] = pair(engine, {}, {});
  a.emit('next');
  b.emit('next');
  assert.equal(a.all('matched').length, 1);
});

test('প্রোফাইল ভুল হলে error আসে', () => {
  const { engine } = makeEngine();
  const a = addUser(engine);
  a.emit('find', profile({ age: 9 }));
  assert.equal(a.last('problem')[1].code, 'bad_profile');
  a.emit('find', profile({ country: 'XX' }));
  assert.equal(a.all('problem').length, 2);
  a.emit('find', profile({ gender: 'robot' }));
  assert.equal(a.all('problem').length, 3);
  assert.ok(!a.has('queued'));
});

// ---------------------------------------------------------------- মেসেজ
test('মেসেজ পৌঁছায় ও ack আসে', () => {
  const { engine } = makeEngine();
  const [a, b] = pair(engine, {}, {});
  a.emit('msg', { text: '  হ্যালো  ', cid: 'x1' });
  assert.equal(b.last('msg')[1].text, 'হ্যালো');
  assert.equal(a.last('msg_ack')[1].cid, 'x1');
  assert.equal(a.last('msg_ack')[1].id, b.last('msg')[1].id);
});

test('অশ্লীল মেসেজ আটকায় এবং ৪টা স্ট্রাইকে ব্যান হয়', () => {
  const { engine, clock } = makeEngine();
  const [a, b] = pair(engine, {}, {});
  for (let i = 0; i < 3; i++) {
    clock.t += 2000;
    a.emit('msg', { text: 'tui ekta harami ' + i, cid: 'c' + i });
    assert.equal(a.last('msg_blocked')[1].reason, 'profanity');
    assert.equal(a.last('msg_blocked')[1].strikesLeft, 3 - i);
  }
  assert.ok(!b.has('msg'));
  clock.t += 2000;
  a.emit('msg', { text: 'fuck you', cid: 'c4' });
  assert.ok(a.has('banned'));
  assert.ok(b.has('partner_left'));
  a.emit('find', profile());
  assert.equal(a.all('banned').length, 2);
});

test('মেসেজ খুব বেশি দ্রুত পাঠালে আটকায় ও মিউট হয়', () => {
  const { engine } = makeEngine();
  const [a, b] = pair(engine, {}, {});
  for (let i = 0; i < 5; i++) a.emit('msg', { text: 'm' + i, cid: 'k' + i });
  assert.equal(b.all('msg').length, 5);
  a.emit('msg', { text: 'extra', cid: 'z' });
  assert.equal(a.last('msg_blocked')[1].reason, 'rate');
  for (let i = 0; i < 5; i++) a.emit('msg', { text: 'more' + i, cid: 'y' + i });
  assert.ok(a.has('muted'));
  assert.equal(a.last('msg_blocked')[1].reason, 'muted');
});

test('একই মেসেজ বারবার পাঠানো আটকায়', () => {
  const { engine, clock } = makeEngine();
  const [a, b] = pair(engine, {}, {});
  for (let i = 0; i < 4; i++) {
    clock.t += 1500;
    a.emit('msg', { text: 'hi', cid: 'd' + i });
  }
  assert.equal(b.all('msg').length, 2);
  assert.equal(a.last('msg_blocked')[1].reason, 'duplicate');
});

test('৫০০ অক্ষরের বেশি মেসেজ আটকায়', () => {
  const { engine } = makeEngine();
  const [a, b] = pair(engine, {}, {});
  a.emit('msg', { text: 'ক'.repeat(501), cid: 'L' });
  assert.equal(a.last('msg_blocked')[1].reason, 'too_long');
  assert.ok(!b.has('msg'));
  a.emit('msg', { text: 'ক'.repeat(500), cid: 'L2' });
  assert.ok(b.has('msg'));
});

test('চ্যাটের বাইরে মেসেজ পাঠানো যায় না', () => {
  const { engine } = makeEngine();
  const a = addUser(engine);
  a.emit('msg', { text: 'hello', cid: 'q' });
  assert.equal(a.last('msg_blocked')[1].reason, 'no_chat');
});

test('অদ্ভুত ইনপুটে ক্র্যাশ করে না', () => {
  const { engine } = makeEngine();
  const [a] = pair(engine, {}, {});
  for (const bad of [null, undefined, 5, 'str', [], { text: 123 }, { text: { a: 1 } }]) {
    assert.doesNotThrow(() => a.emit('msg', bad));
    assert.doesNotThrow(() => a.emit('react', bad));
    assert.doesNotThrow(() => a.emit('find', bad));
  }
  assert.doesNotThrow(() => a.emit('no_such_event', {}));
});

test('রিঅ্যাকশন ও টাইপিং পার্টনারের কাছে যায়', () => {
  const { engine } = makeEngine();
  const [a, b] = pair(engine, {}, {});
  a.emit('msg', { text: 'hello', cid: '1' });
  const id = b.last('msg')[1].id;
  b.emit('react', { id, emoji: '❤️' });
  assert.deepEqual(a.last('react')[1], { id, emoji: '❤️' });
  b.emit('react', { id, emoji: '💩' });
  assert.equal(a.all('react').length, 1);
  b.emit('react', { id: 99, emoji: '👍' });
  assert.equal(a.all('react').length, 1);
  a.emit('typing', { on: true });
  assert.equal(b.last('typing')[1].on, true);
});

// ---------------------------------------------------------------- রিপোর্ট ও ব্যান
test('৩ জন আলাদা মানুষ রিপোর্ট করলে অটো-ব্যান, আর ব্যানের মেয়াদ বাড়ে', () => {
  const { engine, clock } = makeEngine();
  const bad = addUser(engine, 'bad-device-0001');
  for (let i = 0; i < 3; i++) {
    const r = addUser(engine);
    r.emit('find', profile());
    bad.emit('find', profile());
    assert.ok(r.has('matched'), 'round ' + i);
    bad.emit('msg', { text: 'kemon acho ' + i, cid: 'm' + i });
    clock.t += 1500;
    r.emit('report', { reason: 'abuse' });
    assert.ok(r.has('report_ok'));
  }
  assert.ok(bad.has('banned'));
  const first = bad.last('banned')[1].remainingMs;
  assert.equal(first, 30 * 60 * 1000);
  bad.emit('find', profile());
  assert.ok(bad.all('banned').length >= 2);
  clock.t += 31 * 60 * 1000;
  bad.emit('find', profile());
  assert.ok(bad.has('queued'));
});

test('একই ব্যক্তির বারবার রিপোর্ট একবারই গোনা হয়; মেসেজ না পাঠালে গোনা হয় না', () => {
  const { engine } = makeEngine();
  const [a, b] = pair(engine, {}, {});
  b.emit('msg', { text: 'hello', cid: '1' });
  a.emit('report', { reason: 'spam' });
  a.emit('report', { reason: 'spam' });
  assert.equal(engine.reports.get(b.conn && engine.users.get(b.conn.id).deviceId).length, 1);

  const { engine: e2 } = makeEngine();
  const [c, d] = pair(e2, {}, {});
  c.emit('report', { reason: 'spam' }); // d কোনো মেসেজ পাঠায়নি
  assert.equal(e2.reports.size, 0);
  assert.ok(d.has('partner_left'));
});

test('চ্যাট শেষ হওয়ার পর ২ মিনিটের মধ্যে রিপোর্ট করা যায়, তার পরে নয়', () => {
  const { engine, clock } = makeEngine();
  const [a, b] = pair(engine, {}, {});
  b.emit('msg', { text: 'hello', cid: '1' });
  b.emit('leave');
  assert.ok(a.has('partner_left'));
  clock.t += 60000;
  a.emit('report', { reason: 'abuse' });
  assert.ok(a.has('report_ok'));
  const { engine: e2, clock: c2 } = makeEngine();
  const [x, y] = pair(e2, {}, {});
  y.emit('leave');
  c2.t += 3 * 60 * 1000;
  x.emit('report', { reason: 'abuse' });
  assert.equal(x.last('problem')[1].code, 'no_report_target');
});

// ---------------------------------------------------------------- স্পিড চ্যাট
test('স্পিড চ্যাট: প্রস্তাব, সম্মতি, সময় শেষে চ্যাট বন্ধ', () => {
  const { engine, clock } = makeEngine();
  const [a, b] = pair(engine, {}, {});
  a.emit('speed_propose', { minutes: 5 });
  assert.equal(b.last('speed_proposed')[1].minutes, 5);
  a.emit('speed_answer', { accept: true }); // প্রস্তাবকারী নিজে উত্তর দিতে পারে না
  assert.ok(!a.has('speed_start'));
  b.emit('speed_answer', { accept: true });
  assert.ok(a.has('speed_start') && b.has('speed_start'));
  clock.t += 4 * 60 * 1000;
  engine.tick();
  assert.ok(!a.has('speed_end'));
  clock.t += 61 * 1000;
  engine.tick();
  assert.ok(a.has('speed_end') && b.has('speed_end'));
  a.emit('msg', { text: 'still there?', cid: 'z' });
  assert.equal(a.last('msg_blocked')[1].reason, 'no_chat');
});

test('স্পিড চ্যাট: প্রত্যাখ্যান ও বাতিল', () => {
  const { engine } = makeEngine();
  const [a, b] = pair(engine, {}, {});
  a.emit('speed_propose', { minutes: 10 });
  b.emit('speed_answer', { accept: false });
  assert.ok(a.has('speed_declined') && b.has('speed_declined'));
  a.emit('speed_propose', { minutes: 7 }); // অবৈধ সময়
  assert.ok(!b.all('speed_proposed')[1]);
  a.emit('speed_propose', { minutes: 5 });
  a.emit('speed_cancel');
  assert.equal(b.all('speed_declined').length, 2);
});

// ---------------------------------------------------------------- পরিচয় শেয়ার
test('পরিচয় শেয়ার: ১৮+ দের মধ্যে দুজনের সম্মতিতে কাজ করে', () => {
  const { engine } = makeEngine();
  const [a, b] = pair(engine, { age: 25 }, { age: 25 });
  assert.equal(a.last('matched')[1].canReveal, true);
  a.emit('reveal_submit', { text: 'rahim_99' });
  assert.ok(a.has('reveal_waiting') && b.has('reveal_requested'));
  assert.ok(!b.has('reveal_done'));
  b.emit('reveal_submit', { text: 'karim.k' });
  assert.equal(a.last('reveal_done')[1].text, 'karim.k');
  assert.equal(b.last('reveal_done')[1].text, 'rahim_99');
});

test('পরিচয় শেয়ার: ১৮-র নিচের জন্য বন্ধ', () => {
  const { engine } = makeEngine();
  const [a, b] = pair(engine, { age: 15 }, { age: 15 });
  assert.equal(a.last('matched')[1].canReveal, false);
  a.emit('reveal_submit', { text: 'myid' });
  assert.equal(a.last('problem')[1].code, 'reveal_adults_only');
  assert.ok(!b.has('reveal_requested'));
});

test('পরিচয় শেয়ার: বাতিল করা যায়', () => {
  const { engine } = makeEngine();
  const [a, b] = pair(engine, { age: 25 }, { age: 25 });
  a.emit('reveal_submit', { text: 'abc' });
  a.emit('reveal_cancel');
  assert.ok(a.has('reveal_cancelled') && b.has('reveal_cancelled'));
  b.emit('reveal_submit', { text: 'xyz' });
  assert.ok(!b.has('reveal_done'));
});

// ---------------------------------------------------------------- সংযোগ বিচ্ছিন্ন
test('একজন সংযোগ ছাড়লে অন্যজন জানতে পারে, কিউ পরিষ্কার হয়', () => {
  const { engine } = makeEngine();
  const [a, b] = pair(engine, {}, {});
  engine.disconnect(a.conn);
  assert.ok(b.has('partner_left'));
  const c = addUser(engine);
  c.emit('find', profile());
  engine.disconnect(c.conn);
  assert.equal(engine.queue.length, 0);
  assert.equal(engine.rooms.size, 0);
});

test('অনলাইন সংখ্যা পাঠায়', () => {
  const { engine, clock } = makeEngine();
  const a = addUser(engine);
  addUser(engine);
  clock.t += 4000;
  engine.tick();
  assert.equal(a.last('online')[1].count, 2);
});

// ---------------------------------------------------------------- ফিল্টার
test('ফিল্টার: খারাপ শব্দ ধরে', () => {
  const bad = [
    'fuck you', 'FUCK', 'f u c k', 'f.u.c.k', 'fuuuuck', 'fvck'.replace('v', 'u'), 'sh1t', 'you bitch',
    'tui harami', 'magir pola', 'khankir chele', 'madarchod', 'sex chat korbi?',
    'send nudes', 'তুই হারামি', 'মাগি', 'বোকাচোদা', 'চুদি তোকে', 'খানকির পোলা', 'পর্ন দেখো',
    'porn', 'a$$hole'.replace('$$', 'ss'),
  ];
  for (const t of bad) {
    assert.equal(checkText(t).ok, false, 'আটকানো উচিত: ' + t);
  }
});

test('ফিল্টার: সাধারণ কথা আটকায় না', () => {
  const good = [
    'hello kemon acho?', 'আমি ভালো আছি', 'what is your hobby', 'class assignment due today',
    'I love Scunthorpe and Essex', 'this hit the spot', 'আজ চোদ্দ তারিখ', 'মাগিয়া', 'balloon', 'বালিশ',
    'assume the best', 'my number is 5', 'I am 19 and you?', 'শুভ সকাল', 'আজকের দিনটা কেমন গেল?',
    'I scored 100 in 3 subjects 200 in 5', 'meet at 10.30 on 12-12-2026', 'bye.thanks',
  ];
  for (const t of good) {
    assert.equal(checkText(t).ok, true, 'আটকানো উচিত নয়: ' + t);
  }
});

test('ফিল্টার: যোগাযোগের তথ্য ধরে', () => {
  const contact = [
    'amar number 01712345678', 'call 017 1234 5678', '০১৭১২৩৪৫৬৭৮', '+8801712345678', 'wa.me/123',
    'visit www.example.com', 'https://t.me/abc', 'facebook.com/rahim', 'mail me at a.b@gmail.com',
    'add me @rahim_99', 'whatsapp e ay', 'telegram id den', 'ইনস্টাগ্রামে আয়', 'টেলিগ্রাম আইডি',
    'zero one seven one two three four five six', 'mysite dot com',
  ];
  for (const t of contact) {
    const r = checkText(t);
    assert.equal(r.ok, false, 'আটকানো উচিত: ' + t);
  }
});
