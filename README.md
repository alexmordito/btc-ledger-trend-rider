# Trend Rider — BTC Ledger bot

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/alexmordito/btc-ledger-trend-rider/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/alexmordito/btc-ledger-trend-rider/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

Entry for [BTC Ledger: Trade 3 Assets, Keep the Most BTC](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
($50, make.fun). A slow EMA trend-follower that trades ETH, SOL and RAY
against BTC, sized small, built to maximise `score = final BTC * (1 - worst
drawdown)`.

## How it works

- **Entry:** EMA(12) crosses above EMA(48) by a volatility-scaled band
  (ETH 0.2%, SOL 0.4%, RAY 0.6%) → buy 20% of equity. One pyramid add of
  20% at +3% above entry.
- **Exit:** EMA crosses back down, or a 4% trailing stop from the peak since
  entry → sell 100%.
- **Books:** tracks its own BTC balance, positions and pending fills exactly
  like the ledger (next-candle open, 0.3% fee), so it never issues an order
  it expects to be rejected.

See [STRATEGY.md](STRATEGY.md) for the full rationale and backtest numbers.

## Backtest (kit practice window, exact kit engine)

| bot | score | final BTC | worst drawdown | trades |
| --- | --- | --- | --- | --- |
| Trend Rider | **1.0299** | 1.0462 | 1.57% | 8 |
| hold | 1.0000 | 1.0000 | 0.00% | 0 |
| house momentum | 0.6209 | 0.7880 | 21.20% | 440 |

## Run

```sh
node main.ts   # reads candle lines on stdin, answers one decision per line
```

One file, Node 22 stdlib only, no dependencies, no network, deterministic.

## License

MIT — see [LICENSE](LICENSE).
