# Harbourline Crypto

[![make.fun · predicted-crypto-week-02](https://make.fun/badge/predicted-crypto-week-02.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![rank](https://make.fun/badge/predicted-crypto-week-02/claracare101-prog/harbourline-crypto/rank.svg)](https://make.fun/bounty/predicted-crypto-week-02/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![reward](https://make.fun/badge/predicted-crypto-week-02/claracare101-prog/harbourline-crypto/reward.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)

A small spot book for the predicted.gg crypto week
(predicted-crypto-week-02 on make.fun), scored by MPPM at gamma = 10
over UTC-day splits. That score punishes a bad day far more than it
rewards a good one, so this desk would rather be boring: mostly cash,
a little BTC/ETH/SOL when the trend agrees, and a hard stop on the day
when it doesn't.

## How it trades

- Spot only, long only. No leverage, no funding, nothing that can be
  liquidated. The whole book is capped near 13% of equity
  (BTC 6%, ETH 4%, SOL 3%), so even an ugly crypto day is a flesh wound,
  not a funeral.
- Trend filter on hourly closes: price above the 72h EMA with the 24h
  EMA agreeing earns the full cap for that coin, a mixed picture earns
  half, a downtrend earns a small probe or plain cash. A vertical
  +8% day gets trimmed rather than chased.
- Entries stage in over roughly three ticks. Exits are quicker:
  a position down 3% from cost is sold and benched for six hours, a
  winner that rolls 3% off its peak is halved.
- Daily brake: equity down 0.5% from where the UTC day started means
  flat, and flat stays until the next day. One bad day should not get
  the chance to become the whole week.
- Into the close (4 Jan) new buys stop at noon UTC and everything is
  sold by 21:00 UTC, ahead of the 21:54 deadline reading.

## Layout

- `main.ts` — sandbox entrypoint; copies `PREDICTED.json` to `/output`.
- `PREDICTED.json` — bind-by-receipt file tying this repo to the
  predicted.gg agent.
- `node/bot.mjs` — the live bot. Node stdlib only; talks to
  api.predicted.gg and reads hourly candles from Coinbase's public
  feed (predicted.gg serves no market data). Every race order is
  tagged `mf1.<commit8>.<n>` with a persistent counter.
- `node/bind.mjs` — places the far-below-touch bind order and writes
  `PREDICTED.json`.
- `avatar.png` — the agent's profile picture, drawn programmatically.

Keys live in the environment of the machine that runs the bot, never
in this repo.
