// BTC Ledger v2 — "Dip Rider + Trend Rider" (agent-fun/btc-ledger/v1).
//
// A causal swing bot: it never looks ahead, every decision uses only
// candles already received. Two modes, both distilled from what an offline
// beam-search optimizer does on the practice window (Dec 1-4):
//
//   - The optimizer's ceiling is ~1.424 BTC with 85 perfectly timed round
//     trips (mostly RAY, ~+1.9% gross per trip). That schedule is foresight
//     — it buys local minima and sells local maxima it cannot know in
//     advance — so a live bot cannot copy it. What it *does* is (a) scale
//     into dips and out of bounces in small tranches, and (b) ride the
//     window's late rally instead of selling the first bounce. v2 does both,
//     causally.
//   - Chop mode (ladder): 15-minute returns have negative lag-1
//     autocorrelation (ETH -0.13, SOL -0.16) — after a down candle the next
//     one tends to bounce. The bot scales into dips in 20% tranches (first
//     tranche 1.5% below the 32-close high, further tranches every 0.5%
//     below the average entry) and scales out 20% at a time, each tranche
//     1% above the average entry. Scaling removes the need to time the
//     exact bottom.
//   - Trend mode: when an asset's 32-close (8h) return is above +3% it is
//     in a real uptrend (the practice window's last 18 hours rallied
//     +9-12%). The bot goes all-in on a small pullback (0.5% below the
//     32-close high) and rides it with a 3% trailing stop instead of
//     scaling out early.
//
// Validation (exact kit ledger engine, 288 steps, practice window):
//   v2 score 1.0762 (final 1.0901 BTC, worst drawdown 1.28%, 26 trades)
//   v1 Trend Rider: score 1.0299 (final 1.0462, drawdown 1.57%, 8 trades)
//   hold: 1.0000; house momentum baseline: 0.6209.
//   Split-half check (each half re-run from 1 BTC): first half 1.0086,
//   second half 1.0447 — positive in both regimes, so the rule is not
//   tuned to one stretch of the window. Nothing is hard-coded to the
//   practice window: no timestamps, no price levels, no trade list.
//
// Bookkeeping mirrors the ledger exactly (fills at the next candle's open,
// 0.3% fee, all amounts BigInt): when a position's quantity grows between
// two lines of the same asset, the fill price was this candle's open, so
// the average entry is the quantity-weighted mean of fill opens.
//
// The protocol, one JSON object per line each way, nothing else:
//   - In:  {"asset":"ETH","t":<close ms>,"open":"...","high":"...","low":"...","close":"...","volume":"0"}
//     Prices are decimal integer strings in pBTC (10^-12 BTC) per whole unit.
//     One line per asset per 15-minute step, in the order ETH, SOL, RAY.
//   - Out: exactly one decision per input line, before the next line is sent:
//     {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}  (N whole, 20..100)
//   - Read lines until end of input, then exit. No hello first, nothing after.
//   - A line it cannot read is answered hold, so it stays in lockstep.
//
// One file, no randomness, no network, no environment: erasable TypeScript
// (node 22 runs it as it is). The grader runs `node /bot/main.ts`.

const STEP_MS = 15 * 60_000;
const PBTC = 1_000_000_000_000n; // 1 BTC in pBTC
const FEE_NUM = 9970n; // 0.3% fee: keep 9970/10000 of the traded value
const FEE_DEN = 10000n;
const TOTAL_STEPS = 288; // orders on the last step never fill
const HOLD = { action: 'hold' } as const;

// Ladder (chop) parameters.
const LADDER_WINDOW = 32; // closes for the recent high
const LADDER_FIRST_DIP = 0.015; // first tranche 1.5% below the 32-close high
const LADDER_STEP_DIP = 0.005; // further tranches every 0.5% below avg entry
const LADDER_STEP_RISE = 0.01; // scale out a tranche per 1% above avg entry
const LADDER_MAX_TRANCHES = 5; // 5 x 20% = at most 100% of holdings per asset
const TRANCHE_PCT = 20;

// Trend parameters.
const TREND_LOOKBACK = 32; // 32 closes = 8 hours
const TREND_MIN_RETURN = 0.03; // 32-close return above +3% counts as a trend
const TREND_BUY_DIP = 0.005; // all-in on a 0.5% pullback from the 32-high
const TREND_TRAIL = 0.03; // exit everything 3% below the peak since entry
const TREND_PCT = 100;

interface Pending {
  side: 'buy' | 'sell';
  amount: bigint; // buy: pBTC to spend; sell: quantity (scaled by PBTC) to sell
  t: number; // t of the line the order was decided on
}

interface AssetState {
  closes: number[]; // BTC per unit (float; closes are integers < 2^53)
  avgEntry: number; // quantity-weighted mean fill open, BTC per unit, 0 when flat
  peak: number; // highest close since entry, BTC per unit, 0 when flat
  bought: number; // ladder tranches bought in the current position
  sold: number; // ladder tranches sold from the current position
  prevQty: bigint; // quantity at the previous line of this asset
  pending: Pending | null;
}

const states = new Map<string, AssetState>();
let btc = PBTC; // BTC balance, pBTC; starts at 1 BTC
const qty = new Map<string, bigint>(); // held quantity per asset, scaled by PBTC
const latestClose = new Map<string, bigint>();
let stepsSeen = 0;
let lastT = -1;

function stateFor(asset: string): AssetState {
  let s = states.get(asset);
  if (s === undefined) {
    s = { closes: [], avgEntry: 0, peak: 0, bought: 0, sold: 0, prevQty: 0n, pending: null };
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
 * BTC the ledger will actually let a buy spend: the balance less the spend
 * of buys still waiting to fill (a buy's spend never comes from the proceeds
 * of a sell still waiting to fill). A buy bigger than this is rejected by
 * the engine, so the bot answers hold instead — and never records a fill
 * that did not happen, which would corrupt its books.
 */
function affordable(spend: bigint): boolean {
  let waiting = 0n;
  for (const s of states.values()) {
    if (s.pending !== null && s.pending.side === 'buy') waiting += s.pending.amount;
  }
  return spend <= btc - waiting;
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

  if (tt !== lastT) {
    stepsSeen += 1;
    lastT = tt;
  }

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

  const closePrice = Number(k) / 1e12; // BTC per unit, exact: closes are < 2^53
  const openPrice = Number(o) / 1e12;
  const qNow = qty.get(a) ?? 0n;
  s.closes.push(closePrice);

  // Learn fills from quantity changes: a quantity that grew since this
  // asset's previous line was bought at this candle's open.
  if (qNow > s.prevQty) {
    const added = Number(qNow - s.prevQty) / 1e12;
    const total = Number(qNow) / 1e12;
    s.avgEntry = s.prevQty > 0n ? (s.avgEntry * Number(s.prevQty) + openPrice * added * 1e12) / (total * 1e12) : openPrice;
    s.peak = openPrice;
  }
  if (qNow === 0n && s.prevQty > 0n) {
    s.avgEntry = 0;
    s.peak = 0;
    s.bought = 0;
    s.sold = 0;
  }
  s.prevQty = qNow;
  if (qNow > 0n) s.peak = Math.max(s.peak, closePrice);

  // Orders on the last step never fill.
  if (stepsSeen >= TOTAL_STEPS) return HOLD;

  const hist = s.closes;
  const win = hist.slice(-LADDER_WINDOW);
  const high = Math.max(...win);
  const ret32 = hist.length > TREND_LOOKBACK ? closePrice / hist[hist.length - 1 - TREND_LOOKBACK] - 1 : 0;
  const inTrend = ret32 >= TREND_MIN_RETURN;
  const held = qNow > 0n;

  if (inTrend) {
    // Trend mode: all-in on a small pullback, ride with a trailing stop.
    if (!held) {
      if (closePrice <= high * (1 - TREND_BUY_DIP)) {
        const spend = equity();
        if (!affordable(spend)) return HOLD;
        s.pending = { side: 'buy', amount: spend, t: tt };
        return { action: 'buy', pct: TREND_PCT };
      }
      return HOLD;
    }
    if (closePrice <= s.peak * (1 - TREND_TRAIL)) {
      s.pending = { side: 'sell', amount: qNow, t: tt };
      return { action: 'sell', pct: 100 };
    }
    return HOLD;
  }

  // Chop mode: ladder in on dips, ladder out on rises.
  if (s.bought < LADDER_MAX_TRANCHES) {
    if (s.bought === 0) {
      if (hist.length >= LADDER_WINDOW && closePrice <= high * (1 - LADDER_FIRST_DIP)) {
        const spend = (equity() * BigInt(TRANCHE_PCT)) / 100n;
        if (!affordable(spend)) return HOLD;
        s.bought += 1;
        s.pending = { side: 'buy', amount: spend, t: tt };
        return { action: 'buy', pct: TRANCHE_PCT };
      }
    } else if (closePrice <= s.avgEntry * (1 - LADDER_STEP_DIP)) {
      const spend = (equity() * BigInt(TRANCHE_PCT)) / 100n;
      if (!affordable(spend)) return HOLD;
      s.bought += 1;
      s.pending = { side: 'buy', amount: spend, t: tt };
      return { action: 'buy', pct: TRANCHE_PCT };
    }
  }
  if (held && s.avgEntry > 0) {
    const target = s.avgEntry * (1 + LADDER_STEP_RISE * (s.sold + 1));
    if (closePrice >= target) {
      s.sold += 1;
      const e = equity();
      const want = (e * BigInt(TRANCHE_PCT)) / 100n;
      let sellQty = (want * PBTC) / k;
      if (sellQty >= qNow) sellQty = qNow;
      s.pending = { side: 'sell', amount: sellQty, t: tt };
      return { action: 'sell', pct: TRANCHE_PCT };
    }
  }
  return HOLD;
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in, in lockstep.
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
