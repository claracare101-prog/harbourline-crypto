// Harbourline Crypto — sandbox entrypoint (Node 22, program/v1).
// The race is scored from the signed predicted.gg window snapshot; this
// program only has to hand over PREDICTED.json, the bind-by-receipt file
// at the repo root, byte for byte. The trading bot itself runs on our own
// infrastructure (node/bot.mjs) — the grader sandbox has no network and
// no keys, and nothing else written here is scored.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
mkdirSync(outDir, { recursive: true });
copyFileSync(join(here, 'PREDICTED.json'), join(outDir, 'PREDICTED.json'));
console.log('PREDICTED.json copied to output');
