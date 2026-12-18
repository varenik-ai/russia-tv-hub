/* Мониторинг запуска каналов + автоматическое переключение источника.
   1) После каждой попытки запуска шлёт на rtv-monitor результат (пошёл / не пошёл), код ошибки, хост, тип устройства и браузер.
      Без cookie, без идентификатора посетителя, без IP (страну и провайдера определяет Cloudflare). Уважает «Не отслеживать» (DNT); на сайте отправляет данные только после «Согласен» (assets/consent.js).
   2) Если канал не пошёл (фатальная ошибка hls.js, ошибка встроенного плеера или 40 секунд без кадра) или оборвался, просит у воркера следующий запасной
      источник (?alt=N, цепочки ALT_CHAINS в russia-worker.js) и запоминает рабочий (после удачного запуска) в localStorage (rtv_alt) на 6 часов. Не больше 4 переключений на страницу.
   Работает с hls.js (патч Hls.prototype.loadSource) и со встроенным плеером Apple (события video).
   Один файл для сайта (assets/monitor.js) и мини-аппа (monitor.js в репозитории russia-tv-hub): держите копии одинаковыми. */
(function () {
  'use strict';
  if (window.__rtvMon) return; window.__rtvMon = 1;
  var DNT = navigator.doNotTrack === '1' || window.doNotTrack === '1';
  var ENDPOINT = 'https://rtv-monitor.dyaltd.workers.dev/r', TIMEOUT_MS = 40000, ALT_TIMEOUT_MS = 25000, MAX_REPORTS = 8, sent = 0;
  var ALTS = { perviy: 1, spb: 1, muzykaPervogo: 1, rossiya1: 1, rossiya24: 2, ntv: 2, tvc: 2, kultura: 1, karusel: 1, domkino: 1, zvezda: 2, muztv: 1, rtrEuro: 1, rtrUsa: 1, tv3: 1, kinohit: 1, kinosvidanie: 1, mult: 1, nasheKino: 1, indiyskoekino: 1, ohotarybalka: 1, kinodetektiv: 1, kinopremiera: 1, kinosemya: 1, muzhskoeKino: 1, mosfilm: 1, kinoman: 1, rentv: 1 };
  var SPORIO = {
    nasheKino: 'https://sporio.tv/api/proxy?url=http%3A%2F%2F185.121.1.163%3A8083%2FNasheNovoeKino%2Findex.m3u8',
    indiyskoekino: 'https://sporio.tv/api/proxy?url=http%3A%2F%2F185.121.1.163%3A8083%2FIndiyskoeKino%2Findex.m3u8',
    ohotarybalka: 'https://sporio.tv/api/proxy?url=http%3A%2F%2F185.121.1.163%3A8083%2FOhotaRybalka%2Findex.m3u8',
    kinodetektiv: 'https://sporio.tv/api/proxy?url=http%3A%2F%2F185.121.1.163%3A8083%2FTV1000RusskoeKino%2Findex.m3u8',
    kinopremiera: 'https://sporio.tv/api/proxy?url=http%3A%2F%2F185.121.1.163%3A8083%2FKinopremyera%2Findex.m3u8',
    kinosemya: 'https://sporio.tv/api/proxy?url=http%3A%2F%2F185.121.1.163%3A8083%2FKinosemya%2Findex.m3u8',
    muzhskoeKino: 'https://sporio.tv/api/proxy?url=http%3A%2F%2F185.121.1.163%3A8083%2FMuzhskoeKino%2Findex.m3u8',
    mosfilm: 'https://sporio.tv/api/proxy?url=http%3A%2F%2F185.121.1.163%3A8083%2FMosfilm%2Findex.m3u8',
    kinoman: 'https://sporio.tv/api/proxy?url=http%3A%2F%2F185.121.1.163%3A8083%2FKinoman%2Findex.m3u8',
    rentv: 'https://sporio.tv/api/proxy?url=http%3A%2F%2F185.23.80.23%3A8080%2FREN%2Findex.m3u8'
  };
  var KEYA = 'rtv_alt', TTL = 6 * 3600e3, MAX_SW = 4, sw = 0;
  var UA = navigator.userAgent || '';
  var SRC = /github\.io$/.test(location.hostname) ? 'app' : 'site';
  var DEV = /SmartTV|SMART-TV|Tizen|Web0S|WebOS|HbbTV|NetCast|AppleTV|BRAVIA/i.test(UA) ? 'tv' : /iPhone|iPad|iPod/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? 'ios' : /Android/.test(UA) ? 'android' : 'desktop';
  var tg = window.Telegram && Telegram.WebApp && Telegram.WebApp.platform && Telegram.WebApp.platform !== 'unknown';
  var BR = tg ? 'tg' : /Edg\//.test(UA) ? 'edge' : /Firefox|FxiOS/.test(UA) ? 'firefox' : /Chrome|CriOS/.test(UA) ? 'chrome' : /Safari/.test(UA) ? 'safari' : 'other';
  function consented() { if (SRC === 'app') return true; if (window.rtvAnalyticsAllowed) return !!window.rtvAnalyticsAllowed(); if (window.rtvConsentGranted) return !!window.rtvConsentGranted(); try { return localStorage.getItem('rtv_consent') === '1'; } catch (e) { return false; } }   // на сайте — только после «Согласен» (с 18.11.2026); в мини-аппе окна согласия нет
  function send(p) {
    if (DNT || sent >= MAX_REPORTS || !consented()) return; sent++;
    p.s = SRC; p.d = DEV; p.b = BR;
    var body = JSON.stringify(p);
    try { if (navigator.sendBeacon && navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'text/plain' }))) return; } catch (e) {}
    try { fetch(ENDPOINT, { method: 'POST', body: body, mode: 'no-cors', keepalive: true }); } catch (e) {}
  }
  function hostOf(u) { try { return new URL(u, location.href).hostname; } catch (e) { return ''; } }
  function chOf(u) { var m = /[?&]channel=([\w-]+)/.exec(u || ''); return m ? m[1] : ''; }
  function altOf(u) { var m = /[?&]alt=(\d+)/.exec(u || ''); return m ? +m[1] : 0; }
  var ROSS24_BACKUP = 'https://stream.smotrim.ru/hls2/russia24_int/playlist_3.m3u8';
  function playbackUrl(u) {
    var ch = chOf(u);
    if (SPORIO[ch] && altOf(u) === 1) return SPORIO[ch];
    if (ch !== 'rossiya24' || altOf(u) !== 2) return u;
    var p = new URL(u, location.href);
    if (p.pathname !== '/stream') return u;
    p.pathname = '/playlist';
    p.searchParams.set('url', ROSS24_BACKUP);
    return p.href;
  }
  function withAlt(u, a) {
    if (chOf(u) === 'rossiya24' && altOf(u) === 2) {
      var p = new URL(u, location.href);
      if (p.pathname === '/playlist' && p.searchParams.get('url') === ROSS24_BACKUP) {
        p.pathname = '/stream';
        p.searchParams.delete('url');
        u = p.href;
      }
    }
    u = u.replace(/([?&])alt=\d+&?/, '$1').replace(/[?&]$/, '');
    if (SPORIO[chOf(u)]) return u + '&alt=' + a;
    return playbackUrl(a ? u + (u.indexOf('?') < 0 ? '?' : '&') + 'alt=' + a : u);
  }
  function altGet(ch) { try { var e = (JSON.parse(localStorage.getItem(KEYA) || '{}') || {})[ch]; if (e && Date.now() - e.t < TTL) return e.a | 0; } catch (x) {} return 0; }
  function altSet(ch, a) { try { var o = JSON.parse(localStorage.getItem(KEYA) || '{}') || {}; if (a) o[ch] = { a: a, t: Date.now() }; else delete o[ch]; localStorage.setItem(KEYA, JSON.stringify(o)); } catch (x) {} }
  var pend = {};   // источник, выбранный при переключении на этой странице (в память; в localStorage попадает только после удачного запуска)
  function altEff(ch) { return pend[ch] != null ? pend[ch] : altGet(ch); }
  function hasAlternate(ch) {
    return ALTS[ch] && !(ch === 'rossiya1' && SRC === 'app' && DEV === 'android' && window.appCountry === 'DE');
  }
  // Real playback reports (DE/US, 11–18 Dec): the primary worker's
  // Cinerama alternates failed almost every time for these channels.
  var regionalWorkers = {
    rossiya1: ['oak-valley.dyaltd.workers.dev', 'birch-creek.dyaltd.workers.dev', 'stream.russian-tv.com'],
    ntv: ['birch-creek.dyaltd.workers.dev', 'oak-valley.dyaltd.workers.dev', 'stream.russian-tv.com'],
    perviy: ['birch-creek.dyaltd.workers.dev', 'oak-valley.dyaltd.workers.dev', 'stream.russian-tv.com'],
    rossiya24: ['birch-creek.dyaltd.workers.dev', 'oak-valley.dyaltd.workers.dev', 'stream.russian-tv.com']
  };
  function regionalRoute(ch, u, advance) {
    var country = window.appCountry || '';
    try { country = country || sessionStorage.getItem('rtv_cc'); } catch (e) {}
    var workers = regionalWorkers[ch];
    if (!workers || (country !== 'DE' && country !== 'US')) return null;
    var url = new URL(u, location.href);
    if (url.pathname !== '/stream') return null;
    var index = workers.indexOf(url.hostname);
    if (advance) {
      if (index < 0 || !url.searchParams.has('rtv_route')) index = -1;
      if (index >= workers.length - 1) return null;
      index++;
    } else {
      if (url.searchParams.has('rtv_route')) return url.href;
      index = 0;
    }
    url.hostname = workers[index];
    url.searchParams.delete('alt');
    url.searchParams.set('rtv_route', '1');
    return url.href;
  }
  function preferredUrl(ch, u) {
    var regional = regionalRoute(ch, u, false);
    if (regional) return regional;
    if (SPORIO[ch]) return /[?&]alt=\d+/.test(u) ? u : withAlt(u, pend[ch] != null ? pend[ch] : 1);
    if (hasAlternate(ch) && !altOf(u) && altEff(ch) > 0) return withAlt(u, altEff(ch));
    return u;
  }
  window.rtvMonSend = function (p) { try { send(p); } catch (e) {} };   // 02.12.2026: для offline.js — отчёты о запуске эфира Rutube (iframe, мониторинг его иначе не видит)
  var cur = null;
  function begin(ch, url, hls, video, source) {
    if (!ch) return;
    if (cur && !cur.done && cur.ch === ch && cur.url === url &&
        cur.hls === (hls || null) && cur.video === (video || null)) return;
    if (cur && cur.timer) clearTimeout(cur.timer);
    var alt = altOf(url);
    var a = cur = { ch: ch, url: url, alt: alt, w: hostOf(source || url) + (alt ? ':a' + alt : ''), hls: hls || null, video: video || null, t0: Date.now(), done: false, played: false, dropped: false, fh: '' };
    a.timer = setTimeout(function () { fail(a, 'timeout', 0, ''); }, ALTS[ch] ? ALT_TIMEOUT_MS : TIMEOUT_MS);   // 01.12.2026: возвращено 25 с — с 15 с (30.11) неудачи выросли с 9% до 30%: поток бросался за секунды до первого кадра. // 23.11.2026: где есть запасной источник, ждём 25 с, а не 40: средний первый кадр 4-9 с, а за 40 с зритель уходит
  }
  // 01.12.2026: заглушки источников (видео-«затычка» вместо эфира) — неудача, а не успех: Ростелеком/Wink за пределами РФ отдаёт
  // zabava-block-htvod («Wink ещё не показывает видео на этой территории»), cinerama — /blocked/. Раньше такие запуски считались удачными.
  var STUB = /zabava-block|\/blocked\//i;
  function ok(a) {
    if (a && !a.done && a.stub) { fail(a, 'stub', 0, a.fh); return; }
    if (!a || a.done) return; a.done = true; a.played = true; clearTimeout(a.timer);
    delete pend[a.ch]; if (ALTS[a.ch]) altSet(a.ch, a.alt);   // запоминаем источник, с которым пошло (0 — сбрасываем)
    send({ c: a.ch, o: 1, k: 's', w: a.w, x: a.fh, t: Date.now() - a.t0 });
  }
  function switchAlt(a) {
    var regional = regionalRoute(a.ch, a.url, true);
    if (regionalRoute(a.ch, a.url, false)) {
      if (!regional || sw >= MAX_SW) return;
      sw++;
      setTimeout(function () {
        if (cur !== a) return;
        try {
          if (a.hls) { a.hls.stopLoad(); a.hls.loadSource(regional); }
          else if (a.video) { a.video.src = regional; a.video.load(); var p = a.video.play(); if (p && p.catch) p.catch(function () {}); }
        } catch (e) {}
      }, 300);
      return;
    }

    var n = hasAlternate(a.ch); if (!n || sw >= MAX_SW) return; sw++;
    var next = a.alt + 1 > n ? 0 : a.alt + 1; pend[a.ch] = next;
    var nu = withAlt(a.url, next);
    setTimeout(function () {
      if (cur !== a) return;
      try {
        if (a.hls) { a.hls.stopLoad(); a.hls.loadSource(nu); }
        else if (a.video) { a.video.src = nu; a.video.load(); var p = a.video.play(); if (p && p.catch) p.catch(function () {}); }
      } catch (e) {}
    }, 300);
  }
  function fail(a, code, http, host) {
    if (!a) return;
    if (a.done) { if (a.played && !a.dropped) { a.dropped = true; send({ c: a.ch, o: 0, k: 'd', e: code, h: http, x: host, w: a.w }); if (cur === a) switchAlt(a); } return; }
    a.done = true; clearTimeout(a.timer);
    send({ c: a.ch, o: 0, k: 's', e: code, h: http, x: host, w: a.w });
    if (cur === a) switchAlt(a);
  }
  // 23.11.2026: «зависание» без ошибки — видео идёт (не на паузе), но кадр не двигается STALL_S секунд (бесконечная буферизация).
  // Раньше переключение было только при фатальной ошибке hls.js; теперь: есть запасной источник — переключаемся, нет — перезапуск загрузки с живой точки.
  var STALL_S = 14, stLast = -1, stSec = 0;
  setInterval(function () {
    var a = cur; if (!a || !a.played || a.dropped) { stLast = -1; stSec = 0; return; }
    var v = a.video || (a.hls && a.hls.media) || document.querySelector('video');
    if (!v || v.paused || v.ended || document.hidden) { stLast = -1; stSec = 0; return; }
    if (v.currentTime !== stLast) { stLast = v.currentTime; stSec = 0; return; }
    stSec += 2; if (stSec < STALL_S) return;
    stSec = 0; stLast = -1;
    if (ALTS[a.ch]) { fail(a, 'stall', 0, a.fh || ''); return; }   // отчёт об обрыве + следующий источник
    a.dropped = true; send({ c: a.ch, o: 0, k: 'd', e: 'stall', h: 0, x: a.fh || '', w: a.w });
    try { if (a.hls) { a.hls.stopLoad(); a.hls.startLoad(-1); } else { v.load(); var p = v.play(); if (p && p.catch) p.catch(function () {}); } } catch (e) {}
    setTimeout(function () { if (cur === a) a.dropped = false; }, 30000);   // следующий перезапуск — не раньше чем через 30 с
  }, 2000);
  // Относить первый кадр только к текущей попытке воспроизведения.
  ['loadeddata', 'playing'].forEach(function (ev) {
    document.addEventListener(ev, function (e) {
      var a = cur;
      if (a && e.target && e.target.tagName === 'VIDEO' &&
          (a.video === e.target || (a.hls && a.hls.media === e.target))) ok(a);
    }, true);
  });
  // встроенный плеер Apple: источник — прямой адрес воркера (не blob:)
  document.addEventListener('loadstart', function (e) {
    var v = e.target; if (!v || v.tagName !== 'VIDEO') return;
    var src = v.currentSrc || v.src || ''; if (!src || src.indexOf('blob:') === 0) return;
    var ch = chOf(src);
    var route = preferredUrl(ch, src);
    var target = playbackUrl(route);
    if (SPORIO[ch]) begin(ch, route, null, v, target);
    if (target !== src) { v.src = target; return; }
    begin(ch, src, null, v);
  }, true);
  document.addEventListener('error', function (e) {
    var v = e.target; if (!v || v.tagName !== 'VIDEO' || !cur || cur.video !== v) return;
    var src = v.currentSrc || v.src || ''; if (src.indexOf('blob:') === 0) return;
    fail(cur, 'native' + (v.error ? v.error.code : 0), 0, hostOf(src));
  }, true);
  // hls.js: loadSource начинает попытку (и подставляет запомненный источник), фатальная ошибка завершает
  function patch() {
    var H = window.Hls; if (!H || !H.prototype) return false; if (H.prototype.__rtvPatched) return true;
    var orig = H.prototype.loadSource;
    H.prototype.loadSource = function (url) {
      try {
        var ch = chOf(url);
        var route = preferredUrl(ch, url);
        url = playbackUrl(route);
        begin(ch, SPORIO[ch] ? route : url, this, null, url);
        if (!this.__rtvOn) {
          var owner = this;
          this.__rtvOn = 1;
          this.on(H.Events.FRAG_LOADED, function (e, d) {
            if (!cur || cur.hls !== owner || !d || !d.frag || !d.frag.url) return;
            if (!cur.fh) cur.fh = hostOf(d.frag.url);
            if (STUB.test(d.frag.url) && !cur.stub) { cur.stub = true; cur.fh = hostOf(d.frag.url); fail(cur, 'stub', 0, cur.fh); }   // заглушка: отчёт о неудаче и следующий источник
          });
          this.on(H.Events.ERROR, function (e, d) {
            if (!cur || cur.hls !== owner || !d || !d.fatal) return;
            var u = d.url || (d.context && d.context.url) || (d.frag && d.frag.url) || (d.response && d.response.url) || '';
            fail(cur, d.details || d.type || 'fatal', (d.response && d.response.code) || 0, hostOf(u));
          });
        }
      } catch (e) {}
      return orig.call(this, url);
    };
    H.prototype.__rtvPatched = 1; return true;
  }
  if (!patch()) { var tries = 0, iv = setInterval(function () { if (patch() || ++tries > 100) clearInterval(iv); }, 100); }
})();
