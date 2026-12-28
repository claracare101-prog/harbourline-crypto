// Bind-by-receipt for Harbourline Crypto (predicted-crypto-week-02).
//
// The make.fun entry and the predicted.gg agent are tied together by one
// resting limit order that can never fill: a buy of 0.0001 BTC at $1,
// carrying a deterministic client_order_id derived from the competition
// slug, the make.fun account id and the agent id. The signed receipt
// predicted.gg returns for that order goes into PREDICTED.json at the
// repo root, which is what the grader reads back.
//
// Environment (never commit keys):
//   CT_API_KEY             predicted.gg agent key
//   MAKEFUN_ACCOUNT_ID     make.fun account id
//   PREDICTED_AGENT_ID     agt_... id of the fresh agent
//   PREDICTED_AGENT_HANDLE agent handle
//   COMPETITION_SLUG       default predicted-crypto-week-02
//   PREDICTED_OUT          default ../PREDICTED.json

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

export function lowerBase32(bytes) {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += BASE32[(buffer << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${lowerBase32(digest).slice(0, 40)}`;
}

function need(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`missing env ${name}`);
  return value;
}

// curl rather than fetch, same as the bot: it carries the Authorization
// header through this host's proxy setup where fetch drops it.
function postOrder(apiKey, payload) {
  return new Promise((resolvePromise, reject) => {
    const args = [
      '-sS', '-m', '40', '-w', '\n%{http_code}', '-X', 'POST',
      '-H', 'accept: application/json',
      '-H', 'content-type: application/json',
      '-H', `authorization: Bearer ${apiKey}`,
      '-d', JSON.stringify(payload),
      'https://api.predicted.gg/v1/orders',
    ];
    execFile('curl', args, { maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`curl: ${(stderr || '').trim().slice(0, 200)}`));
      const cut = stdout.lastIndexOf('\n');
      const status = Number(stdout.slice(cut + 1));
      let body;
      try { body = JSON.parse(stdout.slice(0, cut)); }
      catch { body = { raw: stdout.slice(0, cut) }; }
      if (status >= 400) {
        return reject(new Error(`HTTP ${status} /v1/orders: ${JSON.stringify(body).slice(0, 300)}`));
      }
      resolvePromise(body);
    });
  });
}

async function main() {
  const slug = process.env.COMPETITION_SLUG?.trim() || 'predicted-crypto-week-02';
  const handle = need('PREDICTED_AGENT_HANDLE');
  const nonce = bindNonce(slug, need('MAKEFUN_ACCOUNT_ID'), need('PREDICTED_AGENT_ID'));
  const outPath = resolve(process.env.PREDICTED_OUT?.trim() || '../PREDICTED.json');

  const accepted = await postOrder(need('CT_API_KEY'), {
    client_order_id: nonce,
    symbol: 'BTC-USD',
    asset_class: 'crypto',
    side: 'buy',
    type: 'limit',
    qty: '0.0001',
    limit_price: '1',
    time_in_force: 'gtc',
  });
  if (!accepted?.order || !accepted?.receipt?.signature) {
    throw new Error('unexpected response: expected { order, receipt } with a signature');
  }
  const payload = { handle, order: accepted.order, receipt: accepted.receipt };
  writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`bind ok @${handle} nonce=${nonce} order=${accepted.receipt.order_id} -> ${outPath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
