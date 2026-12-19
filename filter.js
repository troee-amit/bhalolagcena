'use strict';

/*
 * মেসেজ ফিল্টার
 *  1) অশ্লীল / খারাপ শব্দ (বাংলা, ইংরেজি, বাংলিশ)
 *  2) যোগাযোগের তথ্য: লিংক, ইমেইল, @হ্যান্ডেল, ফোন নম্বর, WhatsApp/Telegram ইত্যাদি
 *
 * কোনো ফিল্টারই ১০০% নিখুঁত হয় না। নতুন শব্দ আটকাতে চাইলে নিচের তালিকায় যোগ করুন:
 *   EXACT_WORDS  -> পুরো শব্দ হুবহু মিললে আটকাবে (নিরাপদ, ভুল আটকানো কম)
 *   ROOT_WORDS   -> শব্দের ভেতরে থাকলেই আটকাবে (শুধু অনন্য, লম্বা শব্দ দিন)
 */

const ZERO_WIDTH = /[\u200b-\u200d\u2060\ufeff]/g;
const SPLIT = /[^\p{L}\p{M}\p{N}]+/u;

function baseNormalize(text) {
  let s = String(text).normalize('NFKC').replace(ZERO_WIDTH, '').toLowerCase();
  s = s.replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)));
  return s;
}

const LEET = { '@': 'a', $: 's', 0: 'o', 1: 'i', '!': 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '+': 't' };
function deLeet(s) {
  return s.replace(/[@$01!3457+]/g, (c) => LEET[c]);
}

function hasRepeat3(s) {
  return /(.)\1\1/u.test(s);
}
function collapseRepeats(s) {
  return s.replace(/(.)\1+/gu, '$1');
}

// ---------------------------------------------------------------------------
// অশ্লীল শব্দের তালিকা
// ---------------------------------------------------------------------------
const EXACT_WORDS = [
  // ইংরেজি
  'ass', 'arse', 'dick', 'dicks', 'cock', 'cocks', 'slut', 'sluts', 'whore', 'whores', 'cunt',
  'nude', 'nudes', 'sex', 'sexy', 'sexting', 'horny', 'boob', 'boobs', 'tits', 'titties',
  'nipple', 'nipples', 'cum', 'cumming', 'orgasm', 'masturbate', 'masturbation', 'jerkoff',
  'wank', 'wanker', 'dildo', 'anal', 'rape', 'rapist', 'molest', 'fap', 'xxx', 'nsfw',
  'fck', 'fuk', 'fk', 'stfu',
  // বাংলিশ
  'choda', 'chuda', 'chudi', 'chudbo', 'chudbi', 'chudir', 'chodon', 'chodna', 'chodi',
  'chudai', 'chodai', 'chudachudi', 'chodachudi', 'magi', 'magir', 'maagi', 'khanki',
  'bal', 'baal', 'baler', 'harami', 'haramir', 'beshya', 'beshyar', 'bessha', 'shuor',
  'shuorer', 'suor', 'shuyor', 'gandu', 'gaandu', 'gand', 'gaand', 'lund', 'lauda', 'loda',
  'putki', 'pudki', 'madarchod', 'behenchod',
  // বাংলা
  'চোদা', 'চোদে', 'চোদি', 'চোদন', 'চোদনা', 'চোদাচুদি', 'চোদ', 'চুদ', 'চুদা', 'চুদি', 'চুদে',
  'চুদবো', 'চুদব', 'চুদিস', 'চুদির', 'মাগি', 'মাগী', 'মাগির', 'মাগীর', 'বাল', 'বালের',
  'বেশ্যা', 'বেশ্যার', 'হারামি', 'হারামী', 'হারামির', 'শুয়োর', 'শুয়োরের', 'শুওর',
  'গান্ডু', 'গাণ্ডু', 'গান্ডুর', 'ধোন', 'ধোনের', 'পুটকি', 'পুটকির', 'পোঁদ', 'পোদ', 'পোঁদের',
  'লাওড়া', 'লাউড়া', 'সেক্স', 'সেক্সি', 'পর্ন', 'পর্নো', 'ন্যুড', 'নুড',
].map((w) => baseNormalize(w));

const ROOT_WORDS = [
  'fuck', 'motherfuck', 'shit', 'bitch', 'bastard', 'asshole', 'pussy', 'porn', 'blowjob',
  'handjob', 'madarchod', 'behenchod', 'bhenchod', 'bhosd', 'bokachod', 'bokachud',
  'haramzad', 'haramjad', 'khankir', 'khanki',
  'মাদারচোদ', 'বোকাচোদা', 'বোকাচুদা', 'হারামজাদা', 'হারামজাদি', 'খানকি', 'খানকী', 'খানকির',
].map((w) => baseNormalize(w));

const EXACT_SET = new Set(EXACT_WORDS);

function containsProfanity(text) {
  const s = deLeet(baseNormalize(text));
  const tokens = s.split(SPLIT).filter(Boolean);
  const candidates = new Set();

  // "f u c k" বা "f.u.c.k" ধরনের ফাঁক দিয়ে লেখা শব্দ ধরার জন্য একক অক্ষরের সারি জোড়া লাগাই
  let run = [];
  const flush = () => {
    if (run.length >= 3) candidates.add(run.join(''));
    run = [];
  };
  for (const tk of tokens) {
    if ([...tk].length === 1) {
      run.push(tk);
    } else {
      flush();
      candidates.add(tk);
      if (hasRepeat3(tk)) candidates.add(collapseRepeats(tk)); // "fuuuuck" -> "fuck"
    }
  }
  flush();

  for (const c of candidates) {
    if (EXACT_SET.has(c)) return true;
    for (const root of ROOT_WORDS) {
      if (c.includes(root)) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// যোগাযোগের তথ্য (লিংক, নম্বর, ইত্যাদি)
// ---------------------------------------------------------------------------
const APP_WORDS = [
  'whatsapp', 'whatsap', 'watsapp', 'telegram', 'snapchat', 'instagram', 'messenger', 'viber', 'wechat',
  'হোয়াটস', 'ওয়াটস', 'টেলিগ্রাম', 'ইনস্টাগ্রাম', 'স্ন্যাপচ্যাট',
].map((w) => baseNormalize(w));

const URL_RE =
  /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|bd|me|io|xyz|info|link|ly|gl|app|tv|cc|co)\b|\bdot\s*(com|net|org|bd)\b)/i;
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const HANDLE_RE = /(^|[\s(])@[a-z0-9_.]{3,}/i;
const PHONE_RE = /(?:\d[\s\-.()]?){9,}/;
const DIGIT_WORDS_RE =
  /(?:\b(?:zero|one|two|three|four|five|six|seven|eight|nine|oh)\b[\s,.\-]*){7,}/i;

function containsContact(text) {
  const base = baseNormalize(text);
  if (URL_RE.test(base) || EMAIL_RE.test(base) || HANDLE_RE.test(base)) return true;
  if (PHONE_RE.test(base) || DIGIT_WORDS_RE.test(base)) return true;
  for (const w of APP_WORDS) if (base.includes(w)) return true;
  return false;
}

// মেসেজ যাচাই: { ok: true } অথবা { ok: false, reason: 'profanity' | 'contact' }
function checkText(text) {
  if (containsProfanity(text)) return { ok: false, reason: 'profanity' };
  if (containsContact(text)) return { ok: false, reason: 'contact' };
  return { ok: true };
}

module.exports = { checkText, containsProfanity, containsContact };
