/* Chanbara60 判定エンジン（ブラウザ／Node 共通）
 * すべての操作を「アクション」の列として保存し、毎回最初から再計算する（取り消しが確実にできるように）。 */
(function (root) {
  'use strict';

  var DEFAULT_CONFIG = {
    redName: '赤',
    whiteName: '白',
    hp: 100,                       // 負けになる累計ダメージ
    points: { strong: 9, mid: 5, weak: 2 },  // 3人全員が強を押す打突4回で100に届く
    judges: 3,                     // ダメージ審判の人数
    limitMode: 'diminish',         // 'diminish' 逓減 / 'cap' 上限 / 'none' 制限なし
    cap: 60,                       // 上限方式：1人の審判が1人の選手に与えられる最大ダメージ
    tiers: [                       // 逓減方式：その審判の入力累計（素点）ごとの効き
      { upto: 40, rate: 1 },
      { upto: 60, rate: 0.5 },
      { upto: null, rate: 0.25 }   // null = それ以上
    ],
    debounceMs: 300,               // 同じ審判・同じ選手への連打をまとめる時間
    aiuchiMs: 300,                 // 赤白両方を押したら相打ちとみなす時間
    stopGraceMs: 700,              // 止め・時間切れの後でも受け付ける押し遅れ
    durationSec: 60,               // 試合時間
    penalty: 10                    // 進行役の反則・場外ダメージ
  };

  var LEVEL_LABEL = { strong: '強', mid: '中', weak: '弱' };
  var SIDES = ['red', 'white'];
  function other(s) { return s === 'red' ? 'white' : 'red'; }

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function mergeConfig(base, patch) {
    var c = clone(base);
    if (!patch) return c;
    Object.keys(patch).forEach(function (k) {
      if (k === 'points') Object.assign(c.points, patch.points);
      else c[k] = patch[k];
    });
    return c;
  }

  // 逓減：素点 r から r+add までを段階ごとの効きで積分
  function diminished(tiers, r, add) {
    var eff = 0, pos = r, end = r + add, lo = 0;
    for (var i = 0; i < tiers.length && pos < end; i++) {
      var hi = tiers[i].upto == null ? Infinity : tiers[i].upto;
      if (pos < hi) {
        var seg = Math.min(end, hi) - Math.max(pos, lo);
        if (seg > 0) { eff += seg * tiers[i].rate; pos += seg; }
      }
      lo = hi;
    }
    return eff;
  }

  function round1(x) { return Math.round(x * 10) / 10; }

  /* アクション列から状態を計算する。now を渡すと時計・時間切れも反映する。 */
  function compute(config, actions, now) {
    var cfg = config;
    var st = {
      status: 'ready',           // ready / running / stopped / ended
      elapsedMs: 0,
      runningSince: null,        // running 中ならその開始時刻
      stoppedAt: null,
      endedAt: null,
      endReason: null,           // ko / time / referee
      damage: { red: 0, white: 0 },
      given: {},                 // given[judge][side] = { raw, eff, presses }
      log: [],
      result: null
    };
    for (var j = 1; j <= cfg.judges; j++) st.given[j] = { red: { raw: 0, eff: 0, n: 0 }, white: { raw: 0, eff: 0, n: 0 } };
    var lastPress = {};          // key judge:side -> t（連打判定）
    var cancelled = {};
    actions.forEach(function (a) { if (a.type === 'undo' && a.target != null) cancelled[a.target] = true; });
    var durMs = cfg.durationSec * 1000;

    function clockAt(t) {
      return st.status === 'running' ? st.elapsedMs + (t - st.runningSince) : st.elapsedMs;
    }
    function checkTime(t) {
      if (st.status === 'running' && cfg.durationSec > 0 && clockAt(t) >= durMs) {
        var tEnd = st.runningSince + (durMs - st.elapsedMs);
        st.elapsedMs = durMs; st.status = 'ended'; st.endedAt = tEnd; st.endReason = 'time';
        st.runningSince = null;
        st.log.push({ t: tEnd, clock: durMs, kind: 'system', text: '時間切れ' });
      }
    }
    function accepting(t) {
      if (st.status === 'running') return { ok: true };
      if (st.status === 'stopped' && t - st.stoppedAt <= cfg.stopGraceMs) return { ok: true, late: true };
      if (st.status === 'ended') {
        var g = st.endReason === 'ko' ? cfg.aiuchiMs : cfg.stopGraceMs;
        if (st.endReason !== 'referee' && t - st.endedAt <= g) return { ok: true, late: true };
      }
      return { ok: false };
    }
    function addDamage(side, amount, t) {
      st.damage[side] = round1(st.damage[side] + amount);
      if (st.status !== 'ended' && st.damage[side] >= cfg.hp) {
        if (st.status === 'running') { st.elapsedMs = clockAt(t); st.runningSince = null; }
        st.status = 'ended'; st.endedAt = t; st.endReason = 'ko';
      }
    }

    actions.forEach(function (a) {
      var t = a.t;
      checkTime(t);
      var clock = clockAt(t);
      var entry = { id: a.id, t: t, clock: clock, kind: a.type };
      switch (a.type) {
        case 'start':
          if (st.status !== 'ready') return;
          st.status = 'running'; st.runningSince = t;
          entry.text = '試合開始'; break;
        case 'stop':
          if (st.status !== 'running') return;
          st.elapsedMs = clock; st.runningSince = null; st.status = 'stopped'; st.stoppedAt = t;
          entry.text = '止め'; break;
        case 'resume':
          if (st.status !== 'stopped') return;
          st.status = 'running'; st.runningSince = t; st.stoppedAt = null;
          entry.text = '再開'; break;
        case 'end':
          if (st.status === 'ended' || st.status === 'ready') return;
          st.elapsedMs = clock; st.runningSince = null;
          st.status = 'ended'; st.endedAt = t; st.endReason = 'referee';
          entry.text = '進行役が試合終了'; break;
        case 'penalty': {
          if (cancelled[a.id]) { entry.cancelled = true; entry.text = '反則・場外（取消済）'; entry.side = a.side; break; }
          if (st.status === 'ready' || (st.status === 'ended' && st.endReason !== 'time' && !accepting(t).ok)) { return; }
          entry.side = a.side; entry.amount = cfg.penalty; entry.text = (a.reason || '反則・場外');
          addDamage(a.side, cfg.penalty, t);
          break;
        }
        case 'press': {
          entry.judge = a.judge; entry.side = a.side; entry.level = a.level;
          var g = st.given[a.judge] && st.given[a.judge][a.side];
          if (!g || !cfg.points[a.level]) { entry.ignored = '不正な入力'; break; }
          if (cancelled[a.id]) { entry.cancelled = true; break; }
          var acc = accepting(t);
          if (!acc.ok) { entry.ignored = st.status === 'ready' ? '開始前' : (st.status === 'ended' ? '試合終了後' : '停止中'); break; }
          var key = a.judge + ':' + a.side;
          if (lastPress[key] != null && t - lastPress[key] < cfg.debounceMs) { entry.ignored = '連打'; break; }
          lastPress[key] = t;
          var base = cfg.points[a.level], eff;
          if (cfg.limitMode === 'cap') eff = Math.max(0, Math.min(base, cfg.cap - g.eff));
          else if (cfg.limitMode === 'diminish') eff = diminished(cfg.tiers, g.raw, base);
          else eff = base;
          eff = round1(eff);
          g.raw += base; g.eff = round1(g.eff + eff); g.n++;
          entry.base = base; entry.amount = eff; entry.late = !!acc.late;
          var otherKey = a.judge + ':' + other(a.side);
          if (lastPress[otherKey] != null && t - lastPress[otherKey] <= cfg.aiuchiMs) {
            entry.aiuchi = true;
            for (var k = st.log.length - 1; k >= 0; k--) {
              var e = st.log[k];
              if (e.kind === 'press' && e.judge === a.judge && e.side === other(a.side) && !e.ignored && !e.cancelled) { e.aiuchi = true; break; }
            }
          }
          addDamage(a.side, eff, t);
          break;
        }
        case 'undo':
          entry.text = '取り消し'; entry.target = a.target; entry.by = a.by; break;
        default: return;
      }
      st.log.push(entry);
    });
    if (now != null) checkTime(now);
    st.clockMs = now != null ? clockAt(now) : st.elapsedMs;

    // 結果
    if (st.status === 'ended') {
      var rKO = st.damage.red >= cfg.hp, wKO = st.damage.white >= cfg.hp;
      if (rKO && wKO) st.result = { winner: null, text: '相打ち（両者規定ダメージ）' };
      else if (rKO) st.result = { winner: 'white', text: cfg.whiteName + ' の勝ち' };
      else if (wKO) st.result = { winner: 'red', text: cfg.redName + ' の勝ち' };
      else if (st.damage.red < st.damage.white) st.result = { winner: 'red', text: cfg.redName + ' の判定勝ち' };
      else if (st.damage.white < st.damage.red) st.result = { winner: 'white', text: cfg.whiteName + ' の判定勝ち' };
      else st.result = { winner: null, text: '引き分け' };
    }
    return st;
  }

  // 取り消しの対象を探す（judge 指定ならその審判の直前の入力、なければ全体の直前の入力・反則）
  function findUndoTarget(cfg, actions, judge) {
    var st = compute(cfg, actions);
    for (var i = st.log.length - 1; i >= 0; i--) {
      var e = st.log[i];
      if (e.cancelled || e.ignored || e.amount === 0) continue;
      if (judge != null) { if (e.kind === 'press' && e.judge === judge) return e.id; }
      else if (e.kind === 'press' || e.kind === 'penalty') return e.id;
    }
    return null;
  }

  /* 1試合分の状態を持つ。サーバーでもシミュレーターでも同じものを使う。 */
  function Match(config) {
    this.config = mergeConfig(DEFAULT_CONFIG, config);
    this.actions = [];
    this.seq = 0;
    this.matchNo = 1;
  }
  Match.prototype.apply = function (a, now) {
    now = now == null ? Date.now() : now;
    if (a.type === 'config') {
      if (this.actions.length) return { error: '試合中は設定を変えられません。リセットしてから変更してください。' };
      this.config = mergeConfig(this.config, a.config); return { ok: true };
    }
    if (a.type === 'reset') { this.actions = []; this.matchNo++; if (a.config) this.config = mergeConfig(this.config, a.config); return { ok: true }; }
    var act = { id: ++this.seq, t: now, type: a.type };
    if (a.type === 'press') { act.judge = +a.judge; act.side = a.side; act.level = a.level; }
    if (a.type === 'penalty') { act.side = a.side; act.reason = a.reason; }
    if (a.type === 'undo') {
      act.by = a.judge != null ? '審判' + a.judge : '進行役';
      act.target = findUndoTarget(this.config, this.actions, a.judge != null ? +a.judge : null);
      if (act.target == null) return { error: '取り消せる入力がありません' };
    }
    this.actions.push(act);
    return { ok: true, id: act.id };
  };
  Match.prototype.snapshot = function (now) {
    now = now == null ? Date.now() : now;
    return { config: this.config, matchNo: this.matchNo, serverNow: now, state: compute(this.config, this.actions, now), actions: this.actions };
  };

  // 審判ごとの集計（研修・検証用）
  function judgeStats(config, state) {
    var rows = [];
    for (var j = 1; j <= config.judges; j++) {
      var r = { judge: j, strong: 0, mid: 0, weak: 0, ignored: 0, cancelled: 0, red: state.given[j].red.eff, white: state.given[j].white.eff };
      state.log.forEach(function (e) {
        if (e.kind !== 'press' || e.judge !== j) return;
        if (e.cancelled) r.cancelled++; else if (e.ignored) r.ignored++; else r[e.level]++;
      });
      rows.push(r);
    }
    return rows;
  }

  function fmtClock(ms) {
    var s = Math.max(0, ms) / 1000;
    var m = Math.floor(s / 60), sec = s - m * 60;
    return m + ':' + (sec < 10 ? '0' : '') + sec.toFixed(2);
  }

  function toCSV(config, state, matchNo) {
    var head = ['試合番号', '時刻', '試合時計', '種類', '審判', 'ダメージを受けた選手', '強弱', '素点', 'ダメージ', '相打ち', '押し遅れ受付', '無効理由', '取消', 'メモ'];
    var rows = [head];
    state.log.forEach(function (e) {
      rows.push([
        matchNo, new Date(e.t).toISOString(), fmtClock(e.clock),
        { press: 'ダメージ入力', penalty: '反則・場外', undo: '取り消し', start: '開始', stop: '止め', resume: '再開', end: '終了', system: 'システム' }[e.kind] || e.kind,
        e.judge || '', e.side ? (e.side === 'red' ? config.redName + '(赤)' : config.whiteName + '(白)') : '',
        e.level ? LEVEL_LABEL[e.level] : '', e.base != null ? e.base : '', e.amount != null ? e.amount : '',
        e.aiuchi ? '相打ち' : '', e.late ? '○' : '', e.ignored || '', e.cancelled ? '取消' : '', e.text || ''
      ]);
    });
    return rows.map(function (r) { return r.map(function (v) { v = String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(','); }).join('\n');
  }

  var api = { DEFAULT_CONFIG: DEFAULT_CONFIG, LEVEL_LABEL: LEVEL_LABEL, SIDES: SIDES, Match: Match, compute: compute, judgeStats: judgeStats, fmtClock: fmtClock, toCSV: toCSV, mergeConfig: mergeConfig, diminished: diminished };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.C60 = api;
})(this);
