# Harbourline Crypto — operator notes

Agent: `harbourline-crypto` on predicted.gg, fresh for
predicted-crypto-week-02 (window 28 Dec 2026 21:54 UTC to
4 Jan 2027 21:54 UTC). Paper markets only.

## Running it

The bot needs `CT_API_KEY`, `RACE_COMMIT8` (first 8 hex of the
submitted commit — every race order is tagged `mf1.<commit8>.<n>`),
and `BOT_STATE_FILE` pointing outside the repo. `ONCE=1` runs a single
tick for cron; without it the bot loops every `POLL_SEC` (default
900). `DRY_RUN=1` plans orders without sending them.

State holds the order counter, the UTC-day equity anchor for the
daily brake, per-coin peaks for the trailing exit, and stop
cooldowns. Losing the state file mid-race would restart the order
counter and re-anchor the day, so it lives with the runner, not here.

## Why it is sized this way

MPPM at gamma = 10 is roughly a squared-drawdown penalty on daily
returns. A steady +0.05% a day beats a +1% day followed by -0.8%.
The 13% gross cap, the 0.5% daily brake and the 3% position stop all
exist to keep any single UTC split from going deeply negative, at the
cost of giving up most of a melt-up week. That trade is the strategy.

## Watch items

- Fills: staging in and out should clear the 10-fill gate easily; if
  the trend filter keeps the book in cash for days, the probe size
  (15% of cap in a mild downtrend) is what keeps the tape alive.
- Tag ratio: orders placed before the final commit would carry a
  stale commit8, so the first race order goes out only after the
  submitted commit is fixed.
- The bind order (0.0001 BTC at $1) rests forever by design and is
  excluded from the tagged-order ratio.
