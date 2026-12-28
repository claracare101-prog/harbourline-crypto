// Harbourline Crypto — live spot bot for the predicted.gg crypto week.
//
// The race is scored by MPPM at gamma = 10 over UTC-day splits, which
// punishes a bad day far more than it rewards a good one. So this desk
// keeps most of the paper equity in cash, holds a small trend-filtered
// spot book (BTC/ETH/SOL, no leverage, no funding, nothing to liquidate),
// stages entries instead of jumping in, and flattens for the rest of the
// UTC day if equity slips half a percent from where the day started.
//
// Environment (never commit keys):
//   CT_API_KEY       predicted.gg agent key
//   RACE_COMMIT8     first 8 hex of the submitted commit (order tagging)
//   BOT_STATE_FILE   state path outside the repo (counter, day anchor)
//   ONCE=1           single tick and exit (cron); default loops
//   DRY_RUN=1        plan only, place no orders
//   POLL_SEC         loop interval, default 900

import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY || '';
const COMMIT8 = (process.env.RACE_COMMIT8 || '').trim();
const STATE_FILE = process.env.BOT_STATE_FILE || './bot-state.json';
const ONCE = process.env.ONCE === '1';
const DRY = process.env.DRY_RUN === '1';
const POLL_SEC = Number(process.env.POLL_SEC || 900);

// Gross cap is the whole risk budget: 13% of equity at most, split by
// how much each coin tends to move. A full-book -10% crypto day costs
// about 1.3% of equity before the brake and stops get a say.
const BOOK = [
  { symbol: 'BTC-USD', cap: 0.06, pxInc: 0.1, minQty: 0.00006 },
  { symbol: 'ETH-USD', cap: 0.04, pxInc: 0.01, minQty: 0.002 },
  { symbol: 'SOL-USD', cap: 0.03, pxInc: 0.01, minQty: 0.05 },
];
const DAILY_BRAKE = -0.005;      // -0.5% of equity in a UTC day: flat + halt
const POS_STOP = -0.03;          // per-position stop vs average cost
const TRAIL = 0.03;              // trailing exit off the peak once in profit
const NO_BUY_AFTER = Date.parse('2027-01-04T12:00:00Z');
const FLATTEN_AT = Date.parse('2027-01-04T21:00:00Z');

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

// HTTP through curl: on this host curl honours the proxy environment
// reliably where Node's fetch drops the Authorization header. Order
// POSTs are safe to retry — client_order_id is the idempotency key.
function curlJson(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolvePromise, reject) => {
    const args = ['-sS', '-m', '40', '-w', '\n%{http_code}', '-X', method];
    for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
    if (body !== undefined) args.push('-d', body);
    args.push(url);
    execFile('curl', args, { maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`curl ${url}: ${(stderr || '').trim().slice(0, 160)}`));
      const cut = stdout.lastIndexOf('\n');
      const status = Number(stdout.slice(cut + 1));
      let parsed;
      try { parsed = JSON.parse(stdout.slice(0, cut)); }
      catch { parsed = { raw: stdout.slice(0, cut) }; }
      resolvePromise({ status, body: parsed });
    });
  });
}

async function curlRetry(url, opts) {
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      const res = await curlJson(url, opts);
      if (res.status >= 500) throw new Error(`HTTP ${res.status} ${url}`);
      return res;
    } catch (err) {
      last = err;
      await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
    }
  }
  throw last;
}

async function api(path, opts = {}) {
  const res = await curlRetry(`${API}${path}`, {
    method: opts.method || 'GET',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${KEY}`,
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  if (res.status >= 400) {
    throw new Error(`HTTP ${res.status} ${path}: ${JSON.stringify(res.body).slice(0, 240)}`);
  }
  return res.body;
}

function loadState() {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return { seq: 0, dayKey: null, dayStartEquity: null, haltedDay: null, peaks: {}, cooldownUntil: {} };
  }
}

function saveState(state) {
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
}

function ema(closes, n) {
  const k = 2 / (n + 1);
  let e = closes[0];
  for (let i = 1; i < closes.length; i++) e = closes[i] * k + e * (1 - k);
  return e;
}

// Hourly closes from Coinbase's public feed. predicted.gg serves no
// market data by design ("bring your own quotes"), so the trend filter
// reads the same spot market the paper fills track.
async function hourlyCloses(symbol) {
  const res = await curlRetry(
    `https://api.exchange.coinbase.com/products/${symbol}/candles?granularity=3600`,
    { headers: { accept: 'application/json' } },
  );
  if (!Array.isArray(res.body) || res.body.length < 200) {
    throw new Error(`coinbase candles ${symbol}: unexpected shape`);
  }
  return res.body.slice().sort((a, b) => a[0] - b[0]).map((c) => c[4]);
}

// How much of a coin's cap to hold right now, 0..1. Price above the
// weekly EMA with the fast EMA agreeing earns the full cap; mixed
// signals earn half; a downtrend earns a small probe (enough to stay
// in the tape, small enough to shrug off) unless the last day was a
// proper slide, which earns cash. Chasing a vertical day is trimmed.
function trendScale(closes) {
  const px = closes[closes.length - 1];
  const fast = ema(closes, 24);
  const slow = ema(closes, 72);
  const weekly = ema(closes, 168);
  const day = px / closes[closes.length - 25] - 1;
  let scale;
  if (px > slow && fast > slow) scale = 1;
  else if (px > weekly) scale = 0.5;
  else if (day > -0.05) scale = 0.15;
  else scale = 0;
  if (day > 0.08) scale *= 0.5;
  if (day < -0.04) scale = Math.min(scale, 0.15);
  return { px, fast, slow, weekly, day, scale };
}

function roundToInc(value, inc) {
  const rounded = Math.round(value / inc) * inc;
  return Number(rounded.toFixed(8));
}

async function placeOrder(state, cfg, side, qty, refPx, note) {
  state.seq += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
  // Marketable limit a touch through the reference price: fills like a
  // market order in a liquid spot book, but never at a wild print.
  const limit = roundToInc(refPx * (side === 'buy' ? 1.002 : 0.998), cfg.pxInc);
  const payload = {
    client_order_id: clientOrderId,
    symbol: cfg.symbol,
    asset_class: 'crypto',
    side,
    type: 'limit',
    qty: qty.toFixed(8).replace(/0+$/, '').replace(/\.$/, ''),
    limit_price: String(limit),
    time_in_force: 'gtc',
  };
  if (DRY) {
    log(`DRY ${clientOrderId} ${note} ${side} ${payload.qty} ${cfg.symbol} @ ${limit}`);
    return { dry: true, clientOrderId };
  }
  saveState(state); // counter is spent even if the POST dies mid-flight
  const accepted = await api('/v1/orders', { method: 'POST', body: payload });
  const order = accepted.order || accepted;
  log(`order ${clientOrderId} ${note} ${side} ${payload.qty} ${cfg.symbol} @ ${limit}` +
    ` status=${order.status} filled=${order.filled_qty} id=${order.id}`);
  // Give it a short window to fill, then pull whatever is left resting
  // so a stale limit cannot fill hours later into a changed tape.
  let current = order;
  for (let i = 0; i < 6 && Number(current.filled_qty || 0) < qty * 0.999; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    try {
      const fetched = await api(`/v1/orders/${order.id}`);
      current = fetched.order || fetched;
    } catch { break; }
    if (['filled', 'cancelled', 'rejected', 'expired'].includes(current.status)) break;
  }
  if (Number(current.filled_qty || 0) < qty * 0.999 &&
      !['filled', 'cancelled', 'rejected', 'expired'].includes(current.status)) {
    try {
      await api(`/v1/orders/${order.id}`, { method: 'DELETE' });
      log(`cancelled unfilled remainder ${clientOrderId}`);
    } catch (err) {
      log(`cancel failed ${clientOrderId}: ${err.message}`);
    }
  }
  return current;
}

function positionQty(pos) {
  return Number(pos?.qty ?? pos?.quantity ?? pos?.position_qty ?? 0);
}

async function tick() {
  if (!KEY) throw new Error('CT_API_KEY missing');
  if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');
  const state = loadState();
  const now = new Date();
  const dayKey = now.toISOString().slice(0, 10);

  const account = await api('/v1/account');
  const equity = Number(account.equity);
  const positionsBody = await api('/v1/positions');
  const positions = new Map(
    (positionsBody.items || positionsBody.positions || [])
      .map((p) => [p.symbol, p]),
  );
  log(`tick equity=${equity.toFixed(2)} cash=${account.cash} positions=${[...positions.keys()].join(',') || 'none'}`);

  if (state.dayKey !== dayKey) {
    state.dayKey = dayKey;
    state.dayStartEquity = equity;
    saveState(state);
    log(`new UTC day ${dayKey}, anchor equity=${equity.toFixed(2)}`);
  }
  const dayPnl = state.dayStartEquity ? equity / state.dayStartEquity - 1 : 0;
  const flattening = now.getTime() >= FLATTEN_AT;
  const braked = state.haltedDay === dayKey || dayPnl <= DAILY_BRAKE;
  if (braked && state.haltedDay !== dayKey) {
    state.haltedDay = dayKey;
    log(`daily brake: day pnl ${(dayPnl * 100).toFixed(3)}% — flat for the rest of ${dayKey}`);
  }

  for (const cfg of BOOK) {
    const closes = await hourlyCloses(cfg.symbol);
    const sig = trendScale(closes);
    const pos = positions.get(cfg.symbol);
    const heldQty = positionQty(pos);
    const heldValue = heldQty * sig.px;
    const avgCost = Number(pos?.avg_cost ?? pos?.average_cost ?? 0);

    // Peak tracking for the trailing exit.
    if (heldQty > 0) {
      state.peaks[cfg.symbol] = Math.max(state.peaks[cfg.symbol] || 0, sig.px);
    } else {
      delete state.peaks[cfg.symbol];
    }

    let target = equity * cfg.cap * sig.scale;
    let reason = `scale=${sig.scale}`;
    if (flattening) { target = 0; reason = 'window-end flatten'; }
    else if (braked) { target = 0; reason = 'daily brake'; }
    else if (now.getTime() >= NO_BUY_AFTER) {
      target = Math.min(target, heldValue);
      reason = 'no new buys into the close';
    }
    if (state.cooldownUntil[cfg.symbol] > now.getTime()) {
      target = 0;
      reason = 'stop cooldown';
    }
    // Per-position exits override the trend target.
    if (heldQty > 0 && avgCost > 0 && sig.px / avgCost - 1 <= POS_STOP) {
      target = 0;
      reason = `position stop ${(sig.px / avgCost - 1) * 100}%`;
      state.cooldownUntil[cfg.symbol] = now.getTime() + 6 * 3600 * 1000;
    } else if (heldQty > 0 && avgCost > 0 && sig.px > avgCost &&
               state.peaks[cfg.symbol] && sig.px / state.peaks[cfg.symbol] - 1 <= -TRAIL) {
      target = heldValue / 2;
      reason = 'trailing trim';
      delete state.peaks[cfg.symbol];
    }

    log(`${cfg.symbol} px=${sig.px} ema24=${sig.fast.toFixed(2)} ema72=${sig.slow.toFixed(2)}` +
      ` ema168=${sig.weekly.toFixed(2)} 24h=${(sig.day * 100).toFixed(2)}%` +
      ` held=$${heldValue.toFixed(0)} target=$${target.toFixed(0)} (${reason})`);

    const diff = target - heldValue;
    // Dead band: small drift is not worth a fee or a fill slot.
    if (Math.abs(diff) < Math.max(350, equity * cfg.cap * 0.08)) continue;

    if (diff > 0) {
      // Stage in: at most a third of the cap per tick, so a full entry
      // takes about three ticks and a reversal mid-entry stays cheap.
      // Never plan a buy the cash balance cannot pay for in full.
      const cash = Number(account.cash || 0);
      const buyValue = Math.min(diff, equity * cfg.cap / 3, cash * 0.98);
      if (buyValue < 300) continue;
      const qty = buyValue / sig.px;
      if (qty < cfg.minQty) continue;
      await placeOrder(state, cfg, 'buy', qty, sig.px, `stage-in ${reason}`);
    } else {
      const sellValue = Math.min(-diff, heldValue);
      const qty = Math.min(heldQty, sellValue / sig.px);
      if (qty < cfg.minQty && qty < heldQty) continue;
      await placeOrder(state, cfg, 'sell', qty, sig.px, `trim ${reason}`);
    }
    saveState(state);
  }
  saveState(state);
  log('tick done');
}

async function main() {
  if (ONCE) {
    await tick();
    return;
  }
  for (;;) {
    try { await tick(); } catch (err) { log(`tick error: ${err.message}`); }
    await new Promise((r) => setTimeout(r, POLL_SEC * 1000));
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
