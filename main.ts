// stocks-race-24h bot: one 24h race over four tokenized US stocks/ETFs
// (NVDAX, QQQX, SPYX, TSLAX) against USDC, minute by minute.
//
// Strategy, tuned offline on the kit's published dev window (see README):
// a slow trend-rider with a staged exit ladder.
//
//   - Enter once, full size (500 USDC, the 50% max-weight cap), when a
//     symbol's close sits 0.20% above its 60-bar EMA — a recovery after a
//     dip, not a blind bid into chop.
//   - Hold through the chop. No fixed profit target: the exit is a
//     six-rung trailing-stop ladder off the peak close (0.60% / 0.90% /
//     1.20% / 1.50% / 2.00% / 2.50%), each rung selling one sixth of the
//     position still held, the last rung selling the rest. The ladder
//     banks the top of a run in slices while letting most of the position
//     ride a real trend, and it is also what clears the 20-trade
//     guardrail: one round trip is up to 7 filled orders.
//   - Hard stop: sell everything if the close falls 3% under the entry
//     close. Cool down 60 bars after a full exit before re-entering the
//     same symbol, and never open a new position in the last 60 bars of
//     the window, when no move is left to pay back the round-trip cost.
//
// Long only, no leverage, no shorts. Deterministic: no clock, no
// randomness, no environment reads — the same bars always give the same
// orders. All arithmetic on decisions is fixed-point where it touches the
// wire (bigint quote units); the EMA and the trigger levels are plain
// IEEE-754 doubles, identical on every run.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// --- tunables (fixed before the race; nothing here reads the clock) ---
const EMA_BARS = 60;
const ENTRY_ABOVE_EMA_BPS = 20; // enter at close >= EMA * 1.0020
const SIZE_QUOTE_UNITS = 500_000_000n; // 500 USDC, the max-weight cap
const TRAIL_BPS = [60, 90, 120, 150, 200, 250]; // ladder rungs off peak
const HARD_STOP_BPS = 300; // 3% under the entry close: sell everything
const COOLDOWN_BARS = 60; // bars to wait after a full exit
const LAST_ENTRY_SEQ = 1380; // no new entries in the last 60 bars (1440-bar window)
const MAX_SLIPPAGE_BPS = 300; // 3%: covers the largest 1-minute gap seen

interface SymState {
  ema: number; // EMA of closes, in USDC
  barsSeen: number;
  entry: number; // close at the decision bar of the entry buy, 0 when flat
  peak: number; // highest close seen while holding, 0 when flat
  rungDone: boolean[]; // one flag per ladder rung
  cooldown: number; // bars left before this symbol may be re-entered
  heldQty: bigint; // qty held, tracked locally (fills land a bar later)
  wasHeld: boolean; // true once a fill for the current entry has been seen
}

const states = new Map<string, SymState>();

function symState(symbol: string): SymState {
  let s = states.get(symbol);
  if (s === undefined) {
    s = {
      ema: 0,
      barsSeen: 0,
      entry: 0,
      peak: 0,
      rungDone: TRAIL_BPS.map(() => false),
      cooldown: 0,
      heldQty: 0n,
      wasHeld: false,
    };
    states.set(symbol, s);
  }
  return s;
}

function closeUsdc(state: BarsState, symbol: string): number | null {
  const bar = state.latest.get(symbol);
  if (bar === undefined) return null;
  const scale = state.symbols.get(symbol)?.price_scale ?? 7;
  return Number(bar.c) / 10 ** scale;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const orders: OrderInput[] = [];
    // Cash we can still spend in this reply: sells in this reply do not
    // fund buys, so track buys decided here against the reported cash.
    let cashLeft = state.cash;

    // Fold this batch's bars into each symbol's EMA and peak first.
    for (const bar of batch.bars) {
      const s = symState(bar.symbol);
      const c = closeUsdc(state, bar.symbol);
      if (c === null) continue;
      const k = 2 / (EMA_BARS + 1);
      s.ema = s.barsSeen === 0 ? c : c * k + s.ema * (1 - k);
      s.barsSeen += 1;
      // Sync held quantity from the account (fills from the previous bar).
      const pos = state.positions.get(bar.symbol);
      s.heldQty = pos === undefined ? 0n : pos.qty;
      if (s.heldQty > 0n) s.wasHeld = true;
      if (s.heldQty > 0n && s.entry > 0 && c > s.peak) s.peak = c;
      if (s.heldQty === 0n) {
        // Flat: if we held and the position is now gone, that was a real
        // exit (cool down); if we never held, the entry buy was rejected
        // or has not filled yet, so just clear it without cooling down.
        if (s.entry > 0) {
          if (s.wasHeld) s.cooldown = COOLDOWN_BARS;
          s.entry = 0;
          s.peak = 0;
          s.rungDone = TRAIL_BPS.map(() => false);
          s.wasHeld = false;
        }
      }
    }

    for (const bar of batch.bars) {
      const symbol = bar.symbol;
      const s = symState(symbol);
      const c = closeUsdc(state, symbol);
      if (c === null) continue;

      if (s.heldQty > 0n) {
        // --- holding: work the exit ladder, then the hard stop ---
        if (s.entry > 0) {
          let soldThisBar = false;
          for (let r = 0; r < TRAIL_BPS.length; r++) {
            if (s.rungDone[r]) continue;
            if (c <= s.peak * (1 - TRAIL_BPS[r] / 10_000)) {
              const last = r === TRAIL_BPS.length - 1;
              const qty = last ? s.heldQty : s.heldQty / BigInt(TRAIL_BPS.length);
              if (qty > 0n) {
                orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
                s.heldQty -= qty;
                soldThisBar = true;
              }
              s.rungDone[r] = true;
              if (s.heldQty === 0n) break;
            }
          }
          if (s.heldQty > 0n && c <= s.entry * (1 - HARD_STOP_BPS / 10_000)) {
            orders.push({ side: 'sell', symbol, qty: s.heldQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
            s.heldQty = 0n;
            soldThisBar = true;
          }
          if (soldThisBar && s.heldQty === 0n) {
            s.cooldown = COOLDOWN_BARS;
            s.entry = 0;
            s.peak = 0;
            s.rungDone = TRAIL_BPS.map(() => false);
          }
        }
        continue;
      }

      // --- flat: maybe enter ---
      if (s.cooldown > 0) {
        s.cooldown -= 1;
        continue;
      }
      if (s.barsSeen < EMA_BARS) continue;
      if (state.warmingUp) continue;
      if (batch.seq >= LAST_ENTRY_SEQ) continue;
      if (c < s.ema * (1 + ENTRY_ABOVE_EMA_BPS / 10_000)) continue;

      const room = state.weightRoom(symbol);
      let notional = SIZE_QUOTE_UNITS;
      if (notional > cashLeft) notional = cashLeft;
      if (notional > room) notional = room;
      if (notional < 1_000_000n) continue; // under the 1 USDC min notional
      orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cashLeft -= notional;
      s.entry = c;
      s.peak = c;
      s.rungDone = TRAIL_BPS.map(() => false);
      // heldQty stays 0 until the fill lands in the next batch's account;
      // the entry/peak above keep the exit logic armed meanwhile.
    }

    return orders;
  },
});
