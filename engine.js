'use strict';

/*
 * চ্যাটের মূল লজিক (সকেটের সাথে সরাসরি জড়িত নয়, তাই আলাদাভাবে টেস্ট করা যায়)।
 *
 * প্রতিটি সংযোগ (conn) একটা অবজেক্ট: { id, send(event, payload) }
 * সব ডেটা মেমোরিতে থাকে — সার্ভার রিস্টার্ট হলে ব্যান/ব্লকের তালিকা মুছে যায়।
 */

const { checkText, containsProfanity } = require('./filter');
const { findMatch, ageGroup, sharedInterests, DEFAULTS: MATCH_DEFAULTS } = require('./matching');
const { COUNTRY_CODES } = require('./countries');

const GENDERS = ['male', 'female', 'other'];
const GENDER_PREFS = ['any', 'male', 'female'];
const COUNTRY_PREFS = ['any', 'same'];
const INTERESTS = ['music', 'sports', 'study', 'movies', 'gaming', 'travel', 'food', 'tech', 'books', 'art'];
const REACTIONS = ['❤️', '😂', '👍', '😮', '😢'];
const REPORT_REASONS = ['sexual', 'abuse', 'spam', 'scam', 'threat', 'other'];
const SPEED_MINUTES = [5, 10];
const ICEBREAKER_COUNT = 12; // ক্লায়েন্টে অন্তত এতগুলো প্রশ্ন আছে (না থাকলে ঘুরে ঘুরে দেখায়)

const CFG = {
  MIN_AGE: 13,
  MAX_AGE: 80,
  MAX_MSG_LEN: 500,
  RATE_CAPACITY: 5, // একসাথে সর্বোচ্চ ৫টা মেসেজ, তারপর প্রতি সেকেন্ডে ১টা
  RATE_REFILL_MS: 1000,
  MUTE_MS: 30 * 1000,
  RATE_VIOLATIONS_FOR_MUTE: 5,
  STRIKE_WINDOW_MS: 10 * 60 * 1000, // খারাপ মেসেজের "স্ট্রাইক" গণনার সময়
  STRIKE_LIMIT: 4,
  STRIKE_BAN_MS: 10 * 60 * 1000,
  REPORT_WINDOW_MS: 24 * 60 * 60 * 1000,
  REPORT_LIMIT: 3, // ৩ জন আলাদা মানুষ রিপোর্ট করলে অটো-ব্যান
  BAN_LADDER_MS: [30 * 60 * 1000, 2 * 60 * 60 * 1000, 24 * 60 * 60 * 1000],
  BAN_MEMORY_MS: 7 * 24 * 60 * 60 * 1000,
  REPORT_GRACE_MS: 2 * 60 * 1000, // চ্যাট শেষের পর এত সময় পর্যন্ত রিপোর্ট করা যাবে
  REVEAL_MAX: 40,
  MAX_BLOCKS_PER_DEVICE: 200,
  ONLINE_BROADCAST_MS: 3000,
  CLEANUP_MS: 60 * 1000,
};

const CLIENT_EVENTS = [
  'find', 'next', 'leave', 'msg', 'typing', 'react', 'report', 'block',
  'speed_propose', 'speed_answer', 'speed_cancel', 'reveal_submit', 'reveal_cancel',
];

function randomId() {
  return 'g' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
}
function validDeviceId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(id);
}
function strLen(s) {
  return [...s].length;
}

class Engine {
  constructor(opts = {}) {
    this.cfg = Object.assign({}, CFG, opts.cfg);
    this.matchOpts = Object.assign({}, MATCH_DEFAULTS, opts.match);
    this.now = opts.now || Date.now;
    this.rand = opts.rand || Math.random;

    this.users = new Map(); // conn.id -> user
    this.queue = [];
    this.rooms = new Map();
    this.nextRoomId = 1;

    this.bans = new Map(); // deviceId -> { until, level }
    this.reports = new Map(); // deviceId -> [{ by, at }]
    this.blocks = new Map(); // deviceId -> Set(deviceId)
    this.strikes = new Map(); // deviceId -> [timestamps]

    this.lastOnline = -1;
    this.lastOnlineAt = 0;
    this.lastCleanupAt = this.now();

    this.handlers = {
      find: this.onFind,
      next: this.onNext,
      leave: this.onLeave,
      msg: this.onMsg,
      typing: this.onTyping,
      react: this.onReact,
      report: this.onReport,
      block: this.onBlock,
      speed_propose: this.onSpeedPropose,
      speed_answer: this.onSpeedAnswer,
      speed_cancel: this.onSpeedCancel,
      reveal_submit: this.onRevealSubmit,
      reveal_cancel: this.onRevealCancel,
    };
  }

  // ------------------------------------------------------------------ সংযোগ
  connect(conn, deviceId) {
    const now = this.now();
    const user = {
      conn,
      deviceId: validDeviceId(deviceId) ? deviceId : randomId(),
      profile: null,
      state: 'idle', // idle | queued | chatting
      room: null,
      ref: null, // সর্বশেষ চ্যাটের তথ্য (রিপোর্ট/ব্লকের জন্য)
      queuedAt: 0,
      lastPartnerDevice: null,
      bucket: { tokens: this.cfg.RATE_CAPACITY, at: now },
      rateViolations: 0,
      mutedUntil: 0,
      lastText: '',
      dupCount: 0,
      lastTypingAt: 0,
    };
    this.users.set(conn.id, user);
    this.send(user, 'online', { count: this.users.size });
    const ban = this.activeBan(user.deviceId);
    if (ban) this.send(user, 'banned', { remainingMs: ban.until - now });
    return user;
  }

  disconnect(conn) {
    const user = this.users.get(conn.id);
    if (!user) return;
    this.removeFromQueue(user);
    this.endChatBy(user);
    this.users.delete(conn.id);
  }

  handle(conn, event, data) {
    const user = this.users.get(conn.id);
    const fn = this.handlers[event];
    if (!user || !fn) return;
    const payload = data && typeof data === 'object' ? data : {};
    fn.call(this, user, payload);
  }

  send(user, event, payload) {
    try {
      user.conn.send(event, payload === undefined ? {} : payload);
    } catch (_) {
      /* সংযোগ ভেঙে গেলে উপেক্ষা */
    }
  }

  // ------------------------------------------------------------------ খোঁজা ও ম্যাচিং
  parseProfile(d) {
    const c = this.cfg;
    const age = Number(d.age);
    if (!Number.isInteger(age) || age < c.MIN_AGE || age > c.MAX_AGE) return null;
    if (!GENDERS.includes(d.gender)) return null;
    if (typeof d.country !== 'string' || !COUNTRY_CODES.has(d.country)) return null;
    const genderPref = d.genderPref === undefined ? 'any' : d.genderPref;
    const countryPref = d.countryPref === undefined ? 'any' : d.countryPref;
    if (!GENDER_PREFS.includes(genderPref) || !COUNTRY_PREFS.includes(countryPref)) return null;
    const interests = [];
    if (Array.isArray(d.interests)) {
      for (const i of d.interests) {
        if (INTERESTS.includes(i) && !interests.includes(i) && interests.length < 3) interests.push(i);
      }
    }
    return { age, gender: d.gender, country: d.country, genderPref, countryPref, interests };
  }

  onFind(user, d) {
    const ban = this.activeBan(user.deviceId);
    if (ban) return this.send(user, 'banned', { remainingMs: ban.until - this.now() });
    const profile = this.parseProfile(d);
    if (!profile) return this.send(user, 'problem', { code: 'bad_profile' });
    user.profile = profile;
    this.startSearch(user);
  }

  onNext(user) {
    const ban = this.activeBan(user.deviceId);
    if (ban) return this.send(user, 'banned', { remainingMs: ban.until - this.now() });
    if (!user.profile) return this.send(user, 'problem', { code: 'no_profile' });
    this.startSearch(user);
  }

  onLeave(user) {
    this.removeFromQueue(user);
    this.endChatBy(user);
    user.state = 'idle';
    this.send(user, 'left');
  }

  startSearch(user) {
    this.endChatBy(user);
    this.removeFromQueue(user);
    user.state = 'queued';
    user.queuedAt = this.now();
    this.queue.push(user);
    this.send(user, 'queued');
    this.matchNewcomer(user);
  }

  removeFromQueue(user) {
    const i = this.queue.indexOf(user);
    if (i >= 0) this.queue.splice(i, 1);
  }

  isBlocked(a, b) {
    const sa = this.blocks.get(a.deviceId);
    const sb = this.blocks.get(b.deviceId);
    return Boolean((sa && sa.has(b.deviceId)) || (sb && sb.has(a.deviceId)));
  }

  // নতুন যে এসেছে সে অপেক্ষমানদের মধ্য থেকে সেরা সঙ্গী বেছে নেয় (আগ্রহ মিললে বাড়তি নম্বর)
  matchNewcomer(user) {
    const now = this.now();
    const opts = Object.assign({}, this.matchOpts, { isBlocked: (a, b) => this.isBlocked(a, b) });
    const pool = this.queue.filter((o) => o !== user);
    const best = findMatch(user, pool, now, opts);
    if (best) this.createRoom(user, best);
  }

  // অপেক্ষমান সবাইকে একবার মিলিয়ে দেখে (প্রতি সেকেন্ডে চলে, কারণ সময়ের সাথে বয়সের পরিসর বাড়ে)
  matchOnce() {
    if (this.queue.length < 2) return;
    const now = this.now();
    const opts = Object.assign({}, this.matchOpts, { isBlocked: (a, b) => this.isBlocked(a, b) });
    const waiting = this.queue.slice().sort((x, y) => x.queuedAt - y.queuedAt);
    const taken = new Set();
    for (const u of waiting) {
      if (taken.has(u)) continue;
      const pool = waiting.filter((o) => o !== u && !taken.has(o));
      const best = findMatch(u, pool, now, opts);
      if (best) {
        taken.add(u);
        taken.add(best);
        this.createRoom(u, best);
      }
    }
  }

  createRoom(a, b) {
    this.removeFromQueue(a);
    this.removeFromQueue(b);
    const room = {
      id: this.nextRoomId++,
      users: [a, b],
      createdAt: this.now(),
      nextMsgId: 1,
      speed: null, // { state: 'proposed'|'active', by, minutes, endsAt }
      reveal: new Map(), // user -> text
      revealDone: false,
      closed: false,
    };
    this.rooms.set(room.id, room);
    const shared = sharedInterests(a, b);
    const icebreaker = Math.floor(this.rand() * ICEBREAKER_COUNT);
    const canReveal = ageGroup(a.profile.age) === 'adult' && ageGroup(b.profile.age) === 'adult';

    for (const [me, other] of [[a, b], [b, a]]) {
      me.room = room;
      me.state = 'chatting';
      me.lastPartnerDevice = other.deviceId;
      me.ref = { roomId: room.id, partnerDevice: other.deviceId, partnerMsgs: 0, endedAt: null, reported: false };
      this.send(me, 'matched', {
        partner: { age: other.profile.age, gender: other.profile.gender, country: other.profile.country },
        shared,
        icebreaker,
        canReveal,
      });
    }
  }

  // ------------------------------------------------------------------ রুম বন্ধ করা
  otherUser(room, user) {
    return room.users[0] === user ? room.users[1] : room.users[0];
  }

  closeRoom(room, notify) {
    if (room.closed) return;
    room.closed = true;
    this.rooms.delete(room.id);
    const now = this.now();
    for (const u of room.users) {
      u.room = null;
      if (u.state === 'chatting') u.state = 'idle';
      if (u.ref && u.ref.roomId === room.id) u.ref.endedAt = now;
    }
    if (notify) for (const u of room.users) notify(u);
  }

  // user চ্যাট ছেড়ে গেল: অন্যজনকে জানানো হয়
  endChatBy(user) {
    const room = user.room;
    if (!room) return;
    this.closeRoom(room, (u) => {
      if (u !== user) this.send(u, 'partner_left');
    });
  }

  // ------------------------------------------------------------------ মেসেজ
  takeToken(user, now) {
    const b = user.bucket;
    const refill = Math.floor((now - b.at) / this.cfg.RATE_REFILL_MS);
    if (refill > 0) {
      b.tokens = Math.min(this.cfg.RATE_CAPACITY, b.tokens + refill);
      b.at += refill * this.cfg.RATE_REFILL_MS;
    }
    if (b.tokens <= 0) return false;
    b.tokens -= 1;
    return true;
  }

  onMsg(user, d) {
    const cid = typeof d.cid === 'string' ? d.cid.slice(0, 40) : undefined;
    const blocked = (reason, extra) => this.send(user, 'msg_blocked', Object.assign({ cid, reason }, extra));
    const room = user.room;
    if (!room) return blocked('no_chat');

    let text = typeof d.text === 'string' ? d.text : '';
    text = text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!text) return;

    const now = this.now();
    if (user.mutedUntil > now) return blocked('muted', { remainingMs: user.mutedUntil - now });

    if (!this.takeToken(user, now)) {
      user.rateViolations += 1;
      if (user.rateViolations >= this.cfg.RATE_VIOLATIONS_FOR_MUTE) {
        user.rateViolations = 0;
        user.mutedUntil = now + this.cfg.MUTE_MS;
        this.send(user, 'muted', { remainingMs: this.cfg.MUTE_MS });
      }
      return blocked('rate');
    }

    if (strLen(text) > this.cfg.MAX_MSG_LEN) return blocked('too_long');

    const key = text.toLowerCase();
    if (key === user.lastText) user.dupCount += 1;
    else {
      user.lastText = key;
      user.dupCount = 1;
    }
    if (user.dupCount > 2) return blocked('duplicate');

    const res = checkText(text);
    if (!res.ok) {
      const left = this.addStrike(user.deviceId, now);
      if (left <= 0) return; // ব্যান হয়ে গেছে — banned ইভেন্ট আগেই পাঠানো হয়েছে
      return blocked(res.reason, { strikesLeft: left });
    }

    const partner = this.otherUser(room, user);
    const id = room.nextMsgId++;
    if (partner.ref && partner.ref.roomId === room.id) partner.ref.partnerMsgs += 1;
    this.send(partner, 'msg', { id, text });
    this.send(user, 'msg_ack', { cid, id });
  }

  // খারাপ মেসেজের স্ট্রাইক যোগ করে; কতগুলো সুযোগ বাকি তা ফেরত দেয়
  addStrike(deviceId, now) {
    const list = (this.strikes.get(deviceId) || []).filter((t) => now - t < this.cfg.STRIKE_WINDOW_MS);
    list.push(now);
    this.strikes.set(deviceId, list);
    const left = this.cfg.STRIKE_LIMIT - list.length;
    if (left <= 0) {
      this.strikes.delete(deviceId);
      const prev = this.bans.get(deviceId);
      this.bans.set(deviceId, { until: now + this.cfg.STRIKE_BAN_MS, level: prev ? prev.level : -1 });
      this.kickDevice(deviceId, this.cfg.STRIKE_BAN_MS);
    }
    return left;
  }

  onTyping(user, d) {
    const room = user.room;
    if (!room) return;
    const now = this.now();
    const on = Boolean(d.on);
    if (on) {
      if (now - user.lastTypingAt < 500) return;
      user.lastTypingAt = now;
    }
    this.send(this.otherUser(room, user), 'typing', { on });
  }

  onReact(user, d) {
    const room = user.room;
    if (!room) return;
    const id = Number(d.id);
    if (!Number.isInteger(id) || id < 1 || id >= room.nextMsgId) return;
    if (!REACTIONS.includes(d.emoji)) return;
    this.send(this.otherUser(room, user), 'react', { id, emoji: d.emoji });
  }

  // ------------------------------------------------------------------ রিপোর্ট, ব্লক, ব্যান
  activeBan(deviceId) {
    const b = this.bans.get(deviceId);
    return b && b.until > this.now() ? b : null;
  }

  // ঐ ডিভাইসের সব সংযোগ থেকে চ্যাট বন্ধ করে banned জানায়
  kickDevice(deviceId, remainingMs) {
    for (const u of this.users.values()) {
      if (u.deviceId !== deviceId) continue;
      this.removeFromQueue(u);
      this.endChatBy(u);
      u.state = 'idle';
      this.send(u, 'banned', { remainingMs });
    }
  }

  addBlock(by, target) {
    let set = this.blocks.get(by);
    if (!set) {
      set = new Set();
      this.blocks.set(by, set);
    }
    set.add(target);
    if (set.size > this.cfg.MAX_BLOCKS_PER_DEVICE) set.delete(set.values().next().value);
  }

  // রিপোর্ট ও ব্লকের লক্ষ্য খুঁজে বের করে (চলমান চ্যাট, অথবা এইমাত্র শেষ হওয়া চ্যাট)
  reportTarget(user) {
    const ref = user.ref;
    if (!ref) return null;
    if (ref.endedAt !== null && this.now() - ref.endedAt > this.cfg.REPORT_GRACE_MS) return null;
    return ref;
  }

  registerReport(target, by) {
    const now = this.now();
    const list = (this.reports.get(target) || []).filter((r) => now - r.at < this.cfg.REPORT_WINDOW_MS);
    if (!list.some((r) => r.by === by)) list.push({ by, at: now });
    this.reports.set(target, list);
    if (list.length >= this.cfg.REPORT_LIMIT) {
      this.reports.delete(target);
      const ladder = this.cfg.BAN_LADDER_MS;
      const prev = this.bans.get(target);
      const level = Math.min((prev ? prev.level : -1) + 1, ladder.length - 1);
      this.bans.set(target, { until: now + ladder[level], level });
      this.kickDevice(target, ladder[level]);
    }
  }

  onReport(user, d) {
    const ref = this.reportTarget(user);
    if (!ref) return this.send(user, 'problem', { code: 'no_report_target' });
    // কারণটা (d.reason) এখন শুধু যাচাই করা হয়; চাইলে এখানে ফাইল/ডাটাবেসে লগ করতে পারেন
    if (!REPORT_REASONS.includes(d.reason)) d.reason = 'other';
    if (!ref.reported) {
      ref.reported = true;
      this.addBlock(user.deviceId, ref.partnerDevice);
      // শুধু তখনই গণনা হয় যখন অভিযুক্ত অন্তত একটা মেসেজ পাঠিয়েছে (ভুয়া রিপোর্ট ঠেকাতে)
      if (ref.partnerMsgs > 0) this.registerReport(ref.partnerDevice, user.deviceId);
    }
    this.endChatBy(user);
    this.removeFromQueue(user);
    user.state = 'idle';
    this.send(user, 'report_ok');
  }

  onBlock(user) {
    const ref = this.reportTarget(user);
    if (!ref) return this.send(user, 'problem', { code: 'no_report_target' });
    this.addBlock(user.deviceId, ref.partnerDevice);
    this.endChatBy(user);
    this.removeFromQueue(user);
    user.state = 'idle';
    this.send(user, 'block_ok');
  }

  // ------------------------------------------------------------------ স্পিড চ্যাট
  onSpeedPropose(user, d) {
    const room = user.room;
    if (!room) return;
    const minutes = Number(d.minutes);
    if (!SPEED_MINUTES.includes(minutes)) return;
    if (room.speed) return this.send(user, 'problem', { code: 'speed_busy' });
    room.speed = { state: 'proposed', by: user, minutes, endsAt: 0 };
    this.send(this.otherUser(room, user), 'speed_proposed', { minutes });
    this.send(user, 'speed_pending', { minutes });
  }

  onSpeedAnswer(user, d) {
    const room = user.room;
    const sp = room && room.speed;
    if (!sp || sp.state !== 'proposed' || sp.by === user) return;
    if (d.accept) {
      sp.state = 'active';
      sp.endsAt = this.now() + sp.minutes * 60 * 1000;
      for (const u of room.users) this.send(u, 'speed_start', { minutes: sp.minutes, remainingMs: sp.minutes * 60 * 1000 });
    } else {
      room.speed = null;
      for (const u of room.users) this.send(u, 'speed_declined');
    }
  }

  onSpeedCancel(user) {
    const room = user.room;
    const sp = room && room.speed;
    if (!sp || sp.state !== 'proposed' || sp.by !== user) return;
    room.speed = null;
    for (const u of room.users) this.send(u, 'speed_declined');
  }

  // ------------------------------------------------------------------ পরিচয় শেয়ার (শুধু ১৮+, দুজনের সম্মতিতে)
  onRevealSubmit(user, d) {
    const room = user.room;
    if (!room || room.revealDone) return;
    if (!room.users.every((u) => ageGroup(u.profile.age) === 'adult')) {
      return this.send(user, 'problem', { code: 'reveal_adults_only' });
    }
    const text = typeof d.text === 'string' ? d.text.trim() : '';
    if (!text || strLen(text) > this.cfg.REVEAL_MAX) return this.send(user, 'problem', { code: 'bad_reveal' });
    if (containsProfanity(text)) return this.send(user, 'problem', { code: 'bad_reveal' });

    const partner = this.otherUser(room, user);
    room.reveal.set(user, text);
    if (room.reveal.has(partner)) {
      room.revealDone = true;
      this.send(user, 'reveal_done', { text: room.reveal.get(partner) });
      this.send(partner, 'reveal_done', { text });
    } else {
      this.send(user, 'reveal_waiting');
      this.send(partner, 'reveal_requested');
    }
  }

  onRevealCancel(user) {
    const room = user.room;
    if (!room || room.revealDone || !room.reveal.has(user)) return;
    room.reveal.delete(user);
    for (const u of room.users) this.send(u, 'reveal_cancelled');
  }

  // ------------------------------------------------------------------ ঘড়ি (প্রতি সেকেন্ডে একবার)
  tick() {
    const now = this.now();
    this.matchOnce();

    for (const room of [...this.rooms.values()]) {
      const sp = room.speed;
      if (sp && sp.state === 'active' && now >= sp.endsAt) {
        this.closeRoom(room, (u) => this.send(u, 'speed_end'));
      }
    }

    if (this.users.size !== this.lastOnline && now - this.lastOnlineAt >= this.cfg.ONLINE_BROADCAST_MS) {
      this.lastOnline = this.users.size;
      this.lastOnlineAt = now;
      for (const u of this.users.values()) this.send(u, 'online', { count: this.users.size });
    }

    if (now - this.lastCleanupAt >= this.cfg.CLEANUP_MS) {
      this.lastCleanupAt = now;
      this.cleanup(now);
    }
  }

  cleanup(now) {
    for (const [dev, list] of this.reports) {
      const keep = list.filter((r) => now - r.at < this.cfg.REPORT_WINDOW_MS);
      if (keep.length) this.reports.set(dev, keep);
      else this.reports.delete(dev);
    }
    for (const [dev, list] of this.strikes) {
      const keep = list.filter((t) => now - t < this.cfg.STRIKE_WINDOW_MS);
      if (keep.length) this.strikes.set(dev, keep);
      else this.strikes.delete(dev);
    }
    for (const [dev, b] of this.bans) {
      if (now - b.until > this.cfg.BAN_MEMORY_MS) this.bans.delete(dev);
    }
  }

  stats() {
    return { online: this.users.size, queued: this.queue.length, rooms: this.rooms.size };
  }
}

Engine.CLIENT_EVENTS = CLIENT_EVENTS;
Engine.CFG = CFG;

module.exports = { Engine, CFG, CLIENT_EVENTS, INTERESTS, REACTIONS, REPORT_REASONS, ICEBREAKER_COUNT };
