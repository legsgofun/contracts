// Shared by the verify scripts: every deployed address (current and superseded) with the compiler input that
// reproduces it, its deployment transaction and constructor arguments. All names, addresses, chain ids and paths are
// validated before they are used in a file path or URL.
import { readFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AbiCoder, getAddress } from 'ethers';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const COMPILER = '0.8.26+commit.8a97fa7a';

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const CHAIN = /^\d+$/;
const TXHASH = /^0x[0-9a-fA-F]{64}$/;
const GEN = /^\d{4}-\d{2}-\d{2}$/;
const TYPE = /^(address|bool|string|bytes|bytes(?:[1-9]|[12][0-9]|3[0-2])|u?int(?:8|16|24|32|40|48|56|64|72|80|88|96|104|112|120|128|136|144|152|160|168|176|184|192|200|208|216|224|232|240|248|256)?)$/;

export function inRoot(rel) {
  const p = resolve(root, rel);
  if (!p.startsWith(root + sep)) throw new Error(`path escapes the repository: ${rel}`);
  return p;
}

export function readJson(rel) {
  return JSON.parse(readFileSync(inRoot(rel), 'utf8'));
}

export function loadTargets() {
  const dep = readJson('deployments/56.json');
  const chainId = String(dep.chainId);
  if (!CHAIN.test(chainId)) throw new Error(`bad chainId ${chainId}`);
  const steps = [
    ...Object.values(dep.steps),
    ...(dep.superseded ?? []),
    ...(dep.upgrades ?? []).flatMap((u) => Object.values(u.steps)),
  ].filter((s) => s.address);

  const targets = readJson('deployed/bytecode.json').contracts.map((e) => {
    if (!NAME.test(e.contract)) throw new Error(`bad contract name ${e.contract}`);
    if (!ADDR.test(e.address)) throw new Error(`bad address ${e.address}`);
    if (!GEN.test(e.generation)) throw new Error(`bad generation ${e.generation}`);
    if (e.sourceName !== `contracts/BNB/flap-nft/${e.contract}.sol`) throw new Error(`bad sourceName ${e.sourceName}`);
    const input = `verify/${e.generation}/${e.contract}.standard-input.json`;
    if (e.verifyInput !== input) throw new Error(`bad verifyInput ${e.verifyInput}`);
    if (!Array.isArray(e.constructorTypes) || !e.constructorTypes.every((t) => TYPE.test(t))) throw new Error(`bad constructorTypes for ${e.contract}`);
    const address = getAddress(e.address);
    const step = steps.find((s) => ADDR.test(s.address) && getAddress(s.address) === address);
    if (!step) throw new Error(`${e.contract} ${address} is not in deployments/56.json`);
    if (step.contract !== e.contract) throw new Error(`${address}: deployments/56.json says ${step.contract}, deployed/bytecode.json says ${e.contract}`);
    if (!TXHASH.test(step.txHash)) throw new Error(`bad txHash for ${address}`);
    const args = AbiCoder.defaultAbiCoder().encode(e.constructorTypes, step.args ?? []).slice(2);
    return {
      name: e.contract,
      address,
      status: e.status,
      generation: e.generation,
      input: inRoot(input),
      inputRel: input,
      identifier: `${e.sourceName}:${e.contract}`,
      txHash: step.txHash,
      args, // hex, no 0x
      creationKeccak: e.creationKeccak,
    };
  });
  return { chainId, targets };
}
