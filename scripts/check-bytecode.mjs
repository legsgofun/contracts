#!/usr/bin/env node
// Compares the bytecode of a fresh `npx hardhat compile` against the bytecode that was deployed
// on BSC mainnet (deployed/bytecode.json), and optionally against the chain itself.
//
//   npx hardhat compile && node scripts/check-bytecode.mjs
//   node scripts/check-bytecode.mjs --rpc https://bsc-rpc.publicnode.com
//
// Off-chain check, per contract:
//   - keccak256(creation bytecode) of the fresh build == deployed/bytecode.json creationKeccak
//   - keccak256(runtime bytecode)  of the fresh build == deployed/bytecode.json runtimeKeccak
// On-chain check (--rpc, read-only: eth_chainId, eth_getCode, eth_getTransactionByHash):
//   - runtime code at the address in deployments/56.json, with the immutable byte ranges set to zero,
//     equals the fresh runtime bytecode
//   - the deployment transaction's input equals fresh creation bytecode + ABI-encoded constructor
//     arguments from deployments/56.json
// Exits 1 on any mismatch.

import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { keccak256, AbiCoder, Interface, JsonRpcProvider, getAddress } from "ethers";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ref = JSON.parse(readFileSync(join(root, "deployed/bytecode.json"), "utf8"));
const deployment = JSON.parse(readFileSync(join(root, "deployments/56.json"), "utf8"));

const rpcIdx = process.argv.indexOf("--rpc");
const rpcUrl = rpcIdx > -1 ? process.argv[rpcIdx + 1] : undefined;
if (rpcIdx > -1 && !rpcUrl) {
  console.error("usage: node scripts/check-bytecode.mjs [--rpc <url>]");
  process.exit(2);
}

// deployments/56.json step name for each contract
const STEP = {
  SubmaniaNFT: "nft",
  SubmaniaGate: "gate",
  SubmaniaVault: "vaultImpl",
  SubmaniaVaultFactory: "factory",
  SubmaniaBurner: "burner",
  SubmaniaMarket: "market",
};

function freshArtifact(name, sourceName) {
  const p = join(root, "artifacts", sourceName, `${name}.json`);
  if (!existsSync(p)) {
    console.error(`missing ${p} - run \`npx hardhat compile\` first`);
    process.exit(2);
  }
  return JSON.parse(readFileSync(p, "utf8"));
}

function maskImmutables(hex, refs) {
  const bytes = Buffer.from(hex.replace(/^0x/, ""), "hex");
  for (const ranges of Object.values(refs)) {
    for (const { start, length } of ranges) bytes.fill(0, start, start + length);
  }
  return "0x" + bytes.toString("hex");
}

let failed = 0;
const rows = [];
const provider = rpcUrl ? new JsonRpcProvider(rpcUrl, undefined, { staticNetwork: true }) : undefined;

if (provider) {
  const chainId = BigInt(await provider.send("eth_chainId", []));
  if (chainId !== BigInt(deployment.chainId)) {
    console.error(`RPC chain id ${chainId} != ${deployment.chainId}`);
    process.exit(1);
  }
}

for (const [name, r] of Object.entries(ref.contracts)) {
  const a = freshArtifact(name, r.sourceName);
  const row = { contract: name };
  row.creation = keccak256(a.bytecode) === r.creationKeccak ? "match" : "MISMATCH";
  row.runtime = keccak256(a.deployedBytecode) === r.runtimeKeccak ? "match" : "MISMATCH";

  if (provider) {
    const step = deployment.steps[STEP[name]];
    const address = getAddress(step.address);
    row.address = address;

    const onchain = await provider.send("eth_getCode", [address, "latest"]);
    const masked = maskImmutables(onchain, r.immutableReferences);
    row.onchainRuntime = masked.toLowerCase() === a.deployedBytecode.toLowerCase() ? "match" : "MISMATCH";

    const tx = await provider.send("eth_getTransactionByHash", [step.txHash]);
    if (!tx) {
      row.deployTx = "tx not found";
    } else {
      const ctor = new Interface(a.abi).deploy;
      const args = AbiCoder.defaultAbiCoder().encode(ctor.inputs, step.args);
      const expected = (a.bytecode + args.slice(2)).toLowerCase();
      row.deployTx = tx.to === null && tx.input.toLowerCase() === expected ? "match" : "MISMATCH";
    }
    if ([row.onchainRuntime, row.deployTx].some((v) => v !== "match")) failed++;
  }
  if (row.creation !== "match" || row.runtime !== "match") failed++;
  rows.push(row);
}

console.table(rows);
if (failed) {
  console.error(`${failed} contract check(s) failed`);
  process.exit(1);
}
console.log(
  provider
    ? "All six contracts: fresh build == deployed artifacts == on-chain code (immutables masked) == deployment tx input."
    : "All six contracts: fresh build == deployed artifacts. Add --rpc <url> to compare against BSC mainnet."
);
