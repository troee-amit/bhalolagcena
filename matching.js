'use strict';

/*
 * ম্যাচিংয়ের নিয়ম
 *  - ১৮-র নিচের (minor) ও ১৮+ (adult) কখনো একে অপরের সাথে মিলবে না
 *  - প্রথম ১২ সেকেন্ড শুধু একই বয়সী; তারপর ±২ বছর (কিন্তু ১৮-র সীমা কখনো পার হবে না)
 *  - জেন্ডার পছন্দ ও "শুধু আমার দেশ" পছন্দ দুই পক্ষেরই মানতে হবে
 *  - ব্লক করা বা একই ডিভাইসের দুজন মিলবে না
 *  - একই ধরনের আগ্রহ (interest) থাকলে অগ্রাধিকার পাবে
 */

const ADULT_AGE = 18;

const DEFAULTS = {
  sameAgeWaitMs: 12000, // এত সময় অপেক্ষার পর বয়সের পরিসর বাড়বে
  ageTolerance: 2, // ± কত বছর
  rematchWaitMs: 30000, // আগের পার্টনারের সাথে আবার মিলতে হলে এত সময় অপেক্ষা করতে হবে
};

function ageGroup(age) {
  return age >= ADULT_AGE ? 'adult' : 'minor';
}

function prefOk(pref, gender) {
  return pref === 'any' || pref === gender;
}

function sharedInterests(a, b) {
  const set = new Set(b.profile.interests);
  return a.profile.interests.filter((i) => set.has(i));
}

// দুজন মিলতে পারে কি না। পারলে স্কোর (বড় = ভালো), না পারলে null।
function evaluate(a, b, now, opts) {
  const o = Object.assign({}, DEFAULTS, opts);
  const pa = a.profile;
  const pb = b.profile;

  if (a === b || a.deviceId === b.deviceId) return null;
  if (ageGroup(pa.age) !== ageGroup(pb.age)) return null;

  // যে বেশিক্ষণ অপেক্ষা করছে, তার অপেক্ষার সময়ই ধরা হয় — এতে ম্যাচ দ্রুত হয়
  const maxWait = Math.max(now - a.queuedAt, now - b.queuedAt);
  const tolerance = maxWait >= o.sameAgeWaitMs ? o.ageTolerance : 0;
  const diff = Math.abs(pa.age - pb.age);
  if (diff > tolerance) return null;

  if (!prefOk(pa.genderPref, pb.gender) || !prefOk(pb.genderPref, pa.gender)) return null;
  if ((pa.countryPref === 'same' || pb.countryPref === 'same') && pa.country !== pb.country) {
    return null;
  }
  if (o.isBlocked && o.isBlocked(a, b)) return null;

  const recent = a.lastPartnerDevice === b.deviceId || b.lastPartnerDevice === a.deviceId;
  if (recent && maxWait < o.rematchWaitMs) return null;

  return -diff * 10 + sharedInterests(a, b).length * 3;
}

// pool থেকে user-এর সেরা সঙ্গী খুঁজে দেয় (না পেলে null)
function findMatch(user, pool, now, opts) {
  let best = null;
  let bestScore = -Infinity;
  for (const other of pool) {
    const score = evaluate(user, other, now, opts);
    if (score !== null && score > bestScore) {
      best = other;
      bestScore = score;
    }
  }
  return best;
}

module.exports = { ageGroup, evaluate, findMatch, sharedInterests, DEFAULTS, ADULT_AGE };
