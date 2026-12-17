// Submits the six deployed contracts to BscScan for source verification through the Etherscan V2 API.
// Needs an Etherscan API key in the process environment (ETHERSCAN_API_KEY). The key is only sent to api.etherscan.io
// and is never printed. No private key is involved.
//
//   npx hardhat compile
//   node scripts/verify-bscscan.mjs --dry-run     no key needed: encode the constructor arguments and compare them
//                                                 with the deployment transactions (read-only RPC)
//   ETHERSCAN_API_KEY=... node scripts/verify-bscscan.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Interface, JsonRpcProvider } from 'ethers';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = 'https://api.etherscan.io/v2/api';
const COMPILER = 'v0.8.26+commit.8a97fa7a';
const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const rpcAt = argv.indexOf('--rpc');
const RPC = rpcAt >= 0 ? argv[rpcAt + 1] : 'https://bsc-rpc.publicnode.com';
const KEY = process.env.ETHERSCAN_API_KEY ?? '';
if (!dryRun && !KEY) {
  console.error('ETHERSCAN_API_KEY is not set (create a free key at https://etherscan.io/apidashboard). Use --dry-run to test without one.');
  process.exit(2);
}

const dep = JSON.parse(readFileSync(join(root, 'deployments/56.json'), 'utf8'));
const chainId = String(dep.chainId);
const targets = Object.entries(dep.steps)
  .filter(([, s]) => s.contract && s.address)
  .map(([key, s]) => ({ key, name: s.contract, address: s.address, txHash: s.txHash, args: s.args ?? [] }));

function artifact(name) {
  const p = join(root, `artifacts/contracts/BNB/flap-nft/${name}.sol/${name}.json`);
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { throw new Error(`missing ${p} - run "npx hardhat compile" first`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(params, post) {
  const q = new URLSearchParams({ chainid: chainId, ...(post ? {} : params), apikey: KEY });
  const res = await fetch(`${API}?${post ? new URLSearchParams({ chainid: chainId }) : q}`, post
    ? { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...params, apikey: KEY }) }
    : undefined);
  return res.json();
}

const provider = dryRun ? new JsonRpcProvider(RPC, Number(chainId), { staticNetwork: true }) : null;
let failed = 0;
for (const t of targets) {
  const art = artifact(t.name);
  const encoded = new Interface(art.abi).encodeDeploy(t.args).slice(2);

  if (dryRun) {
    const tx = await provider.getTransaction(t.txHash);
    const ok = tx && tx.data.toLowerCase() === (art.bytecode + encoded).toLowerCase();
    if (!ok) failed++;
    console.log(`${t.name.padEnd(22)} ${t.address}  constructor args ${encoded.length / 2} bytes  creation input ${ok ? 'matches' : 'DOES NOT MATCH'} the deployment tx`);
    continue;
  }

  const already = await api({ module: 'contract', action: 'getabi', address: t.address });
  if (already.status === '1') {
    console.log(`${t.name.padEnd(22)} ${t.address}  already verified`);
    continue;
  }
  const sub = await api({
    module: 'contract',
    action: 'verifysourcecode',
    contractaddress: t.address,
    sourceCode: readFileSync(join(root, `verify/${t.name}.standard-input.json`), 'utf8'),
    codeformat: 'solidity-standard-json-input',
    contractname: `contracts/BNB/flap-nft/${t.name}.sol:${t.name}`,
    compilerversion: COMPILER,
    constructorArguements: encoded, // sic: the API spells it this way
  }, true);
  if (sub.status !== '1') {
    failed++;
    console.log(`${t.name.padEnd(22)} ${t.address}  submit failed: ${String(sub.result).slice(0, 200)}`);
    continue;
  }
  let result = 'timeout';
  for (let i = 0; i < 30; i++) {
    await sleep(4000);
    const st = await api({ module: 'contract', action: 'checkverifystatus', guid: sub.result });
    if (!/pending/i.test(String(st.result))) { result = String(st.result); break; }
  }
  if (!/pass|already verified/i.test(result)) failed++;
  console.log(`${t.name.padEnd(22)} ${t.address}  ${result.slice(0, 200)}`);
  await sleep(1500);
}
process.exit(failed ? 1 : 0);
