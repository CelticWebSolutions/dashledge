// Market Watch (built-in kind 'markets'). In the app, markets_watch tells the collector
// (widgets/collectors/markets/collect.mjs) what to stream and the view then polls
// /widget-view/markets/market.json, {status, series:{SYM:{name, points, price, close,
// time, session}}}. The demo has no collector, so markets_watch also teaches the calling
// dashboard frame's fetch to answer that one URL from the made-up session below.
// No `logo` is set, so every symbol shows its lettered badge (no network, no brand art).
import {page, slot} from '../layout.js';

const MIN = 60000;
const names = {
  SPY: ['SPDR S&P 500 ETF Trust', 684.2], QQQ: ['Invesco QQQ Trust', 612.4], DIA: ['SPDR Dow Jones Industrial Average ETF', 471.9],
  IWM: ['iShares Russell 2000 ETF', 247.3], AAPL: ['Apple Inc.', 268.15], NVDA: ['NVIDIA Corporation', 191.6],
  MSFT: ['Microsoft Corporation', 528.4], AMZN: ['Amazon.com, Inc.', 241.85], GOOGL: ['Alphabet Inc. Class A', 302.7],
  TSLA: ['Tesla, Inc.', 418.3], AMD: ['Advanced Micro Devices, Inc.', 236.4], META: ['Meta Platforms, Inc.', 712.9],
};
// Each symbol's mood today, as a drift over the session (fraction of the close).
const drift = {SPY: .006, QQQ: .009, DIA: .002, IWM: -.004, AAPL: .011, NVDA: .021, MSFT: -.006, AMZN: .008, GOOGL: .013, TSLA: -.017, AMD: .015, META: .004};

// A small seeded generator, so a symbol's morning looks the same on every load.
function rng(seed) {
  let s = [...seed].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 2166136261);
  return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

const series = {};
const start = Date.now();
function build(sym) {
  const [name, close] = names[sym] || [sym, 50 + (rng(sym)() * 250)];
  const r = rng(sym), trend = drift[sym] ?? (r() - .45) * .02, vol = close * .0011;
  // Six and a half hours of minute bars ending now, a regular session in progress.
  const points = [];
  let p = close * (1 + (r() - .5) * .004);
  const first = Math.floor(start / MIN) * MIN - 389 * MIN;
  for (let i = 0; i < 390; i++) {
    const pull = (close * (1 + trend * i / 389) - p) * .04;
    p += pull + (r() - .5) * vol * 2 + Math.sin(i / 37 + r()) * vol * .3;
    points.push([first + i * MIN, Math.round(p * 100) / 100]);
  }
  return {name, close, points, price: points.at(-1)[1], time: start, session: 'Regular session', r, vol, target: close * (1 + trend)};
}
function sym(s) { return series[s] ||= build(s); }

// Trades arrive about once a second; a new minute bar every minute.
let lastTick = 0;
function tick() {
  const now = Date.now();
  if (now - lastTick < 900) return;
  lastTick = now;
  for (const s of Object.values(series)) {
    if (s.r() < .25) continue; // not every symbol trades every second
    const pull = (s.target - s.price) * .01;
    s.price = Math.round((s.price + pull + (s.r() - .5) * s.vol * .9) * 100) / 100;
    s.time = now;
    const bar = Math.floor(now / MIN) * MIN, last = s.points.at(-1);
    if (bar > last[0]) { s.points.push([bar, s.price]); if (s.points.length > 420) s.points.shift(); }
    else last[1] = s.price;
  }
}
function snapshot(symbols) {
  for (const s of symbols) sym(s);
  tick();
  const out = {};
  for (const [k, s] of Object.entries(series)) out[k] = {name: s.name, points: s.points, price: s.price, close: s.close, time: s.time, session: s.session};
  return {status: 'Connected', series: out};
}

let watched = Object.keys(names).slice(0, 10);
const FEED = /\/widget-view\/markets\/market\.json(?:$|\?)/;
function patch(win) {
  if (!win || win.__deskMarkets) return;
  const original = win.fetch.bind(win);
  win.__deskMarkets = true;
  win.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input?.url || String(input);
    if (FEED.test(url.split('#')[0]))
      return Promise.resolve(new win.Response(JSON.stringify(snapshot(watched)), {status: 200, headers: {'content-type': 'application/json'}}));
    return original(input, init);
  };
}
// Every same-origin frame below the host: the dashboard, wherever the page nests it.
function patchFrames(win = window) {
  for (let i = 0; i < win.frames.length; i++) {
    try { const child = win.frames[i]; void child.document; patch(child); patchFrames(child); } catch {}
  }
}

export const handlers = {
  markets_watch({symbols}) {
    if (!Array.isArray(symbols) || !symbols.length || symbols.length > 30) throw new Error('Choose between 1 and 30 valid ticker symbols.');
    watched = [...new Set([...watched, ...symbols])].slice(-30);
    for (const s of symbols) sym(s);
    patchFrames();
    return null;
  },
  markets_connect() { return null; },
};

export const pages = [page('markets', 'Markets', 'One', [slot('desk-mw', 'markets', {marketSymbol: 'NVDA'})], 55)];
