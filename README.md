# stocks-race-24h-bot

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/anggianugrah214-eng/stocks-race-24h-bot/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/anggianugrah214-eng/stocks-race-24h-bot/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A trading bot for make.fun's "Race a tokenized stock trading bot live for 24 hours" bounty ($100 in USDC). It trades four tokenized US stocks/ETFs (NVDAX, QQQX, SPYX, TSLAX) against USDC, minute by minute, in the bars-replay harness. Paper trading only — nothing here trades for real.

## Strategy

One-minute bars are mostly noise (up to ~9 bps of jitter per minute on NVDAX) while a full-size round trip costs roughly 42 bps in fees, slippage and price impact, so trading every wiggle is a guaranteed bleed. This bot trades rarely and only with the trend:

- **Enter once, full size** (500 USDC, the 50% max-weight cap), when a symbol's close has recovered to sit 0.20% above its 60-bar EMA.
- **Hold through the chop.** No fixed profit target: the exit is a six-rung trailing-stop ladder off the peak close (0.60% / 0.90% / 1.20% / 1.50% / 2.00% / 2.50%), each rung selling one sixth of the position still held, the last rung selling the rest. The ladder banks the top of a run in slices while letting most of the position ride a real trend — and one round trip is up to 7 filled orders, which is what clears the 20-trade guardrail.
- **Hard stop:** sell everything if the close falls 3% under the entry close.
- **Cool down 60 bars** after a full exit, and never open a new position in the last hour of the window, when no move is left to pay back the round-trip cost.

Long only, no leverage, no shorts, no clock, no randomness — the same bars always give the same orders.

## Local result (dev window)

Graded with the kit's own grader (`node cli/makefun.mjs grade-local`, `--driver process`, run twice):

- **Net PnL: +$11.43 USDC** on the 24h dev window (return +1.14%)
- Trades: 22 · Max drawdown: 1.15% · Fees: $3.40 · Net PnL at 2x fees: +$8.04
- Guardrails: compliant (22 ≥ 20 trades, drawdown 1.15% ≤ 25%)
- Per symbol: NVDAX +$11.08 (13 trades), TSLAX +$3.41 (5), QQQX −$0.45 (3), SPYX −$2.61 (1)
- Deterministic: two runs produce byte-identical action logs (`action_log_sha256: 66be425fd05df5875d7865a90a419868c6738baf1b5200b19877cc24a60dd277`)

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/bars-replay/v1 on stdin/stdout; `vendor/makefun-bars.ts` is the kit's SDK shim, copied byte-identical.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
