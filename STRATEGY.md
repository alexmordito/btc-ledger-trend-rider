# Strategy: Dip Rider + Trend Rider (v2)

A causal swing bot for the BTC Ledger: it trades ETH, SOL and RAY against
BTC on 15-minute candles, sized by percent of total holdings, built to
maximise `score = F * (1 - D)` — final BTC times one minus the worst
drawdown. It never looks ahead: every decision uses only candles already
received.

## Why v1 was not enough

v1 ("Trend Rider", score 1.0299) was a slow EMA(12/48) trend-follower. It
stayed mostly in BTC through chop and rode the rally late, but the EMA lag
meant it entered the rally after much of the move and only ever bought 20%
at a time. On the practice window it finished #2374 of 3853. The board's
top entries sit at 1.4295 — but that number is not a strategy to copy: an
offline beam-search optimizer over the practice window finds a ceiling near
1.424 with 85 perfectly timed round trips (mostly RAY, ~+1.9% gross per
trip). That schedule buys local minima and sells local maxima it cannot
know in advance. It is foresight, and on the final window — new candles
recorded after entries close — a schedule fitted to the practice window
replays blind. v2 therefore distills what the optimum *does* into causal
rules instead of copying its trades.

## Rules

Two modes, chosen per asset per line from its own 32-close (8h) return:

**Chop mode (ladder).** 15-minute returns have negative lag-1
autocorrelation (ETH -0.13, SOL -0.16): after a down candle the next one
tends to bounce. The bot scales into dips in 20% tranches — first tranche
1.5% below the 32-close high, further tranches every 0.5% below the
average entry (up to 5 tranches) — and scales out 20% at a time, each
tranche 1% above the average entry. Scaling in/out removes the need to
time the exact bottom. The average entry is the quantity-weighted mean of
fill opens (fills happen at the next candle's open, 0.3% fee).

**Trend mode.** When an asset's 32-close return is above +3% it is in a
real uptrend (the practice window's last 18 hours rallied +9-12%). The bot
goes all-in on a small pullback (0.5% below the 32-close high) and rides
it with a 3% trailing stop instead of scaling out early, so it keeps the
rally instead of selling the first 1% bounce.

**Bookkeeping.** BTC balance, positions and pending fills are tracked
exactly like the ledger (fills at the next candle's open, 0.3% fee). A buy
is only issued when the ledger would actually let it fill (spend within
the BTC balance less pending buys) — an order the engine would reject is
never sent, so the books can never record a fill that did not happen.
Orders on the last step are never sent (they cannot fill).

## Backtest (kit practice window 2026-12-01..04, exact kit ledger engine)

| bot | score | final BTC | worst drawdown | trades |
| --- | --- | --- | --- | --- |
| v2 Dip Rider + Trend Rider | **1.0762** | 1.0901 | 1.28% | 26 |
| v1 Trend Rider | 1.0299 | 1.0462 | 1.57% | 8 |
| hold | 1.0000 | 1.0000 | 0.00% | 0 |
| house momentum baseline | 0.6209 | 0.7880 | 21.20% | 440 |
| offline beam-search optimum (foresight, not a bot) | ~1.424 | 1.4305 | 0.44% | 85 |

Split-half check (each half re-run from 1 BTC): first half 1.0086, second
half 1.0447 — positive in both regimes. L1 regrade reproduced byte for
byte (deterministic, 0 of 864 decisions rejected).

## What was tested and rejected during design

- Slow EMA trend-following (v1): 1.0299 — enters rallies late, sizes small.
- Dip-buying with a single all-in entry: ~1.06 at best, and only ~6-14
  trades — it needs the exact bottom, which a causal bot cannot know.
- Fast momentum (buy on a 1-4 candle rise, trailing stop): ~1.065.
- Always-in rotation into the weakest/strongest asset: below 1.0 — fee
  churn and catching falling knives.
- Range-position and time-of-day signals: no reliable edge (range
  position predicts the next candle only weakly, -0.17; no hour pattern).
- Hard-coding the practice window's optimal trade list: it would top the
  *dev* board (1.4295) but replays blind on the final window, and its
  action log would collide with the entries that already did it ("same
  trades as an earlier entry" takes no reward). Deliberately not done.

## Risks

- One 3-day window was the only out-of-sample data available; the final
  window (2026-12-11..14) is a different draw. The design is deliberately
  un-fitted: thresholds are round numbers, the rule is positive on both
  halves of the practice window, and nothing keys on a date, a price
  level, or a specific trade.
- If the final window trends down the whole time, the bot trades the
  ladder in chop and scores near 1.0 — it cannot profit from a downtrend
  by design (no shorting exists in this competition).
- The 1.4295 top of the dev board is a foresight artefact of the practice
  window, not a reachable target for a causal bot. v2's honest target is
  to beat v1 by a clear margin on any window, which it does (+0.046 BTC
  on practice).
