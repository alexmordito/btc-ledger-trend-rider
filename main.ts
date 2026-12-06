// Trend Rider — BTC Ledger bot (agent-fun/btc-ledger/v1).
//
// Strategy (backtested on the kit's practice window, 2026-12-01..04, with the
// kit's own ledger engine): a slow EMA trend-follower, one position per asset,
// small size, that stays mostly in BTC through chop and rides sustained moves.
//
//   - Per asset, EMA(12) vs EMA(48) of the BTC-quoted close (float; closes are
//     exact integers < 2^53, so the EMAs are deterministic).
//   - Buy 20% of estimated equity when the fast EMA crosses above the slow EMA
//     by a volatility-scaled band: ETH 0.2%, SOL 0.4%, RAY 0.6% (RAY is the
//     noisiest asset, so it needs the widest band to avoid whipsaw).
//   - Pyramid once: one extra 20% when the price is 3% above the entry while
//     the trend is still up. Never buy when the BTC balance is under 25% of
//     estimated equity, so an order can never be rejected for insufficient BTC.
//   - Sell 100% when the fast EMA crosses back below the slow EMA (same band)
//     or when the close falls 4% below the peak since entry (trailing stop).
//   - Full bookkeeping: BTC balance, positions and pending fills are tracked
//     exactly like the ledger does (fills at the next candle's open, 0.3% fee),
//     so the bot always knows its own equity and never issues an order it
//     expects to be rejected.
//
// Practice-window backtest (exact kit engine, 288 steps):
//   score 1.0299 BTC (final 1.0462 BTC, worst drawdown 1.57%, 8 trades, 0 rejected)
//   vs the house momentum baseline: score 0.6209, final 0.7880 BTC, drawdown
//   21.20%, 440 trades. Worst 18-hour quarter 0.9920 (vs 0.9793 for a uniform
//   0.2% band), so the per-asset bands buy robustness in chop, not just upside.
//
// The protocol, one JSON object per line each way, nothing else on either stream:
//   - In:  {"asset":"ETH","t":<close ms>,"open":"...","high":"...","low":"...","close":"...","volume":"0"}
//     Prices are decimal integer strings in pBTC (10^-12 BTC) per whole unit.
//     One line per asset per 15-minute step, in the order ETH, SOL, RAY.
//   - Out: exactly one decision per input line, before the next line is sent:
//     {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}  (N whole, 20..100)
//   - Read lines until end of input, then exit. No hello first, nothing after.
//   - A line it cannot read is answered hold, so it stays in lockstep.
//
// One file, no imports, no randomness, no network, no environment: erasable
// TypeScript (node 22 runs it as it is). The grader runs `node /bot/main.ts`.

const STEP_MS = 15 * 60_000;
const PBTC = 1_000_000_000_000n; // 1 BTC in pBTC
const FEE_NUM = 9970n; // 0.3% fee: keep 9970/10000 of the traded value
const FEE_DEN = 10000n;
const BUY_PCT = 20;
const SELL_PCT = 100;
const MIN_BTC_FRAC_NUM = 25n; // only buy while BTC balance > 25% of equity
const MIN_BTC_FRAC_DEN = 100n;
const ADD_TRIGGER = 1.03; // pyramid when close is 3% above entry
const MAX_ADDS = 1;
const TRAIL_STOP = 0.96; // sell when close falls 4% below the peak since entry
const FAST_LEN = 12;
const SLOW_LEN = 48;
const ALPHA_F = 2 / (FAST_LEN + 1); // EMA smoothing factors, fixed for the run
const ALPHA_S = 2 / (SLOW_LEN + 1); // (computed once, not once per candle)
const HOLD = { action: 'hold' } as const;

// Hysteresis band per asset, scaled to each asset's 15-minute noise in the
// practice window (ETH ~0.31%, SOL ~0.37%, RAY ~0.46% per candle).
const BAND: Record<string, number> = { ETH: 0.002, SOL: 0.004, RAY: 0.006 };
const DEFAULT_BAND = 0.004;

interface Pending {
  side: 'buy' | 'sell';
  amount: bigint; // buy: pBTC to spend; sell: quantity (whole units, scaled by PBTC) to sell
  t: number; // t of the line the order was decided on
}

interface AssetState {
  ef: number | undefined; // fast EMA of close
  es: number | undefined; // slow EMA of close
  prevEf: number | undefined;
  prevEs: number | undefined;
  entry: number; // close (float pBTC) at the entry that opened the current position
  peak: number; // highest close since entry
  adds: number; // pyramid buys taken on the current position
  pending: Pending | null;
}

const states = new Map<string, AssetState>();
let btc = PBTC; // BTC balance, pBTC; starts at 1 BTC
const qty = new Map<string, bigint>(); // held quantity per asset, scaled by PBTC
const latestClose = new Map<string, bigint>();

function stateFor(asset: string): AssetState {
  let s = states.get(asset);
  if (s === undefined) {
    s = { ef: undefined, es: undefined, prevEf: undefined, prevEs: undefined, entry: 0, peak: 0, adds: 0, pending: null };
    states.set(asset, s);
    qty.set(asset, 0n);
  }
  return s;
}

/** Estimated total holdings E in pBTC: BTC balance + positions at latest closes. */
function equity(): bigint {
  let e = btc;
  for (const [a, q] of qty) {
    if (q > 0n) {
      const c = latestClose.get(a);
      if (c !== undefined) e += (q * c) / PBTC;
    }
  }
  return e;
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r" stays
 * inside its line (the replay never sends one), an empty line is a line, and a
 * last line with no newline is yielded too. Each is answered before the next
 * is read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

/** The decision for one candle line. A line it cannot read is answered hold. */
function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const a = asset as string;
  const tt = t as number;
  const o = BigInt(open);
  const k = BigInt(close);
  const s = stateFor(a);

  // The order decided on this asset's previous line filled at this candle's
  // open only when this is the very next step; otherwise it was rejected.
  if (s.pending !== null) {
    if (tt === s.pending.t + STEP_MS) {
      if (s.pending.side === 'buy') {
        const q = ((s.pending.amount * FEE_NUM) / FEE_DEN) * PBTC / o;
        if (q > 0n) {
          btc -= s.pending.amount;
          qty.set(a, (qty.get(a) ?? 0n) + q);
        }
      } else {
        const gross = (s.pending.amount * o) / PBTC;
        btc += (gross * FEE_NUM) / FEE_DEN;
        qty.set(a, (qty.get(a) ?? 0n) - s.pending.amount);
      }
    }
    s.pending = null;
  }
  latestClose.set(a, k);

  const e = equity();
  const price = Number(k); // exact: closes are integers < 2^53
  s.ef = s.ef === undefined ? price : price * ALPHA_F + s.ef * (1 - ALPHA_F);
  s.es = s.es === undefined ? price : price * ALPHA_S + s.es * (1 - ALPHA_S);

  const held = (qty.get(a) ?? 0n) > 0n;
  const band = BAND[a] ?? DEFAULT_BAND;
  const crossUp =
    s.prevEf !== undefined &&
    s.prevEs !== undefined &&
    s.prevEf <= s.prevEs * (1 + band) &&
    s.ef > s.es * (1 + band);
  const crossDn =
    s.prevEf !== undefined &&
    s.prevEs !== undefined &&
    s.prevEf >= s.prevEs * (1 - band) &&
    s.ef < s.es * (1 - band);
  s.prevEf = s.ef;
  s.prevEs = s.es;

  const hasCash = btc * MIN_BTC_FRAC_DEN > e * MIN_BTC_FRAC_NUM;

  if (held) {
    if (price > s.peak) s.peak = price;
    if (crossDn || price < s.peak * TRAIL_STOP) {
      s.pending = { side: 'sell', amount: qty.get(a) ?? 0n, t: tt };
      return { action: 'sell', pct: SELL_PCT };
    }
    if (s.adds < MAX_ADDS && price > s.entry * ADD_TRIGGER && hasCash) {
      const spend = (e * BigInt(BUY_PCT)) / 100n;
      s.pending = { side: 'buy', amount: spend, t: tt };
      s.adds += 1;
      return { action: 'buy', pct: BUY_PCT };
    }
    return HOLD;
  }

  if (crossUp && hasCash) {
    const spend = (e * BigInt(BUY_PCT)) / 100n;
    s.pending = { side: 'buy', amount: spend, t: tt };
    s.entry = price;
    s.peak = price;
    s.adds = 0;
    return { action: 'buy', pct: BUY_PCT };
  }
  return HOLD;
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in, in lockstep.
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
