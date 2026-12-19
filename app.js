/* ব্রাউজারের দিকের কোড: স্ক্রিন, ফর্ম, চ্যাট ও সকেট ইভেন্ট। */
(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  // ---------- সেভ করা সেটিংস (localStorage বন্ধ থাকলেও ক্র্যাশ করবে না) ----------
  var store = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* উপেক্ষা */ } },
  };

  function randomHex(n) {
    var a = new Uint8Array(n);
    (window.crypto || window.msCrypto).getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  var deviceId = store.get('bl_device');
  if (!deviceId || !/^[A-Za-z0-9_-]{8,64}$/.test(deviceId)) {
    deviceId = randomHex(16);
    store.set('bl_device', deviceId);
  }

  var lang = store.get('bl_lang') === 'en' ? 'en' : 'bn';
  var theme = store.get('bl_theme') === 'light' ? 'light' : 'dark';

  // ---------- অনুবাদ ----------
  function t(key, vars) {
    var dict = window.I18N[lang];
    var s = dict[key];
    if (s === undefined) s = window.I18N.bn[key];
    if (s === undefined) s = key;
    if (vars) for (var k in vars) s = String(s).split('{' + k + '}').join(vars[k]);
    return s;
  }

  // ---------- অবস্থা ----------
  var S = {
    screen: 'landing',
    profile: null,
    partner: null,
    canReveal: false,
    chatActive: false,
    countries: [],
    pending: {}, // cid -> মেসেজ এলিমেন্ট
    msgEls: {}, // id -> মেসেজ এলিমেন্ট
    cidSeq: 0,
    speedEndsAt: 0,
    speedInterval: null,
    typingHideTimer: null,
    typingOffTimer: null,
    lastTypingSent: 0,
    waitTimer: null,
    wasDisconnected: false,
    revealSent: false,
  };

  // ---------- ছোট সাহায্যকারী ----------
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function show(node, on) { node.classList.toggle('hidden', !on); }

  var toastTimer = null;
  function toast(msg) {
    var n = $('#toast');
    n.textContent = msg;
    show(n, true);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { show(n, false); }, 3200);
  }

  function flag(code) {
    if (code === 'OTHER' || !/^[A-Z]{2}$/.test(code)) return '🌍';
    return String.fromCodePoint(0x1f1e6 + code.charCodeAt(0) - 65, 0x1f1e6 + code.charCodeAt(1) - 65);
  }
  function countryName(code) {
    for (var i = 0; i < S.countries.length; i++) {
      if (S.countries[i].code === code) return S.countries[i][lang];
    }
    return code;
  }

  function showScreen(name) {
    S.screen = name;
    ['landing', 'wait', 'chat'].forEach(function (n) { show($('#screen-' + n), n === name); });
    clearTimeout(S.waitTimer);
    show($('#waitLong'), false);
    if (name === 'wait') S.waitTimer = setTimeout(function () { show($('#waitLong'), true); }, 30000);
  }

  // ---------- থিম ও ভাষা ----------
  function applyTheme() {
    document.documentElement.setAttribute('data-theme', theme);
    $('#btnTheme').textContent = theme === 'dark' ? '🌙' : '☀️';
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', theme === 'dark' ? '#0f1220' : '#f3f4fb');
  }

  function buildAgeOptions() {
    var sel = $('#age');
    var cur = sel.value;
    sel.textContent = '';
    var ph = el('option', '', t('agePlaceholder'));
    ph.value = '';
    sel.appendChild(ph);
    for (var a = 13; a <= 80; a++) {
      var o = el('option', '', String(a));
      o.value = String(a);
      sel.appendChild(o);
    }
    sel.value = cur;
  }

  function buildCountryOptions() {
    var sel = $('#country');
    var cur = sel.value;
    sel.textContent = '';
    var ph = el('option', '', t('countryPlaceholder'));
    ph.value = '';
    sel.appendChild(ph);
    S.countries.forEach(function (c) {
      var o = el('option', '', flag(c.code) + ' ' + c[lang]);
      o.value = c.code;
      sel.appendChild(o);
    });
    sel.value = cur;
  }

  function renderPartnerInfo() {
    if (!S.partner) return;
    var p = S.partner;
    $('#partnerInfo').textContent = flag(p.country) + ' ' + t('partnerInfo', {
      age: p.age,
      gender: t('g_' + p.gender),
      country: countryName(p.country),
    });
  }

  function applyI18n() {
    document.documentElement.lang = lang;
    $$('[data-i18n]').forEach(function (n) { n.textContent = t(n.getAttribute('data-i18n')); });
    $$('[data-i18n-ph]').forEach(function (n) { n.setAttribute('placeholder', t(n.getAttribute('data-i18n-ph'))); });
    $('#btnLang').textContent = lang === 'bn' ? 'EN' : 'বাং';
    $('#btnLang').title = t('langTitle');
    $('#btnTheme').title = t('themeTitle');
    $('#btnMenu').title = t('menu');
    buildAgeOptions();
    buildCountryOptions();
    restoreForm();
    renderPartnerInfo();
    renderShared();
  }

  // ---------- ফর্ম ----------
  function readForm() {
    var age = parseInt($('#age').value, 10);
    var country = $('#country').value;
    var g = $('input[name="gender"]:checked');
    var gp = $('input[name="genderPref"]:checked');
    var interests = $$('#interestChips input:checked').map(function (i) { return i.value; });
    if (!age || !country || !g || !$('#agree').checked) return null;
    return {
      age: age,
      country: country,
      gender: g.value,
      genderPref: gp ? gp.value : 'any',
      countryPref: $('#countrySame').checked ? 'same' : 'any',
      interests: interests,
    };
  }

  function saveForm() {
    var data = {
      age: $('#age').value,
      country: $('#country').value,
      gender: ($('input[name="gender"]:checked') || {}).value || '',
      genderPref: ($('input[name="genderPref"]:checked') || {}).value || 'any',
      same: $('#countrySame').checked,
      interests: $$('#interestChips input:checked').map(function (i) { return i.value; }),
      agree: $('#agree').checked,
    };
    store.set('bl_form', JSON.stringify(data));
  }

  function restoreForm() {
    var raw = store.get('bl_form');
    if (!raw) return;
    var d;
    try { d = JSON.parse(raw); } catch (e) { return; }
    if (!d || typeof d !== 'object') return;
    if (d.age) $('#age').value = String(d.age);
    if (d.country) $('#country').value = String(d.country);
    $$('input[name="gender"]').forEach(function (r) { r.checked = r.value === d.gender; });
    $$('input[name="genderPref"]').forEach(function (r) { r.checked = r.value === (d.genderPref || 'any'); });
    $('#countrySame').checked = !!d.same;
    var list = Array.isArray(d.interests) ? d.interests : [];
    $$('#interestChips input').forEach(function (i) { i.checked = list.indexOf(i.value) >= 0; });
    $('#agree').checked = !!d.agree;
  }

  $('#interestChips').addEventListener('change', function (e) {
    var checked = $$('#interestChips input:checked');
    if (checked.length > 3) {
      e.target.checked = false;
      toast(t('interestLimit'));
    }
  });

  $('#startForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var p = readForm();
    if (!p) {
      var fe = $('#formError');
      fe.textContent = t('formError');
      show(fe, true);
      return;
    }
    show($('#formError'), false);
    show($('#banNotice'), false);
    saveForm();
    S.profile = p;
    startSearch();
  });

  function startSearch() {
    resetChat();
    showScreen('wait');
    socket.emit('find', S.profile);
  }

  // ---------- চ্যাট UI ----------
  var messagesEl = $('#messages');

  function scrollDown() { messagesEl.scrollTop = messagesEl.scrollHeight; }

  function addSystem(text, cls) {
    messagesEl.appendChild(el('div', 'sys' + (cls ? ' ' + cls : ''), text));
    scrollDown();
  }

  function renderReactions(wrap) {
    var r = wrap._r;
    wrap.querySelector('.reactions').textContent = [r.mine, r.theirs].filter(Boolean).join(' ');
  }

  var REACTIONS = ['❤️', '😂', '👍', '😮', '😢'];

  function addMessage(o) {
    var wrap = el('div', 'msg ' + (o.mine ? 'mine' : 'theirs'));
    wrap._r = { mine: '', theirs: '' };
    var bubble = el('div', 'bubble', o.text); // textContent — HTML ঢুকতে পারে না
    wrap.appendChild(bubble);
    wrap.appendChild(el('div', 'reactions'));
    if (!o.mine) {
      var bar = el('div', 'react-bar hidden');
      REACTIONS.forEach(function (emo) {
        var b = el('button', '', emo);
        b.type = 'button';
        b.addEventListener('click', function () {
          socket.emit('react', { id: o.id, emoji: emo });
          wrap._r.mine = emo;
          renderReactions(wrap);
          show(bar, false);
        });
        bar.appendChild(b);
      });
      wrap.appendChild(bar);
      bubble.addEventListener('click', function () { show(bar, bar.classList.contains('hidden')); });
      S.msgEls[o.id] = wrap;
    } else {
      wrap.classList.add('pending');
      S.pending[o.cid] = wrap;
    }
    messagesEl.appendChild(wrap);
    scrollDown();
    return wrap;
  }

  function renderShared() {
    var box = $('#sharedChips');
    if (!S.shared || !S.shared.length) { show(box, false); return; }
    box.textContent = t('sharedLabel') + ' ' + S.shared.map(function (k) { return t('int_' + k); }).join(', ');
    show(box, true);
  }

  function hideBanners() {
    ['speedPicker', 'speedPending', 'speedProposed', 'revealPanel'].forEach(function (id) { show($('#' + id), false); });
  }

  function stopSpeedTimer() {
    clearInterval(S.speedInterval);
    S.speedInterval = null;
    show($('#speedTimer'), false);
  }

  function resetChat() {
    messagesEl.textContent = '';
    S.pending = {};
    S.msgEls = {};
    S.partner = null;
    S.shared = [];
    S.chatActive = false;
    S.revealSent = false;
    hideBanners();
    stopSpeedTimer();
    show($('#typing'), false);
    show($('#endBar'), false);
    show($('#menu'), false);
    $('#input').value = '';
    autosize();
  }

  function setChatActive(on) {
    S.chatActive = on;
    $('#input').disabled = !on;
    $('#btnSend').disabled = !on;
    $('#btnEmoji').disabled = !on;
    show($('#endBar'), !on);
    $('#miSpeed').disabled = !on;
    $('#miReveal').disabled = !on;
    if (!on) {
      hideBanners();
      stopSpeedTimer();
      show($('#typing'), false);
      show($('#emojiPanel'), false);
    }
  }

  function endChat(sysText) {
    if (sysText) addSystem(sysText);
    setChatActive(false);
  }

  function autosize() {
    var i = $('#input');
    i.style.height = 'auto';
    i.style.height = Math.min(i.scrollHeight, 120) + 'px';
  }

  function sendMessage() {
    var input = $('#input');
    var text = input.value.trim();
    if (!text || !S.chatActive) return;
    var cid = 'c' + (++S.cidSeq) + '-' + Date.now().toString(36);
    addMessage({ text: text, mine: true, cid: cid });
    socket.emit('msg', { text: text, cid: cid });
    input.value = '';
    autosize();
    clearTimeout(S.typingOffTimer);
    socket.emit('typing', { on: false });
    S.lastTypingSent = 0;
  }

  $('#composer').addEventListener('submit', function (e) { e.preventDefault(); sendMessage(); });
  $('#input').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendMessage();
    }
  });
  $('#input').addEventListener('input', function () {
    autosize();
    if (!S.chatActive) return;
    var now = Date.now();
    if (now - S.lastTypingSent > 2000) {
      S.lastTypingSent = now;
      socket.emit('typing', { on: true });
    }
    clearTimeout(S.typingOffTimer);
    S.typingOffTimer = setTimeout(function () {
      S.lastTypingSent = 0;
      socket.emit('typing', { on: false });
    }, 3000);
  });

  // ইমোজি প্যানেল
  var EMOJIS = ['😀', '😂', '🤣', '😊', '😍', '🥰', '😘', '😎', '🤔', '😅', '😢', '😭', '😡', '🙄', '😴', '🤗',
    '👍', '👎', '👏', '🙏', '💪', '🔥', '❤️', '💔', '🎉', '🎵', '☕', '🍕', '🌧️', '🌙', '⭐', '✨'];
  (function buildEmojiPanel() {
    var p = $('#emojiPanel');
    EMOJIS.forEach(function (emo) {
      var b = el('button', '', emo);
      b.type = 'button';
      b.addEventListener('click', function () {
        var i = $('#input');
        var s = i.selectionStart == null ? i.value.length : i.selectionStart;
        var e2 = i.selectionEnd == null ? s : i.selectionEnd;
        i.value = i.value.slice(0, s) + emo + i.value.slice(e2);
        i.focus();
        i.selectionStart = i.selectionEnd = s + emo.length;
        autosize();
      });
      p.appendChild(b);
    });
  })();
  $('#btnEmoji').addEventListener('click', function () {
    var p = $('#emojiPanel');
    show(p, p.classList.contains('hidden'));
  });

  // মেনু
  $('#btnMenu').addEventListener('click', function (e) {
    e.stopPropagation();
    var m = $('#menu');
    show(m, m.classList.contains('hidden'));
  });
  document.addEventListener('click', function (e) {
    var m = $('#menu');
    if (!m.classList.contains('hidden') && !m.contains(e.target)) show(m, false);
  });

  $('#btnNext').addEventListener('click', function () { startSearch(); });
  $('#btnFindAgain').addEventListener('click', function () { startSearch(); });
  $('#btnHome').addEventListener('click', function () {
    socket.emit('leave');
    resetChat();
    showScreen('landing');
  });
  $('#btnCancelWait').addEventListener('click', function () {
    socket.emit('leave');
    showScreen('landing');
  });

  // রিপোর্ট ও ব্লক
  $('#miReport').addEventListener('click', function () { show($('#menu'), false); show($('#modalReport'), true); });
  $('#btnReportClose').addEventListener('click', function () { show($('#modalReport'), false); });
  $('#modalReport').addEventListener('click', function (e) { if (e.target === this) show(this, false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') show($('#modalReport'), false); });
  $('#btnReportSubmit').addEventListener('click', function () {
    var r = $('input[name="reason"]:checked');
    socket.emit('report', { reason: r ? r.value : 'other' });
    show($('#modalReport'), false);
  });
  $('#miBlock').addEventListener('click', function () {
    show($('#menu'), false);
    if (window.confirm(t('confirmBlock'))) socket.emit('block');
  });

  // স্পিড চ্যাট
  $('#miSpeed').addEventListener('click', function () { show($('#menu'), false); hideBanners(); show($('#speedPicker'), true); });
  $$('[data-speed]').forEach(function (b) {
    b.addEventListener('click', function () {
      socket.emit('speed_propose', { minutes: parseInt(b.getAttribute('data-speed'), 10) });
      show($('#speedPicker'), false);
    });
  });
  $$('[data-close]').forEach(function (b) {
    b.addEventListener('click', function () { show($('#' + b.getAttribute('data-close')), false); });
  });
  $('#btnSpeedCancel').addEventListener('click', function () { socket.emit('speed_cancel'); });
  $('#btnSpeedYes').addEventListener('click', function () { socket.emit('speed_answer', { accept: true }); show($('#speedProposed'), false); });
  $('#btnSpeedNo').addEventListener('click', function () { socket.emit('speed_answer', { accept: false }); show($('#speedProposed'), false); });

  function startSpeedTimer(remainingMs) {
    S.speedEndsAt = Date.now() + remainingMs;
    clearInterval(S.speedInterval);
    var tick = function () {
      var left = Math.max(0, S.speedEndsAt - Date.now());
      var s = Math.ceil(left / 1000);
      $('#speedTimer').textContent = ('0' + Math.floor(s / 60)).slice(-2) + ':' + ('0' + (s % 60)).slice(-2);
    };
    tick();
    show($('#speedTimer'), true);
    S.speedInterval = setInterval(tick, 500);
  }

  // পরিচয় শেয়ার
  $('#miReveal').addEventListener('click', function () {
    show($('#menu'), false);
    hideBanners();
    show($('#revealPanel'), true);
    $('#revealInput').disabled = S.revealSent;
    $('#revealInput').focus();
  });
  $('#btnRevealSend').addEventListener('click', function () {
    var v = $('#revealInput').value.trim();
    if (!v) return;
    socket.emit('reveal_submit', { text: v });
  });
  $('#btnRevealCancel').addEventListener('click', function () {
    if (S.revealSent) socket.emit('reveal_cancel');
    show($('#revealPanel'), false);
  });

  // ---------- থিম/ভাষা বোতাম ----------
  $('#btnTheme').addEventListener('click', function () {
    theme = theme === 'dark' ? 'light' : 'dark';
    store.set('bl_theme', theme);
    applyTheme();
  });
  $('#btnLang').addEventListener('click', function () {
    saveForm();
    lang = lang === 'bn' ? 'en' : 'bn';
    store.set('bl_lang', lang);
    applyI18n();
  });

  // ---------- সকেট ----------
  var socket = window.io({ auth: { deviceId: deviceId } });

  socket.on('connect', function () {
    if (S.wasDisconnected) {
      S.wasDisconnected = false;
      toast(t('connBack'));
    }
  });
  socket.on('disconnect', function () {
    S.wasDisconnected = true;
    if (S.screen === 'chat') {
      if (S.chatActive) endChat(t('connLost'));
    } else if (S.screen === 'wait') {
      showScreen('landing');
      toast(t('connLost'));
    }
  });
  socket.on('online', function (d) { $('#onlineCount').textContent = String(d.count); });
  socket.on('queued', function () { if (S.screen !== 'wait') showScreen('wait'); });

  socket.on('matched', function (d) {
    resetChat();
    S.partner = d.partner;
    S.shared = d.shared || [];
    S.canReveal = !!d.canReveal;
    renderPartnerInfo();
    renderShared();
    show($('#miReveal'), S.canReveal);
    var ice = t('ice');
    var q = ice[(d.icebreaker || 0) % ice.length];
    showScreen('chat');
    setChatActive(true);
    addSystem(t('iceLabel') + ' ' + q, 'ice');
    $('#input').focus();
  });

  socket.on('partner_left', function () { if (S.screen === 'chat') endChat(t('partnerLeft')); });
  socket.on('speed_end', function () { if (S.screen === 'chat') endChat(t('speedEnded')); });

  socket.on('msg', function (d) {
    if (S.screen !== 'chat') return;
    addMessage({ text: String(d.text), mine: false, id: d.id });
    show($('#typing'), false);
  });
  socket.on('msg_ack', function (d) {
    var w = S.pending[d.cid];
    if (!w) return;
    delete S.pending[d.cid];
    w.classList.remove('pending');
    S.msgEls[d.id] = w;
  });
  socket.on('msg_blocked', function (d) {
    var w = S.pending[d.cid];
    if (w) {
      delete S.pending[d.cid];
      w.classList.remove('pending');
      w.classList.add('failed');
      var note = el('div', 'note', t('blocked_' + d.reason, {
        n: d.strikesLeft,
        s: Math.ceil((d.remainingMs || 0) / 1000),
      }));
      w.appendChild(note);
      scrollDown();
    }
  });
  socket.on('muted', function (d) { toast(t('muted', { s: Math.ceil(d.remainingMs / 1000) })); });

  socket.on('typing', function (d) {
    if (S.screen !== 'chat') return;
    show($('#typing'), !!d.on);
    clearTimeout(S.typingHideTimer);
    if (d.on) S.typingHideTimer = setTimeout(function () { show($('#typing'), false); }, 4000);
  });

  socket.on('react', function (d) {
    var w = S.msgEls[d.id];
    if (!w) return;
    w._r.theirs = String(d.emoji);
    renderReactions(w);
  });

  socket.on('report_ok', function () { if (S.screen === 'chat') endChat(t('reportedThanks')); });
  socket.on('block_ok', function () { if (S.screen === 'chat') endChat(t('blockedThanks')); });

  socket.on('banned', function (d) {
    resetChat();
    showScreen('landing');
    var n = $('#banNotice');
    n.textContent = t('banned', { m: Math.max(1, Math.ceil(d.remainingMs / 60000)) });
    show(n, true);
    window.scrollTo(0, 0);
  });

  socket.on('speed_proposed', function (d) {
    hideBanners();
    $('#speedProposedText').textContent = t('speedProposed', { m: d.minutes });
    show($('#speedProposed'), true);
  });
  socket.on('speed_pending', function () { hideBanners(); show($('#speedPending'), true); });
  socket.on('speed_declined', function () { hideBanners(); toast(t('speedDeclined')); });
  socket.on('speed_start', function (d) {
    hideBanners();
    addSystem(t('speedStarted', { m: d.minutes }));
    startSpeedTimer(d.remainingMs);
  });

  socket.on('reveal_waiting', function () {
    S.revealSent = true;
    $('#revealInput').disabled = true;
    toast(t('revealWaiting'));
  });
  socket.on('reveal_requested', function () { addSystem(t('revealRequested')); });
  socket.on('reveal_done', function (d) {
    S.revealSent = false;
    $('#revealInput').value = '';
    show($('#revealPanel'), false);
    addSystem(t('revealDone', { text: String(d.text) }));
  });
  socket.on('reveal_cancelled', function () {
    S.revealSent = false;
    $('#revealInput').disabled = false;
    $('#revealInput').value = '';
    toast(t('revealCancelled'));
  });

  socket.on('problem', function (d) {
    var code = d && d.code;
    var key = 'err_' + code;
    var msg = window.I18N[lang][key] ? t(key) : t('err_generic');
    toast(msg);
    if (code === 'no_profile' || code === 'bad_profile') showScreen('landing');
  });

  // ---------- চালু ----------
  applyTheme();
  buildAgeOptions();
  buildCountryOptions();
  applyI18n();

  fetch('/countries.json')
    .then(function (r) { return r.json(); })
    .then(function (list) {
      S.countries = list;
      buildCountryOptions();
      restoreForm();
      renderPartnerInfo();
    })
    .catch(function () { /* তালিকা না এলে শুধু দেশ বাছাই কাজ করবে না */ });
})();
