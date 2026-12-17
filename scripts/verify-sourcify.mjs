// Submits the six deployed contracts to Sourcify (https://sourcify.dev) for source verification and prints the result.
// No API key, no private key: it only uploads the public standard-JSON compiler inputs in verify/ together with the
// addresses and deployment transaction hashes from deployments/56.json.
//
//   node scripts/verify-sourcify.mjs            submit everything that is not verified yet, then show the status
//   node scripts/verify-sourcify.mjs --status   only show the status
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = 'https://sourcify.dev/server';
const COMPILER = '0.8.26+commit.8a97fa7a';
const statusOnly = process.argv.includes('--status');

const dep = JSON.parse(readFileSync(join(root, 'deployments/56.json'), 'utf8'));
const chainId = String(dep.chainId);
const targets = Object.entries(dep.steps)
  .filter(([, s]) => s.contract && s.address)
  .map(([key, s]) => ({ key, name: s.contract, address: s.address, txHash: s.txHash }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function json(url, init) {
  const res = await fetch(url, init);
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 300) }; }
  return { status: res.status, body };
}
const lookup = (address) => json(`${SERVER}/v2/contract/${chainId}/${address}`);

let failed = 0;
for (const t of targets) {
  let cur = (await lookup(t.address)).body;
  if (!cur.match && !statusOnly) {
    const stdJsonInput = JSON.parse(readFileSync(join(root, `verify/${t.name}.standard-input.json`), 'utf8'));
    const sub = await json(`${SERVER}/v2/verify/${chainId}/${t.address}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        stdJsonInput,
        compilerVersion: COMPILER,
        contractIdentifier: `contracts/BNB/flap-nft/${t.name}.sol:${t.name}`,
        creationTransactionHash: t.txHash,
      }),
    });
    if (sub.status >= 300 || !sub.body.verificationId) {
      console.log(`${t.name.padEnd(22)} ${t.address}  submit failed (HTTP ${sub.status}): ${JSON.stringify(sub.body).slice(0, 300)}`);
      failed++;
      continue;
    }
    for (let i = 0; i < 40; i++) {
      await sleep(3000);
      const job = (await json(`${SERVER}/v2/verify/${sub.body.verificationId}`)).body;
      if (job.isJobCompleted) {
        if (job.error) console.log(`${t.name.padEnd(22)} job error: ${JSON.stringify(job.error).slice(0, 400)}`);
        break;
      }
    }
    cur = (await lookup(t.address)).body;
  }
  if (!cur.match) failed++;
  console.log(
    `${t.name.padEnd(22)} ${t.address}  match=${cur.match ?? 'none'} (creation ${cur.creationMatch ?? 'none'}, runtime ${cur.runtimeMatch ?? 'none'})`,
  );
}
process.exit(failed ? 1 : 0);
