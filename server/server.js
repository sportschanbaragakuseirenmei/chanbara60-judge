// Chanbara60 審判システム 会場用サーバー（追加インストール不要：Node.js だけで動きます）
// 起動: node server/server.js（リポジトリのいちばん上のフォルダで）   → 表示されたアドレスを各端末のブラウザで開く
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const C60 = require('../engine.js');

const PORT = +process.env.PORT || 8060;
const PUB = path.resolve(__dirname, '..');
const LOGDIR = path.join(__dirname, 'logs');
fs.mkdirSync(LOGDIR, { recursive: true });

const SETTINGS = path.join(__dirname, 'settings.json');
let saved = null;
try { saved = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch (e) { /* 初回 */ }
const match = new C60.Match(saved);

const clients = new Set();
const presence = {};   // 接続中の端末（役割ごと）

function broadcast() {
  const snap = match.snapshot();
  snap.presence = presence;
  const data = 'data: ' + JSON.stringify(snap) + '\n\n';
  for (const res of clients) res.write(data);
}

function saveLog() {
  if (!match.actions.length) return;
  const snap = match.snapshot();
  const stamp = new Date(match.actions[0].t).toISOString().replace(/[:.]/g, '-');
  const base = path.join(LOGDIR, `match${String(match.matchNo).padStart(3, '0')}_${stamp}`);
  fs.writeFileSync(base + '.json', JSON.stringify({ config: snap.config, actions: snap.actions, result: snap.state.result, damage: snap.state.damage }, null, 1));
  fs.writeFileSync(base + '.csv', '\ufeff' + C60.toCSV(snap.config, snap.state, match.matchNo));
}

// 時間切れや押し遅れ猶予の終わりを全端末に知らせるための見張り
let lastKey = '';
setInterval(() => {
  const s = match.snapshot().state;
  const key = s.status + '|' + s.endReason + '|' + s.damage.red + '|' + s.damage.white;
  if (key !== lastKey) { lastKey = key; broadcast(); if (s.status === 'ended') saveLog(); }
}, 100);

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  return out;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write('retry: 1000\n\n');
    const role = (url.searchParams.get('role') || 'other').slice(0, 20);
    presence[role] = (presence[role] || 0) + 1;
    clients.add(res);
    broadcast();
    const ping = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => { clearInterval(ping); clients.delete(res); presence[role]--; if (!presence[role]) delete presence[role]; broadcast(); });
    return;
  }
  if (url.pathname === '/api/action' && req.method === 'POST') {
    const now = Date.now();   // 時刻はサーバー側で付ける（端末の時計のずれに左右されない）
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e5) req.destroy(); });
    req.on('end', () => {
      let a; try { a = JSON.parse(body); } catch (e) { res.writeHead(400); return res.end('{"error":"bad json"}'); }
      if (a.type === 'reset') saveLog();
      const r = match.apply(a, now);
      if (a.type === 'config' && r.ok) fs.writeFileSync(SETTINGS, JSON.stringify(match.config, null, 1));
      if (a.type === 'reset' && a.config && r.ok) fs.writeFileSync(SETTINGS, JSON.stringify(match.config, null, 1));
      res.writeHead(r.error ? 409 : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
      broadcast();
    });
    return;
  }
  if (url.pathname === '/api/info') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ addresses: lanAddresses(), port: PORT }));
  }
  let p = url.pathname === '/' ? '/index.html' : url.pathname;
  const file = path.join(PUB, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(buf);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('Chanbara60 審判システム 起動しました');
  console.log('このPCで開く:   http://localhost:' + PORT + '/');
  for (const ip of lanAddresses()) console.log('他の端末から:   http://' + ip + ':' + PORT + '/');
  console.log('止めるときは Ctrl+C');
});
