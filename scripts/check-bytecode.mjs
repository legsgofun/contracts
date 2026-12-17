#!/usr/bin/env node
// Checks that the contracts deployed on BSC mainnet are exactly what the sources in this repository compile to.
//
//   npx hardhat compile && node scripts/check-bytecode.mjs                 offline checks only
//   node scripts/check-bytecode.mjs --rpc https://bsc-dataseed.bnbchain.org   offline checks + chain (read-only)
//
// The record of what is deployed is deployed/bytecode.json (one entry per address, current and superseded).
// For every entry three things are checked:
//
//  1. Fresh build: the hardhat artifacts of the current contracts/ tree.
//     - freshBuild "exact":         creation and runtime keccak256 equal the record.
//     - freshBuild "metadata-only": the runtime code without its CBOR metadata tail is identical, and every differing
//       byte, in runtime and creation code, lies inside that metadata tail. (SubmaniaVaultFactory: it was compiled
//       while SubmaniaVault.sol was the 2026-12-17 version and imports that file, so its metadata hash covers the old
//       source. The executable code does not depend on it.)
//     - freshBuild "none":          the source is no longer in contracts/ (superseded); skipped here, see 2.
//  2. Archived input: the standard-JSON input in verify/<generation>/ is compiled again with solc 0.8.26
//     (the `solc` npm package, pinned) and must give exactly the recorded creation and runtime keccak256.
//     These inputs contain every source file verbatim, so superseded versions stay checkable.
//  3. Chain (--rpc only; eth_chainId, eth_getCode, eth_getTransactionByHash, eth_getTransactionReceipt):
//     - runtime code at the address, immutable ranges set to zero, equals the archived-input runtime;
//       for "exact" entries it also equals the fresh build; for "metadata-only" the fresh build differs only in the
//       metadata tail;
//     - the deployment transaction is a plain contract creation (to = null) that succeeded, its receipt's
//       contractAddress is the address, and its input equals archived-input creation code + ABI-encoded constructor
//       arguments from deployments/56.json.
// Exits 1 on any failed check.

import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { keccak256, AbiCoder, Interface, JsonRpcProvider, getAddress } from "ethers";

const require = createRequire(import.meta.url);
const solc = require("solc");

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const inRoot = (rel) => {
  const p = resolve(root, rel);
  if (!p.startsWith(root + sep)) throw new Error(`path escapes the repository: ${rel}`);
  return p;
};
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const GEN = /^\d{4}-\d{2}-\d{2}$/;
const SOURCE = /^contracts\/BNB\/flap-nft\/[A-Za-z_][A-Za-z0-9_]*\.sol$/;

const ref = JSON.parse(readFileSync(inRoot("deployed/bytecode.json"), "utf8"));
const deployment = JSON.parse(readFileSync(inRoot("deployments/56.json"), "utf8"));
const SOLC = "0.8.26+commit.8a97fa7a";

const rpcIdx = process.argv.indexOf("--rpc");
const rpcUrl = rpcIdx > -1 ? process.argv[rpcIdx + 1] : undefined;
if (rpcIdx > -1 && !rpcUrl) {
  console.error("usage: node scripts/check-bytecode.mjs [--rpc <url>]");
  process.exit(2);
}
if (!solc.version().startsWith(SOLC)) {
  console.error(`solc package is ${solc.version()}, expected ${SOLC}`);
  process.exit(2);
}

// ---------------------------------------------------------------- helpers
const buf = (h) => Buffer.from(h.replace(/^0x/, ""), "hex");
const hex = (b) => "0x" + b.toString("hex");
const tailLen = (code) => code.readUInt16BE(code.length - 2) + 2; // CBOR metadata + its 2-byte length
const stripTail = (code) => code.subarray(0, code.length - tailLen(code));

function maskImmutables(code, refs) {
  const out = Buffer.from(code);
  for (const ranges of Object.values(refs)) for (const { start, length } of ranges) out.fill(0, start, start + length);
  return out;
}

/** a and b have equal length and every differing byte lies in [from, to); n = number of differing bytes */
function diffConfined(a, b, from, to) {
  if (a.length !== b.length) return { ok: false, n: -1 };
  let n = 0;
  let ok = true;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      n++;
      if (i < from || i >= to) ok = false;
    }
  }
  return { ok, n };
}

/** creation and runtime differ from the reference only inside the runtime's metadata tail */
function metadataOnly(fresh, refc) {
  const t = tailLen(refc.runtime);
  const rt = diffConfined(fresh.runtime, refc.runtime, refc.runtime.length - t, refc.runtime.length);
  const at = refc.creation.indexOf(refc.runtime);
  if (at < 0) return { ok: false, why: "runtime code not found inside creation code" };
  const end = at + refc.runtime.length;
  const cr = diffConfined(fresh.creation, refc.creation, end - t, end);
  const sameCode = stripTail(fresh.runtime).equals(stripTail(refc.runtime));
  return {
    ok: rt.ok && cr.ok && sameCode,
    why: `runtime ${rt.n} of ${refc.runtime.length} bytes differ, creation ${cr.n} of ${refc.creation.length}; ` +
      `all inside the ${t}-byte metadata tail: ${rt.ok && cr.ok}; code without tail identical: ${sameCode}`,
  };
}

function freshArtifact(e) {
  const p = inRoot(join("artifacts", e.sourceName, `${e.contract}.json`));
  if (!existsSync(p)) {
    console.error(`missing ${p} - run \`npx hardhat compile\` first`);
    process.exit(2);
  }
  const a = JSON.parse(readFileSync(p, "utf8"));
  return { abi: a.abi, creation: buf(a.bytecode), runtime: buf(a.deployedBytecode) };
}

const compiled = new Map();
function archived(e) {
  if (compiled.has(e.verifyInput)) return compiled.get(e.verifyInput);
  const input = JSON.parse(readFileSync(inRoot(e.verifyInput), "utf8"));
  const s = input.settings;
  if (s.optimizer?.enabled !== true || s.optimizer?.runs !== 200 || s.evmVersion !== "cancun" || s.viaIR !== true) {
    throw new Error(`${e.verifyInput}: unexpected compiler settings`);
  }
  // Only which outputs are requested changes; output selection does not affect the bytecode.
  input.settings.outputSelection = {
    [e.sourceName]: { [e.contract]: ["abi", "evm.bytecode.object", "evm.deployedBytecode.object", "evm.deployedBytecode.immutableReferences"] },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (out.errors ?? []).filter((x) => x.severity === "error");
  if (errors.length) throw new Error(`${e.verifyInput}: ${errors.map((x) => x.formattedMessage).join("\n")}`);
  const c = out.contracts[e.sourceName][e.contract];
  const r = {
    abi: c.abi,
    creation: buf(c.evm.bytecode.object),
    runtime: buf(c.evm.deployedBytecode.object),
    immutableReferences: c.evm.deployedBytecode.immutableReferences ?? {},
  };
  compiled.set(e.verifyInput, r);
  return r;
}

function deploymentStep(address) {
  const all = [
    ...Object.values(deployment.steps),
    ...(deployment.superseded ?? []),
    ...(deployment.upgrades ?? []).flatMap((u) => Object.values(u.steps)),
  ];
  return all.find((s) => s.address && ADDR.test(s.address) && getAddress(s.address) === address);
}

// ---------------------------------------------------------------- run
const provider = rpcUrl ? new JsonRpcProvider(rpcUrl, undefined, { staticNetwork: true }) : undefined;
if (provider) {
  const chainId = BigInt(await provider.send("eth_chainId", []));
  if (chainId !== BigInt(deployment.chainId)) {
    console.error(`RPC chain id ${chainId} != ${deployment.chainId}`);
    process.exit(1);
  }
}

let failed = 0;
const rows = [];
const notes = [];
for (const e of ref.contracts) {
  if (!NAME.test(e.contract) || !ADDR.test(e.address) || !GEN.test(e.generation) || !SOURCE.test(e.sourceName) ||
      e.verifyInput !== `verify/${e.generation}/${e.contract}.standard-input.json`) {
    throw new Error(`malformed entry in deployed/bytecode.json: ${JSON.stringify(e).slice(0, 160)}`);
  }
  const row = { contract: e.contract, address: e.address, status: e.status, input: e.generation };
  const bad = (k, v) => { row[k] = v; failed++; };

  // 1. fresh build
  let fresh;
  if (e.freshBuild === "none") row.fresh = "-";
  else {
    fresh = freshArtifact(e);
    if (e.freshBuild === "exact") {
      const ok = keccak256(fresh.creation) === e.creationKeccak && keccak256(fresh.runtime) === e.runtimeKeccak;
      ok ? (row.fresh = "exact") : bad("fresh", "MISMATCH");
    } else if (e.freshBuild === "metadata-only") {
      const ok = keccak256(stripTail(fresh.runtime)) === e.runtimeCodeKeccak;
      ok ? (row.fresh = "code exact, metadata differs") : bad("fresh", "MISMATCH");
    } else throw new Error(`unknown freshBuild ${e.freshBuild}`);
  }

  // 2. archived compiler input
  const arc = archived(e);
  const arcOk = keccak256(arc.creation) === e.creationKeccak && keccak256(arc.runtime) === e.runtimeKeccak &&
    keccak256(stripTail(arc.runtime)) === e.runtimeCodeKeccak;
  arcOk ? (row.archived = "exact") : bad("archived", "MISMATCH");
  if (fresh && e.freshBuild === "metadata-only") {
    const m = metadataOnly(fresh, arc);
    if (!m.ok) bad("fresh", "MISMATCH");
    notes.push(`${e.contract} ${e.address}: fresh build vs archived input: ${m.why}`);
  }

  // 3. chain
  if (provider) {
    const step = deploymentStep(e.address);
    if (!step) {
      bad("chainRuntime", "not in deployments/56.json");
      rows.push(row);
      continue;
    }
    const onchain = buf(await provider.send("eth_getCode", [e.address, "latest"]));
    const masked = maskImmutables(onchain, arc.immutableReferences);
    let runtimeOk = masked.equals(arc.runtime);
    if (fresh && e.freshBuild === "exact") runtimeOk &&= masked.equals(fresh.runtime);
    if (fresh && e.freshBuild === "metadata-only") {
      const t = tailLen(masked);
      const m = diffConfined(fresh.runtime, masked, masked.length - t, masked.length);
      const same = stripTail(fresh.runtime).equals(stripTail(masked));
      runtimeOk &&= m.ok && same;
      notes.push(`${e.contract} ${e.address}: fresh build vs chain runtime: ${m.n} bytes differ, all inside the ${t}-byte metadata tail: ${m.ok}; code without tail identical: ${same}`);
    }
    runtimeOk ? (row.chainRuntime = "match") : bad("chainRuntime", "MISMATCH");

    const tx = await provider.send("eth_getTransactionByHash", [step.txHash]);
    const rc = await provider.send("eth_getTransactionReceipt", [step.txHash]);
    if (!tx || !rc) bad("deployTx", "tx not found");
    else {
      const ctor = new Interface(arc.abi).deploy;
      const args = AbiCoder.defaultAbiCoder().encode(ctor.inputs, step.args);
      const expected = hex(arc.creation) + args.slice(2);
      const ok =
        tx.to === null &&
        rc.status === "0x1" &&
        typeof rc.contractAddress === "string" && getAddress(rc.contractAddress) === e.address &&
        tx.input.toLowerCase() === expected.toLowerCase();
      ok ? (row.deployTx = "match") : bad("deployTx", "MISMATCH");
    }
  }
  rows.push(row);
}

console.table(rows);
for (const n of notes) console.log(n);
if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log(provider ? "All checks passed, including BSC mainnet." : "All offline checks passed. Add --rpc <url> to compare against BSC mainnet.");
