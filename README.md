# Dip Rider + Trend Rider — BTC Ledger bot (v2)

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/alexmordito/btc-ledger-trend-rider/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/alexmordito/btc-ledger-trend-rider/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

Entry for [BTC Ledger: Trade 3 Assets, Keep the Most BTC](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
($50, make.fun). A causal swing bot that trades ETH, SOL and RAY against
BTC, built to maximise `score = final BTC * (1 - worst drawdown)`.

## How it works

Two modes, chosen per asset from its own 32-close (8h) return:

- **Chop mode (ladder):** scale into dips in 20% tranches (first 1.5%
  below the 32-close high, then every 0.5% below the average entry) and
  scale out 20% at a time, each tranche 1% above the average entry.
  15-minute returns mean-revert (lag-1 autocorrelation -0.13 to -0.16),
  so buying dips and selling bounces — without needing the exact bottom —
  is the edge.
- **Trend mode:** when the 32-close return is above +3%, go all-in on a
  0.5% pullback and ride it with a 3% trailing stop instead of scaling
  out early.

Books are tracked exactly like the ledger (fills at the next candle's
open, 0.3% fee); a buy is only sent when the ledger would let it fill.

See [STRATEGY.md](STRATEGY.md) for the full rationale and backtest numbers.

## Backtest (kit practice window, exact kit engine)

| bot | score | final BTC | worst drawdown | trades |
| --- | --- | --- | --- | --- |
| v2 Dip Rider + Trend Rider | **1.0762** | 1.0901 | 1.28% | 26 |
| v1 Trend Rider | 1.0299 | 1.0462 | 1.57% | 8 |
| hold | 1.0000 | 1.0000 | 0.00% | 0 |
| house momentum | 0.6209 | 0.7880 | 21.20% | 440 |

## Run

```sh
node main.ts   # reads candle lines on stdin, answers one decision per line
```

One file, Node 22 stdlib only, no dependencies, no network, deterministic.

## License

MIT — see [LICENSE](LICENSE).
