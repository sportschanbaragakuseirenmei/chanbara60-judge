/* Chanbara60 画面部品。store は「サーバー接続」か「1画面シミュレーター」のどちらか。 */
(function (root) {
  'use strict';
  var C = root.C60;
  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'class') el.className = attrs[k];
      else if (k === 'text') el.textContent = attrs[k];
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), attrs[k]);
      else el.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c != null) el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return el;
  }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  var STATUS = { ready: '開始前', running: '試合中', stopped: '止め', ended: '試合終了' };
  function stCls(s) { return s === 'running' ? 'run' : s === 'stopped' ? 'stop' : s === 'ended' ? 'end' : ''; }

  /* ---------- サーバー接続 ---------- */
  function serverStore(role) {
    var subs = [], snap = null, offset = 0, es;
    function connect() {
      es = new EventSource('/events?role=' + encodeURIComponent(role));
      es.onmessage = function (ev) { snap = JSON.parse(ev.data); offset = snap.serverNow - Date.now(); subs.forEach(function (f) { f(); }); };
      es.onerror = function () { store.online = false; subs.forEach(function (f) { f(); }); };
      es.onopen = function () { store.online = true; };
    }
    var store = {
      online: false,
      get: function () { return snap; },
      now: function () { return Date.now() + offset; },
      state: function () { return snap && C.compute(snap.config, snap.actions, store.now()); },
      send: function (a) {
        return fetch('/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(a) })
          .then(function (r) { return r.json(); }).catch(function () { return { error: '通信できません' }; });
      },
      subscribe: function (f) { subs.push(f); if (snap) f(); }
    };
    connect();
    return store;
  }

  /* ---------- 1画面シミュレーター ---------- */
  function localStore() {
    var m = new C.Match(), subs = [];
    try { var s = JSON.parse(localStorage.getItem('c60-config')); if (s) m.config = C.mergeConfig(m.config, s); } catch (e) {}
    var store = {
      online: true,
      get: function () { return m.snapshot(); },
      now: function () { return Date.now(); },
      state: function () { return C.compute(m.config, m.actions, Date.now()); },
      send: function (a) {
        var r = m.apply(a, Date.now());
        if ((a.type === 'config' || (a.type === 'reset' && a.config)) && r.ok) try { localStorage.setItem('c60-config', JSON.stringify(m.config)); } catch (e) {}
        subs.forEach(function (f) { f(); });
        return Promise.resolve(r);
      },
      subscribe: function (f) { subs.push(f); f(); }
    };
    return store;
  }

  var keyHandlers = {};
  // 時計など毎フレーム更新するもの
  var tickers = [];
  (function loop() { tickers.forEach(function (f) { f(); }); requestAnimationFrame(loop); })();

  /* ---------- 表示画面 ---------- */
  function mountDisplay(el, store) {
    function side(s) {
      var fill = h('div', { class: 'fill' }), ghost = h('div', { class: 'ghost' }), name = h('span'), num = h('div', { class: 'num' });
      var box = h('div', { class: 'side ' + s }, [
        h('div', { class: 'name' }, s === 'red' ? [h('span', { class: 'tag', text: '赤' }), name] : [name, h('span', { class: 'tag', text: '白' })]),
        h('div', { class: 'bar' }, [ghost, fill]), num]);
      return { box: box, fill: fill, ghost: ghost, name: name, num: num, last: 0 };
    }
    var R = side('red'), W = side('white');
    var clock = h('div', { class: 'clock' }), status = h('div', { class: 'status' });
    var bannerText = h('span'), banner = h('div', { class: 'banner' }, [bannerText]);
    var root = h('div', { class: 'disp' }, [h('div', { class: 'top' }, [status, clock]), h('div', { class: 'bars' }, [R.box, W.box]), banner]);
    el.innerHTML = ''; el.classList.add('cq'); el.appendChild(root);
    function upd() {
      var snap = store.get(); if (!snap) return;
      var st = store.state(), cfg = snap.config;
      clock.textContent = C.fmtClock(cfg.durationSec > 0 ? cfg.durationSec * 1000 - st.clockMs : st.clockMs);
      status.textContent = STATUS[st.status]; status.className = 'status ' + stCls(st.status);
      [[R, 'red'], [W, 'white']].forEach(function (p) {
        var o = p[0], s = p[1], d = st.damage[s], left = Math.max(0, cfg.hp - d), pct = left / cfg.hp * 100;
        o.name.textContent = s === 'red' ? cfg.redName : cfg.whiteName;
        o.fill.style.width = pct + '%'; o.ghost.style.width = pct + '%';
        o.num.innerHTML = '残り <b>' + (Math.round(left * 10) / 10) + '</b> / ' + cfg.hp + '　（ダメージ ' + d + '）';
        if (d > o.last) { o.box.classList.remove('hit'); void o.box.offsetWidth; o.box.classList.add('hit'); }
        o.last = d;
      });
      if (st.status === 'stopped') { banner.className = 'banner on stop'; bannerText.textContent = '止め'; }
      else if (st.status === 'ended' && st.result) { banner.className = 'banner on'; bannerText.textContent = st.result.text; }
      else banner.className = 'banner';
    }
    tickers.push(upd); store.subscribe(upd);
  }

  /* ---------- 審判コントローラー ---------- */
  function mountJudge(el, store, judge, opts) {
    opts = opts || {};
    var fb = h('div', { class: 'fb' }), stEl = h('span', { class: 'st' }), pad;
    var fbTimer;
    function say(t) { fb.textContent = t; clearTimeout(fbTimer); fbTimer = setTimeout(function () { fb.textContent = ''; }, 1800); }
    // side = 打った側（ダメージを与えた側）。ダメージは相手側に入る
    function press(side, level, btn) {
      var target = side === 'red' ? 'white' : 'red';
      btn.classList.add('flash'); setTimeout(function () { btn.classList.remove('flash'); }, 120);
      if (navigator.vibrate) navigator.vibrate(level === 'strong' ? 40 : level === 'mid' ? 25 : 12);
      var cfg = store.get().config;
      store.send({ type: 'press', judge: judge, side: target, level: level }).then(function (r) {
        if (r.error) return say(r.error);
        var st = store.state(), e = st.log.filter(function (x) { return x.id === r.id; })[0];
        var atk = side === 'red' ? cfg.redName : cfg.whiteName, tgt = target === 'red' ? cfg.redName : cfg.whiteName;
        if (!e) say('');
        else if (e.ignored) say('無効：' + e.ignored);
        else say(atk + ' の打突 ' + C.LEVEL_LABEL[level] + ' → ' + tgt + ' に ' + e.amount + (e.aiuchi ? '　相打ち' : ''));
      });
    }
    function col(side) {
      var who = h('div', { class: 'who' });
      var c = h('div', { class: 'col ' + side }, [who]);
      ['strong', 'mid', 'weak'].forEach(function (lv) {
        var cnt = h('span', { class: 'cnt', text: '0' });
        var b = h('button', { class: lv }, [C.LEVEL_LABEL[lv], cnt]);
        b.cnt = cnt; c[lv] = b;
        b.addEventListener('pointerdown', function (ev) { ev.preventDefault(); press(side, lv, b); });
        c.appendChild(b);
      });
      c.who = who; return c;
    }
    var cr = col('red'), cw = col('white');
    var sumEl = h('span', { class: 'sum' });
    // 残り時間と両選手のHP（表示用と同じ計算）
    function hpBox(side) {
      var fill = h('i'), txt = h('span', { class: 'hpt' });
      var b = h('div', { class: 'jhp ' + side }, [h('div', { class: 'bar' }, [fill]), txt]);
      b.fill = fill; b.txt = txt; return b;
    }
    var hr = hpBox('red'), hw = hpBox('white'), jclock = h('div', { class: 'jclock' });
    var jbar = h('div', { class: 'jbar' }, [hr, jclock, hw]);
    pad = h('div', { class: 'pad' }, [
      h('div', { class: 'head' }, [h('b', { text: 'ダメージ審判 ' + judge }), sumEl, stEl]),
      jbar,
      h('div', { class: 'cols' }, [cr, cw]),
      h('div', { class: 'foot' }, [
        h('button', { text: '直前の自分の入力を取消', onclick: function () { store.send({ type: 'undo', judge: judge }).then(function (r) { say(r.error || '取り消しました'); }); } }),
        fb])
    ]);
    el.innerHTML = ''; el.appendChild(pad);
    if (opts.keys) {
      var prev = keyHandlers[judge]; if (prev) document.removeEventListener('keydown', prev);
      document.addEventListener('keydown', keyHandlers[judge] = function (ev) {
        if (!document.body.contains(pad)) return;
        if (ev.repeat || /INPUT|SELECT/.test(ev.target.tagName)) return;
        var i = opts.keys.indexOf(ev.key.toLowerCase()); if (i < 0) return;
        var side = i < 3 ? 'red' : 'white', lv = ['strong', 'mid', 'weak'][i % 3];
        press(side, lv, (side === 'red' ? cr : cw).querySelectorAll('button')[i % 3]);
      });
    }
    function upd() {
      var snap = store.get(); if (!snap) return;
      var st = store.state();
      cr.who.textContent = snap.config.redName + ' が打った'; cw.who.textContent = snap.config.whiteName + ' が打った';
      stEl.textContent = store.online === false ? '接続が切れています' : STATUS[st.status];
      stEl.className = 'st ' + stCls(st.status);
      pad.classList.toggle('off', st.status !== 'running');
      var cfg = snap.config;
      jclock.textContent = C.fmtClock(cfg.durationSec > 0 ? cfg.durationSec * 1000 - st.clockMs : st.clockMs);
      [[hr, 'red', cfg.redName], [hw, 'white', cfg.whiteName]].forEach(function (p) {
        var left = Math.max(0, cfg.hp - st.damage[p[1]]);
        p[0].fill.style.width = (left / cfg.hp * 100) + '%';
        p[0].txt.textContent = p[2] + '  HP ' + (Math.round(left * 10) / 10);
      });
      // この試合で自分が押した回数（有効な入力のみ。ボタンは「打った側」なので相手側のダメージを数える）
      var n = { red: { strong: 0, mid: 0, weak: 0 }, white: { strong: 0, mid: 0, weak: 0 } }, valid = 0, bad = 0, ai = 0;
      st.log.forEach(function (e) {
        if (e.kind !== 'press' || e.judge !== judge) return;
        if (e.ignored || e.cancelled) { bad++; return; }
        valid++; if (e.aiuchi) ai++;
        var atk = e.side === 'red' ? 'white' : 'red'; if (n[atk][e.level] != null) n[atk][e.level]++;
      });
      ['strong', 'mid', 'weak'].forEach(function (lv) { cr[lv].cnt.textContent = n.red[lv]; cw[lv].cnt.textContent = n.white[lv]; });
      sumEl.textContent = 'この試合　有効 ' + valid + '回（うち相打ち ' + ai + '）・無効/取消 ' + bad + '回';
    }
    store.subscribe(upd); tickers.push(upd);
  }

  /* ---------- 進行役 ---------- */
  function mountReferee(el, store, opts) {
    opts = opts || {};
    var big = h('button', { class: 'big' });
    var msg = h('div', { class: 'muted' });
    function send(a) { store.send(a).then(function (r) { msg.textContent = r.error || ''; }); }
    big.addEventListener('pointerdown', function (ev) {
      ev.preventDefault();
      var st = store.state();
      if (st.status === 'ready') send({ type: 'start' });
      else if (st.status === 'running') send({ type: 'stop' });
      else if (st.status === 'stopped') send({ type: 'resume' });
    });
    var pr = h('button', { class: 'r', onclick: function () { send({ type: 'penalty', side: 'red', reason: '反則・場外' }); } });
    var pw = h('button', { class: 'w', onclick: function () { send({ type: 'penalty', side: 'white', reason: '反則・場外' }); } });
    var nameR = h('input', { placeholder: '赤の選手名' }), nameW = h('input', { placeholder: '白の選手名' });
    var logBox = h('div', { class: 'logbox' });
    var kids = [];
    if (opts.mini !== false) { var mini = h('div', { class: 'mini' }); kids.push(mini); }
    kids.push(big,
      h('div', { class: 'row' }, [pr, pw]),
      h('div', { class: 'row' }, [
        h('button', { text: '直前の入力を取消', onclick: function () { send({ type: 'undo' }); } }),
        h('button', { text: '試合終了（打ち切り）', onclick: function () { if (confirmEnd()) send({ type: 'end' }); } })]),
      msg,
      h('div', { class: 'card' }, [h('h3', { text: '次の試合' }), h('div', { class: 'row' }, [nameR, nameW,
        h('button', { class: 'btn pri', text: '次の試合へ（リセット）', onclick: function () {
          var c = {}; if (nameR.value.trim()) c.redName = nameR.value.trim(); if (nameW.value.trim()) c.whiteName = nameW.value.trim();
          send({ type: 'reset', config: c }); nameR.value = ''; nameW.value = '';
        } })])]),
      h('div', { class: 'card' }, [h('h3', { text: '入力の記録（新しい順）' }), logBox]));
    var rootEl = h('div', { class: 'ref' }, kids);
    el.innerHTML = ''; el.appendChild(rootEl);
    if (mini) mountDisplay(mini, store);
    var armed = 0;
    function confirmEnd() { var n = Date.now(); if (n - armed < 2500) { armed = 0; return true; } armed = n; msg.textContent = 'もう一度押すと試合を打ち切ります'; return false; }
    var lastLogKey = '';
    function upd() {
      var snap = store.get(); if (!snap) return;
      var st = store.state(), cfg = snap.config;
      big.textContent = { ready: '試合開始', running: '止め', stopped: '再開', ended: '試合終了' }[st.status];
      big.className = 'big ' + (st.status === 'running' ? 'stop' : st.status === 'ended' ? '' : 'go');
      big.disabled = st.status === 'ended';
      pr.textContent = sideLabel('red', cfg) + ' に反則・場外 ' + cfg.penalty;
      pw.textContent = sideLabel('white', cfg) + ' に反則・場外 ' + cfg.penalty;
      var key = st.log.length + ':' + snap.actions.length + ':' + cfg.redName + cfg.whiteName;
      if (key !== lastLogKey) { lastLogKey = key; logBox.innerHTML = logTable(cfg, st.log.slice().reverse()); }
    }
    store.subscribe(upd); tickers.push(upd);
  }

  function sideLabel(s, cfg) { var n = s === 'red' ? cfg.redName : cfg.whiteName, l = s === 'red' ? '赤' : '白'; return n === l ? l : l + '・' + n; }

  function logTable(cfg, log) {
    var rows = log.map(function (e) {
      var who = '';
      if (e.side && e.kind === 'press') { var a = e.side === 'red' ? 'white' : 'red'; who = '<span class="dot ' + a + '"></span> ' + esc(a === 'red' ? cfg.redName : cfg.whiteName) + ' → ' + esc(e.side === 'red' ? cfg.redName : cfg.whiteName); }
      else if (e.side) who = '<span class="dot ' + e.side + '"></span> ' + esc(e.side === 'red' ? cfg.redName : cfg.whiteName);
      var what;
      if (e.kind === 'press') what = '審判' + e.judge + '　' + C.LEVEL_LABEL[e.level] + (e.amount != null ? '　' + e.amount + (e.amount !== e.base ? '（素点' + e.base + '）' : '') : '') + (e.aiuchi ? '　相打ち' : '') + (e.late ? '　押し遅れ受付' : '') + (e.ignored ? '　無効：' + e.ignored : '');
      else if (e.kind === 'penalty') what = esc(e.text) + (e.amount != null ? '　' + e.amount : '');
      else if (e.kind === 'undo') what = '取り消し（' + esc(e.by) + '）';
      else what = esc(e.text || e.kind);
      return '<tr class="' + (e.cancelled ? 'x' : e.ignored ? 'ig' : '') + '"><td>' + C.fmtClock(e.clock) + '</td><td>' + who + '</td><td>' + what + '</td></tr>';
    });
    return rows.length ? '<table>' + rows.join('') + '</table>' : '<div class="muted">まだ記録がありません</div>';
  }

  /* ---------- 設定・集計 ---------- */
  function mountAdmin(el, store) {
    var f = {};
    function inp(key, label, type, attrs) {
      var i = h('input', Object.assign({ type: type || 'number', step: 'any' }, attrs || {}));
      f[key] = i; return h('label', { class: 'f' }, [label, i]);
    }
    var mode = h('select', {}, [h('option', { value: 'diminish', text: '逓減（押すほど効きが下がる）' }), h('option', { value: 'cap', text: '上限（一定量で止まる）' }), h('option', { value: 'none', text: '制限なし' })]);
    f.limitMode = mode;
    var tierBox = h('div', { class: 'grid2' }, [inp('t1', '100%で効く範囲（素点の累計）'), inp('t2', '50%で効く範囲の上限'), inp('t3r', 'それ以上の効き（%）')]);
    var capBox = h('div', { class: 'grid2' }, [inp('cap', '1人の審判が1選手に与えられる上限')]);
    var msg = h('div', { class: 'muted' });
    var statBox = h('div'), logBox = h('div', { class: 'logbox' });
    var form = h('div', { class: 'card' }, [
      h('h3', { text: '設定（試合が始まる前、またはリセット直後に変更できます）' }),
      h('div', { class: 'grid2' }, [inp('redName', '赤の選手名', 'text'), inp('whiteName', '白の選手名', 'text'), inp('hp', '負けになる累計ダメージ'), inp('durationSec', '試合時間（秒、0で無制限）'), inp('judges', 'ダメージ審判の人数', 'number', { min: 1, max: 9, step: 1 })]),
      h('h3', { text: '点数' }),
      h('div', { class: 'grid2' }, [inp('strong', '強'), inp('mid', '中'), inp('weak', '弱'), inp('penalty', '反則・場外')]),
      h('h3', { text: '1人の審判の影響を抑える方法' }), mode, tierBox, capBox,
      h('h3', { text: 'タイミング（ミリ秒）' }),
      h('div', { class: 'grid2' }, [inp('debounceMs', '連打をまとめる時間'), inp('aiuchiMs', '相打ちとみなす時間'), inp('stopGraceMs', '止め・時間切れ後に受け付ける押し遅れ')]),
      h('div', { class: 'row', style: 'margin-top:12px;display:flex;gap:10px;align-items:center' }, [
        h('button', { class: 'btn pri', text: '保存', onclick: save }),
        h('button', { class: 'btn', text: '保存して次の試合へ（リセット）', onclick: function () { save(true); } }), msg])
    ]);
    function showMode() { tierBox.style.display = mode.value === 'diminish' ? '' : 'none'; capBox.style.display = mode.value === 'cap' ? '' : 'none'; }
    mode.addEventListener('change', showMode);
    function fill(cfg) {
      ['redName', 'whiteName', 'hp', 'durationSec', 'judges', 'penalty', 'cap', 'debounceMs', 'aiuchiMs', 'stopGraceMs'].forEach(function (k) { f[k].value = cfg[k]; });
      ['strong', 'mid', 'weak'].forEach(function (k) { f[k].value = cfg.points[k]; });
      mode.value = cfg.limitMode;
      f.t1.value = cfg.tiers[0].upto; f.t2.value = cfg.tiers[1].upto; f.t3r.value = cfg.tiers[2].rate * 100;
      showMode();
    }
    function save(reset) {
      var n = function (k) { return +f[k].value; };
      var c = { redName: f.redName.value, whiteName: f.whiteName.value, hp: n('hp'), durationSec: n('durationSec'), judges: Math.max(1, Math.round(n('judges'))),
        penalty: n('penalty'), cap: n('cap'), debounceMs: n('debounceMs'), aiuchiMs: n('aiuchiMs'), stopGraceMs: n('stopGraceMs'), limitMode: mode.value,
        points: { strong: n('strong'), mid: n('mid'), weak: n('weak') },
        tiers: [{ upto: n('t1'), rate: 1 }, { upto: n('t2'), rate: 0.5 }, { upto: null, rate: n('t3r') / 100 }] };
      store.send(reset === true ? { type: 'reset', config: c } : { type: 'config', config: c }).then(function (r) { msg.textContent = r.error || '保存しました'; dirty = false; });
    }
    var dirty = false;
    form.addEventListener('input', function () { dirty = true; });
    var csvBtn = h('button', { class: 'btn', text: 'この試合の記録をCSVで保存', onclick: function () {
      var snap = store.get(), st = store.state();
      var blob = new Blob(['\ufeff' + C.toCSV(snap.config, st, snap.matchNo)], { type: 'text/csv' });
      var a = h('a', { href: URL.createObjectURL(blob), download: 'chanbara60_match' + snap.matchNo + '.csv' }); document.body.appendChild(a); a.click(); a.remove();
    } });
    var copyBtn = h('button', { class: 'btn', text: 'CSVをコピー', onclick: function () {
      var snap = store.get(), st = store.state();
      Promise.resolve().then(function () { return navigator.clipboard.writeText(C.toCSV(snap.config, st, snap.matchNo)); })
        .then(function () { copyBtn.textContent = 'コピーしました'; }, function () { copyBtn.textContent = 'コピーできませんでした'; });
      setTimeout(function () { copyBtn.textContent = 'CSVをコピー'; }, 2000);
    } });
    el.innerHTML = '';
    el.appendChild(h('div', { class: 'ref' }, [form,
      h('div', { class: 'card' }, [h('h3', { text: '審判ごとの集計（この試合）' }), statBox]),
      h('div', { class: 'card' }, [h('h3', { text: '入力の記録' }), h('div', { style: 'display:flex;gap:8px;margin-bottom:8px' }, [csvBtn, copyBtn]), logBox])]));
    var filled = false, lastKey = '';
    function upd() {
      var snap = store.get(); if (!snap) return;
      if (!filled || !dirty) { fill(snap.config); filled = true; }
      var st = store.state();
      var key = JSON.stringify(st.damage) + st.log.length + snap.matchNo;
      if (key === lastKey) return; lastKey = key;
      var cfg = snap.config;
      statBox.innerHTML = '<table><tr><th>審判</th><th>強</th><th>中</th><th>弱</th><th>無効</th><th>取消</th><th>' + esc(cfg.redName) + 'へ</th><th>' + esc(cfg.whiteName) + 'へ</th></tr>' +
        C.judgeStats(cfg, st).map(function (r) { return '<tr><td>' + r.judge + '</td><td>' + r.strong + '</td><td>' + r.mid + '</td><td>' + r.weak + '</td><td>' + r.ignored + '</td><td>' + r.cancelled + '</td><td>' + r.red + '</td><td>' + r.white + '</td></tr>'; }).join('') + '</table>';
      logBox.innerHTML = logTable(cfg, st.log.slice().reverse());
    }
    store.subscribe(upd);
  }

  /* ---------- 接続表示（右下の小さな表示） ---------- */
  // 画面が自動で消えると通信が切れるので、対応するブラウザでは画面を点けたままにする
  var wakeLock = null;
  function keepAwake() {
    if (!('wakeLock' in navigator) || wakeLock) return;
    navigator.wakeLock.request('screen').then(function (w) { wakeLock = w; w.addEventListener('release', function () { wakeLock = null; }); }).catch(function () {});
  }
  document.addEventListener('pointerdown', keepAwake);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') keepAwake(); });

  function mountConn(store) {
    keepAwake();
    if (!store.room) return;
    var b = h('div', { style: 'position:fixed;right:8px;bottom:6px;font-size:12px;padding:3px 9px;border-radius:99px;background:#22252b;color:#9a9890;z-index:9;pointer-events:none' });
    document.body.appendChild(b);
    function upd() {
      b.textContent = '部屋 ' + store.room + (store.isHost ? '（中心）' : '') + '・' + (store.error ? store.error : store.online ? '接続中' : '接続しています…');
      b.style.color = store.error ? '#ffb3b3' : store.online ? '#7fe09a' : '#e9b949';
    }
    store.subscribe(upd); setInterval(upd, 1000); upd();
  }

  root.C60UI = { mountConn: mountConn, serverStore: serverStore, localStore: localStore, mountDisplay: mountDisplay, mountJudge: mountJudge, mountReferee: mountReferee, mountAdmin: mountAdmin, h: h };
})(this);
