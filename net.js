/* ブラウザだけで動く版（GitHub Pages 用）。表示画面の端末が「中心（ホスト）」になり、
 * 進行役・審判・設定の端末は部屋番号でつながる（PeerJS / WebRTC）。 */
(function (root) {
  'use strict';
  var C = root.C60;
  var PEERJS = 'vendor/peerjs.min.js';
  // 試験用：?peerhost=host:port で自前の接続仲介サーバーを使う（通常は PeerJS の無料サーバー）
  function peerOpts() {
    var ph = new URLSearchParams(location.search).get('peerhost');
    if (!ph) return {};
    var p = ph.split(':'); return { host: p[0], port: +(p[1] || 9000), path: '/', secure: false };
  }
  function loadPeer(cb) {
    if (root.Peer) return cb();
    var s = document.createElement('script'); s.src = PEERJS; s.onload = cb;
    s.onerror = function () { document.body.insertAdjacentHTML('afterbegin', '<div style="background:#7d1414;color:#fff;padding:8px">接続用の部品を読み込めませんでした。ページを再読み込みしてください。</div>'); };
    document.head.appendChild(s);
  }
  function peerId(room) { return 'chanbara60-room-' + room; }

  /* ホスト：試合の本体を持ち、全端末に状態を配る */
  function hostStore(room, role) {
    var KEY = 'c60-room-' + room;
    var m = new C.Match(), subs = [], conns = [];
    try {
      var saved = JSON.parse(localStorage.getItem(KEY));
      if (saved) { m.config = C.mergeConfig(m.config, saved.config); m.actions = saved.actions || []; m.seq = saved.seq || 0; m.matchNo = saved.matchNo || 1; }
    } catch (e) {}
    function persist() { try { localStorage.setItem(KEY, JSON.stringify({ config: m.config, actions: m.actions, seq: m.seq, matchNo: m.matchNo })); } catch (e) {} }
    function archive() {
      if (!m.actions.length) return;
      try {
        var k = 'c60-log-' + room, list = JSON.parse(localStorage.getItem(k) || '[]');
        list.push({ matchNo: m.matchNo, config: m.config, actions: m.actions });
        localStorage.setItem(k, JSON.stringify(list.slice(-200)));
      } catch (e) {}
    }
    function presence() {
      var p = {}; p[role] = 1;
      conns.forEach(function (c) { if (c.open) { var r = (c.metadata && c.metadata.role) || 'other'; p[r] = (p[r] || 0) + 1; } });
      return p;
    }
    function snap() { var s = m.snapshot(); s.presence = presence(); return s; }
    function broadcast() {
      var s = snap();
      conns.forEach(function (c) { if (c.open) c.send({ kind: 'snap', snap: s }); });
      subs.forEach(function (f) { f(); });
    }
    function apply(a) {
      if (a.type === 'reset') archive();
      var r = m.apply(a, Date.now());
      persist(); broadcast(); return r;
    }
    var store = {
      online: false, room: room, isHost: true,
      get: snap,
      now: function () { return Date.now(); },
      state: function () { return C.compute(m.config, m.actions, Date.now()); },
      send: function (a) { return Promise.resolve(apply(a)); },
      subscribe: function (f) { subs.push(f); f(); },
      logs: function () { try { return JSON.parse(localStorage.getItem('c60-log-' + room) || '[]'); } catch (e) { return []; } }
    };
    loadPeer(function () {
      var peer, retry = 0;
      function open() {
        peer = new root.Peer(peerId(room), peerOpts());
        peer.on('open', function () { store.online = true; store.error = null; retry = 0; broadcast(); });
        peer.on('connection', function (c) {
          conns.push(c);
          c.on('open', function () { c.send({ kind: 'snap', snap: snap() }); broadcast(); });
          c.on('data', function (d) { if (d && d.kind === 'action') c.send({ kind: 'ack', req: d.req, r: apply(d.a) }); });
          c.on('close', function () { conns = conns.filter(function (x) { return x !== c; }); broadcast(); });
        });
        peer.on('error', function (e) {
          store.online = false;
          store.error = e.type === 'unavailable-id' ? 'この部屋番号はほかの端末が中心として使っています' : '接続エラー：' + e.type;
          subs.forEach(function (f) { f(); });
        });
        peer.on('disconnected', function () { store.online = false; subs.forEach(function (f) { f(); }); setTimeout(function () { if (!peer.destroyed) peer.reconnect(); }, 1000); });
        peer.on('close', function () { if (retry++ < 30) setTimeout(open, 2000); });
      }
      open();
    });
    return store;
  }

  /* 参加端末：ホストに入力を送り、状態を受け取る */
  function clientStore(room, role) {
    var subs = [], snapv = null, offset = 0, conn = null, req = 0, waits = {};
    var store = {
      online: false, room: room,
      get: function () { return snapv; },
      now: function () { return Date.now() + offset; },
      state: function () { return snapv && C.compute(snapv.config, snapv.actions, store.now()); },
      send: function (a) {
        if (!conn || !conn.open) return Promise.resolve({ error: '中心の端末（表示画面）につながっていません' });
        var id = ++req;
        return new Promise(function (res) {
          waits[id] = res; conn.send({ kind: 'action', req: id, a: a });
          setTimeout(function () { if (waits[id]) { delete waits[id]; res({ error: '応答がありません' }); } }, 4000);
        });
      },
      subscribe: function (f) { subs.push(f); if (snapv) f(); }
    };
    function notify() { subs.forEach(function (f) { f(); }); }
    loadPeer(function () {
      var peer = new root.Peer(peerOpts());
      function connect() {
        conn = peer.connect(peerId(room), { reliable: true, metadata: { role: role } });
        conn.on('open', function () { store.online = true; store.error = null; notify(); });
        conn.on('data', function (d) {
          if (d.kind === 'snap') { snapv = d.snap; offset = snapv.serverNow - Date.now(); store.online = true; notify(); }
          else if (d.kind === 'ack' && waits[d.req]) { waits[d.req](d.r); delete waits[d.req]; }
        });
        conn.on('close', function () { store.online = false; notify(); setTimeout(connect, 1500); });
      }
      peer.on('open', connect);
      peer.on('error', function (e) {
        store.online = false;
        store.error = e.type === 'peer-unavailable' ? '部屋 ' + room + ' が見つかりません（表示画面が開いているか確認）' : '接続エラー：' + e.type;
        notify();
        if (e.type === 'peer-unavailable') setTimeout(connect, 3000);
      });
      peer.on('disconnected', function () { setTimeout(function () { if (!peer.destroyed) peer.reconnect(); }, 1000); });
    });
    return store;
  }

  // ページ共通：URLに room があればブラウザ版、なければ会場サーバー版
  function pickStore(role, forceHost) {
    var q = new URLSearchParams(location.search), room = q.get('room');
    if (!room) return root.C60UI.serverStore(role);
    room = room.replace(/[^0-9a-zA-Z]/g, '').slice(0, 12);
    return (forceHost || q.get('host') === '1') ? hostStore(room, role) : clientStore(room, role);
  }

  root.C60NET = { hostStore: hostStore, clientStore: clientStore, pickStore: pickStore };
})(this);
