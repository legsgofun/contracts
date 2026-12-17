// Submits every deployed contract (current and superseded, see deployed/bytecode.json) to BscScan for source
// verification through the Etherscan V2 API, using the standard-JSON inputs in verify/<generation>/.
// Needs an Etherscan API key in the process environment (ETHERSCAN_API_KEY). The key is only sent to api.etherscan.io
// and is never printed. No private key is involved.
//
//   node scripts/verify-bscscan.mjs --dry-run [--rpc <url>]   no key needed: read-only checks of every deployment tx
//   ETHERSCAN_API_KEY=... node scripts/verify-bscscan.mjs
//
// A contract counts as verified only if BscScan answers exactly "Pass - Verified", or if it is already verified
// ("Already Verified", or source already present before submitting) AND its getsourcecode record matches ours
// (compiler version, contract name, constructor arguments). Anything else, including a timeout, is a failure.
import { readFileSync } from 'node:fs';
import { JsonRpcProvider, getAddress, keccak256 } from 'ethers';
import { COMPILER, loadTargets } from './lib/targets.mjs';

const API = 'https://api.etherscan.io/v2/api';
const ES_COMPILER = `v${COMPILER}`;
const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const rpcAt = argv.indexOf('--rpc');
const RPC = rpcAt >= 0 ? argv[rpcAt + 1] : 'https://bsc-dataseed.bnbchain.org';
const KEY = process.env.ETHERSCAN_API_KEY ?? '';
if (!dryRun && !KEY) {
  console.error('ETHERSCAN_API_KEY is not set (create a free key at https://etherscan.io/apidashboard). Use --dry-run to test without one.');
  process.exit(2);
}
const { chainId, targets } = loadTargets();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(params, post) {
  const url = `${API}?${new URLSearchParams(post ? { chainid: chainId } : { chainid: chainId, ...params, apikey: KEY })}`;
  const init = post
    ? { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...params, apikey: KEY }) }
    : {};
  await sleep(450); // the free API tier allows 3 calls per second
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
  return res.json();
}

/** BscScan's getsourcecode record for the address matches what we submit */
async function sourceMatches(t) {
  const r = await api({ module: 'contract', action: 'getsourcecode', address: t.address });
  const s = Array.isArray(r.result) ? r.result[0] : undefined;
  if (r.status !== '1' || !s || !s.SourceCode) return { ok: false, why: 'no verified source on BscScan' };
  const name = String(s.ContractName);
  const problems = [];
  if (s.CompilerVersion !== ES_COMPILER) problems.push(`compiler ${s.CompilerVersion}`);
  if (name !== t.name && name !== t.identifier) problems.push(`contract name ${name}`);
  if (String(s.ConstructorArguments ?? '').toLowerCase().replace(/^0x/, '') !== t.args.toLowerCase()) problems.push('constructor arguments differ');
  return { ok: problems.length === 0, why: problems.length ? problems.join(', ') : 'source on BscScan matches' };
}

let failed = 0;
if (dryRun) {
  const provider = new JsonRpcProvider(RPC, undefined, { staticNetwork: true });
  const rpcChain = BigInt(await provider.send('eth_chainId', []));
  if (rpcChain !== BigInt(chainId)) {
    console.error(`RPC chain id ${rpcChain} != ${chainId}`);
    process.exit(1);
  }
  for (const t of targets) {
    const problems = [];
    let tx;
    let rc;
    try {
      tx = await provider.send('eth_getTransactionByHash', [t.txHash]);
      rc = await provider.send('eth_getTransactionReceipt', [t.txHash]);
    } catch (err) {
      problems.push(`RPC error: ${String(err?.shortMessage ?? err?.message ?? err).slice(0, 120)}`);
    }
    if (problems.length) { /* reported below */ } else if (!tx || !rc) problems.push('tx not found');
    else {
      if (tx.to !== null) problems.push('tx.to is not null');
      if (rc.status !== '0x1') problems.push('tx failed');
      if (typeof rc.contractAddress !== 'string' || getAddress(rc.contractAddress) !== t.address) problems.push('receipt contractAddress differs');
      const input = tx.input.toLowerCase();
      if (!input.endsWith(t.args.toLowerCase())) problems.push('constructor arguments differ');
      else if (keccak256(input.slice(0, input.length - t.args.length)) !== t.creationKeccak) problems.push('creation code differs from deployed/bytecode.json');
    }
    if (problems.length) failed++;
    console.log(`${t.name.padEnd(22)} ${t.address}  ${t.inputRel}  ${problems.length ? 'FAIL: ' + problems.join(', ') : `ok (constructor args ${t.args.length / 2} bytes)`}`);
  }
  process.exit(failed ? 1 : 0);
}

for (const t of targets) {
  const label = `${t.name.padEnd(22)} ${t.address}`;
  try {
    const pre = await sourceMatches(t);
    if (pre.ok) {
      console.log(`${label}  already verified, ${pre.why}`);
      continue;
    }
    const sub = await api({
      module: 'contract',
      action: 'verifysourcecode',
      contractaddress: t.address,
      sourceCode: readFileSync(t.input, 'utf8'),
      codeformat: 'solidity-standard-json-input',
      contractname: t.identifier,
      compilerversion: ES_COMPILER,
      constructorArguements: t.args, // sic: the API spells it this way
    }, true);
    if (sub.status !== '1') {
      failed++;
      console.log(`${label}  submit failed: ${String(sub.result).slice(0, 200)}`);
      continue;
    }
    let result = 'timeout';
    let status = '';
    for (let i = 0; i < 30; i++) {
      await sleep(4000);
      const st = await api({ module: 'contract', action: 'checkverifystatus', guid: sub.result });
      if (!/pending/i.test(String(st.result))) { result = String(st.result); status = String(st.status); break; }
    }
    if (status === '1' && result === 'Pass - Verified') {
      console.log(`${label}  Pass - Verified`);
    } else if (status === '1' && result === 'Already Verified') {
      const post = await sourceMatches(t);
      if (!post.ok) failed++;
      console.log(`${label}  Already Verified, ${post.ok ? post.why : 'BUT ' + post.why}`);
    } else {
      failed++;
      console.log(`${label}  FAILED: ${result.slice(0, 200)}`);
    }
  } catch (err) {
    failed++;
    console.log(`${label}  FAILED: ${String(err?.message ?? err).slice(0, 200)}`);
  }
  await sleep(1500);
}
process.exit(failed ? 1 : 0);
