# Strategy: Trend Rider

Slow EMA trend-following on the three BTC-quoted assets (ETH, SOL, RAY),
sized small, designed around the scoring rule `score = F * (1 - D)`: final BTC
matters exactly as much as the worst drawdown, so the bot avoids whipsaw and
keeps drawdown low instead of chasing every move.

## Rules (per asset, independent state)

- **Trend:** EMA(12) vs EMA(48) of the BTC-quoted close.
- **Entry:** buy 20% of estimated equity when the fast EMA crosses above the
  slow EMA by a volatility-scaled hysteresis band — ETH 0.2%, SOL 0.4%,
  RAY 0.6%. RAY is the noisiest asset (15-min volatility ~0.46% vs ETH
  ~0.31% in the practice window), so it needs the widest band.
- **Pyramid:** one extra 20% when the price is 3% above the entry while the
  trend is still up. Never buy when the BTC balance is under 25% of estimated
  equity, so an order can never be rejected for insufficient BTC.
- **Exit:** sell 100% when the fast EMA crosses back below the slow EMA (same
  band) or when the close falls 4% below the peak since entry (trailing stop).
- **Bookkeeping:** BTC balance, positions and pending fills are tracked exactly
  like the ledger (fills at the next candle's open, 0.3% fee), so the bot
  always knows its own equity and never issues an order it expects rejected.
- **No drawdown guard:** tested at 1.5% it hurt badly (exits during normal
  pullbacks, then a cooldown that missed the rally); at 3% it never fired.
  The trailing stop plus the cross-down exit already cap losses.

## Backtest (kit practice window 2026-12-01..04, exact kit ledger engine)

| bot | score | final BTC | worst drawdown | trades |
| --- | --- | --- | --- | --- |
| Trend Rider (this entry) | **1.0299** | 1.0462 | 1.57% | 8 |
| hold | 1.0000 | 1.0000 | 0.00% | 0 |
| house momentum baseline | 0.6209 | 0.7880 | 21.20% | 440 |

The practice window was flat for ~54 hours then rallied +9-12% (vs BTC) in the
last 18 hours. Trend Rider stayed mostly in BTC through the chop (worst
18-hour quarter 0.9920) and rode the rally. The house momentum baseline traded
440 times and was whipsawed to death by the 0.6% round-trip fee plus the
one-candle fill lag.

## What was rejected during design

- 1-candle momentum (house baseline): 0.6209 — fees + lag kill it.
- Mean reversion vs SMA: best ~1.013, fewer and weaker signals.
- Breakout with wide stop: up to 1.038 but on 3 trades only — a lottery
  ticket on one move, not a strategy.
- Uniform 0.2% band: 1.0241 but worst quarter 0.9793 — RAY whipsaw in chop.
- Confirmation delays (1-2 candles): no improvement.
- Drawdown guard at 1.5%: 0.9690 — actively harmful.
- Larger size (25%): 1.0103 — drawdown grows faster than gains.

## Risks

- One 3-day window was the only out-of-sample data available; the final window
  (2026-12-11..14) is a different draw. The design is deliberately
  conservative (small size, wide bands, few trades) so a bad regime costs
  ~1% rather than 20%.
- If the final window trends down the whole time, the bot stays mostly flat
  and scores near 1.0 — it cannot profit from a downtrend by design (no
  shorting exists in this competition).
