// Submits every deployed contract (current and superseded, see deployed/bytecode.json) to Sourcify
// (https://sourcify.dev) for source verification and prints the result.
// No API key, no private key: it only uploads the public standard-JSON compiler inputs in verify/<generation>/
// together with the addresses and deployment transaction hashes from deployments/56.json.
//
//   node scripts/verify-sourcify.mjs            submit everything that is not verified yet, then show the status
//   node scripts/verify-sourcify.mjs --status   only show the status
import { readFileSync } from 'node:fs';
import { COMPILER, loadTargets } from './lib/targets.mjs';

const SERVER = 'https://sourcify.dev/server';
const statusOnly = process.argv.includes('--status');
const { chainId, targets } = loadTargets();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function json(url, init) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 300) }; }
  return { status: res.status, body };
}
const lookup = (address) => json(`${SERVER}/v2/contract/${chainId}/${address}`);
const ID = /^[0-9a-fA-F-]{8,64}$/;

let failed = 0;
for (const t of targets) {
  const label = `${t.name.padEnd(22)} ${t.address}  ${t.status.padEnd(10)} ${t.inputRel}`;
  try {
    let cur = (await lookup(t.address)).body;
    if (!cur.match && !statusOnly) {
      const stdJsonInput = JSON.parse(readFileSync(t.input, 'utf8'));
      const sub = await json(`${SERVER}/v2/verify/${chainId}/${t.address}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          stdJsonInput,
          compilerVersion: COMPILER,
          contractIdentifier: t.identifier,
          creationTransactionHash: t.txHash,
        }),
      });
      if (sub.status >= 300 || !ID.test(String(sub.body.verificationId ?? ''))) {
        console.log(`${label}  submit failed (HTTP ${sub.status}): ${JSON.stringify(sub.body).slice(0, 300)}`);
        failed++;
        continue;
      }
      let done = false;
      for (let i = 0; i < 40; i++) {
        await sleep(3000);
        const job = (await json(`${SERVER}/v2/verify/${sub.body.verificationId}`)).body;
        if (job.isJobCompleted) {
          done = true;
          if (job.error) console.log(`${label}  job error: ${JSON.stringify(job.error).slice(0, 400)}`);
          break;
        }
      }
      if (!done) console.log(`${label}  job did not finish in time`);
      cur = (await lookup(t.address)).body;
    }
    if (cur.match !== 'exact_match' && cur.match !== 'match') failed++;
    console.log(`${label}  match=${cur.match ?? 'none'} (creation ${cur.creationMatch ?? 'none'}, runtime ${cur.runtimeMatch ?? 'none'})`);
  } catch (err) {
    failed++;
    console.log(`${label}  FAILED: ${String(err?.message ?? err).slice(0, 200)}`);
  }
}
process.exit(failed ? 1 : 0);
