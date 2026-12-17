/**
 * Submania — NFT transfer hook gas + "forced send before transfer" regression (2026-12-18, FLAP-NFT-1 "HOOK-GAS").
 *
 * The NFT calls `vault.onNftTransfer{gas: HOOK_GAS}(from)` under try/catch: if the hook runs out of gas the transfer still
 * goes through and the previous holder's live share (`nftAccrued`) stays in the vault, where the NEW holder can claim it.
 * Before the fix the hook also ran `_sync()`, whose cost an outsider controls with a 1-wei forced send (selfdestruct).
 * These tests measure the hook's gas across the state matrix (cold, as in a plain transfer tx) and pin:
 *   - worst case ≤ 60% of HOOK_GAS,
 *   - a forced send right before a transfer never moves the previous holder's share to the new holder,
 *   - the gasleft() precondition really hands the hook its full HOOK_GAS.
 * Runs in the normal `npx hardhat test`.
 */
import { expect } from "chai";
import { ethers, network } from "hardhat";

const E = (x: string) => ethers.parseEther(x);
const coder = ethers.AbiCoder.defaultAbiCoder();

async function deploy() {
  const [owner, signer, alice, bob, carol, vp, gate, guardian, upAdmin, feeW, burnerEOA, other] = await ethers.getSigners();
  const nft: any = await (await ethers.getContractFactory("SubmaniaNFT")).deploy("Submania", "SUB", signer.address, owner.address);
  const nonce = await ethers.provider.getTransactionCount(owner.address);
  const predicted = ethers.getCreateAddress({ from: owner.address, nonce: nonce + 1 });
  const impl: any = await (await ethers.getContractFactory("SubmaniaVault")).deploy(nft.target, predicted, burnerEOA.address);
  const factory: any = await (await ethers.getContractFactory("SubmaniaVaultFactory")).deploy(vp.address, guardian.address, impl.target, upAdmin.address, owner.address);
  await (await factory.setGate(gate.address)).wait();
  await (await nft.setGate(gate.address)).wait();
  await (await nft.addKind("monkey", 0)).wait();
  return { owner, signer, alice, bob, carol, vp, gate, guardian, upAdmin, feeW, burnerEOA, other, nft, impl, factory };
}

const PERMIT_TYPES = {
  MintPermit: [
    { name: "to", type: "address" },
    { name: "kind", type: "uint16" },
    { name: "name", type: "string" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};
let autoNonce = 2_000_000;
async function mintTo(s: any, to: string) {
  const k = autoNonce++;
  const dl = BigInt((await ethers.provider.getBlock("latest"))!.timestamp) + 3600n;
  const net = await ethers.provider.getNetwork();
  const sig = await s.signer.signTypedData({ name: "SubmaniaNFT", version: "1", chainId: net.chainId, verifyingContract: s.nft.target }, PERMIT_TYPES, {
    to, kind: 1, name: "Hook" + k, nonce: k, deadline: dl,
  });
  await (await s.nft.mintWithPermit(to, 1, "Hook" + k, k, dl, sig)).wait();
  return await s.nft.totalMinted();
}

async function wireVault(s: any, id: bigint) {
  const proc: any = await (await ethers.getContractFactory("MockSubProcessor")).deploy();
  const tok: any = await (await ethers.getContractFactory("MockSubTaxToken")).deploy(proc.target);
  await (await s.factory.connect(s.vp).newVault(tok.target, ethers.ZeroAddress, s.gate.address, coder.encode(["uint256"], [id]))).wait();
  const vault: any = await ethers.getContractAt("SubmaniaVault", await s.factory.vaultOfToken(tok.target));
  await (await proc.setMarket(vault.target)).wait();
  await (await s.nft.connect(s.gate).markLaunchUsed(id)).wait();
  await (await s.nft.connect(s.gate).setLaunch(id, tok.target, vault.target)).wait();
  return { vault, proc, tok };
}

const forceSend = async (to: any, wei: bigint) =>
  (await ethers.getContractFactory("MockSubForceSend")).deploy(to, { value: wei }).then((c: any) => c.waitForDeployment());

/** Execution gas (before refunds) of a top-level call frame, from the struct log. */
async function execGas(txHash: string): Promise<{ used: number; failed: boolean }> {
  const tr: any = await network.provider.send("debug_traceTransaction", [txHash, { disableStorage: true, disableMemory: true, disableStack: true }]);
  const logs = tr.structLogs.filter((l: any) => l.depth === 1);
  const last = logs[logs.length - 1];
  return { used: logs[0].gas - (last.gas - last.gasCost), failed: tr.failed };
}

/** Gas the hook frame used INSIDE a real NFT transfer tx (frame entered with exactly HOOK_GAS). */
async function hookFrameGas(txHash: string, hookGas: number): Promise<{ used: number; ok: boolean } | null> {
  const tr: any = await network.provider.send("debug_traceTransaction", [txHash, { disableStorage: true, disableMemory: true, disableStack: true }]);
  const L = tr.structLogs;
  for (let i = 1; i < L.length; i++) {
    if (L[i].depth === L[i - 1].depth + 1 && L[i].gas === hookGas) {
      const d = L[i].depth;
      let j = i;
      while (j + 1 < L.length && L[j + 1].depth >= d) j++;
      const lastOp = L[j];
      if (lastOp.depth !== d || lastOp.op === "REVERT" || lastOp.error) return { used: hookGas, ok: false };
      return { used: hookGas - (lastOp.gas - lastOp.gasCost), ok: lastOp.op === "STOP" || lastOp.op === "RETURN" };
    }
  }
  return null;
}

/** Cold hook cost: call onNftTransfer(from) as the NFT contract in a fresh tx (vault proxy warm as tx.to, exactly as the
 *  NFT's extcodesize check warms it before the hook CALL; beacon, implementation and every slot cold). State is rolled back. */
async function coldHookGas(s: any, vault: any, from: string) {
  const snap = await network.provider.send("evm_snapshot");
  await network.provider.send("hardhat_impersonateAccount", [s.nft.target]);
  await network.provider.send("hardhat_setBalance", [s.nft.target, "0x56BC75E2D63100000"]);
  const nftSigner = await ethers.getSigner(s.nft.target as string);
  const tx = await vault.connect(nftSigner).onNftTransfer(from, { gasLimit: 1_000_000 });
  await tx.wait();
  const g = await execGas(tx.hash);
  await network.provider.send("hardhat_stopImpersonatingAccount", [s.nft.target]);
  await network.provider.send("evm_revert", [snap]);
  return g.used;
}

type Case = { name: string; repeat: boolean; owedOther: boolean; burnZero: boolean; forced: boolean };

/** Builds one point of the state matrix: alice holds NFT, has a live share; optional prior owed / poke / forced wei. */
async function buildCase(c: Case) {
  const s = await deploy();
  const id = await mintTo(s, s.alice.address);
  const { vault } = await wireVault(s, id);
  if (c.repeat) {
    // alice already has owed[alice] > 0 from an earlier holding period (repeat freeze), totalOwed > 0
    await (await s.owner.sendTransaction({ to: vault.target, value: E("0.3") })).wait();
    await (await s.nft.connect(s.alice).transferFrom(s.alice.address, s.carol.address, id)).wait();
    await (await s.nft.connect(s.carol).transferFrom(s.carol.address, s.alice.address, id)).wait();
  } else if (c.owedOther) {
    // someone else (carol, previous holder) is owed → totalOwed > 0, owed[alice] == 0 (first freeze for alice)
    await (await s.nft.connect(s.alice).transferFrom(s.alice.address, s.carol.address, id)).wait();
    await (await s.owner.sendTransaction({ to: vault.target, value: E("0.3") })).wait();
    await (await s.nft.connect(s.carol).transferFrom(s.carol.address, s.alice.address, id)).wait();
  }
  await (await s.owner.sendTransaction({ to: vault.target, value: E("1.5") })).wait(); // alice's live share (synced by receive)
  if (c.burnZero) await (await vault.connect(s.other).poke()).wait(); // burnAccrued → 0 (as right after a keeper poke)
  if (c.forced) await forceSend(vault.target, 1n);
  return { s, id, vault };
}

const CASES: Case[] = [];
for (const forced of [false, true])
  for (const burnZero of [false, true])
    for (const [repeat, owedOther] of [[false, false], [false, true], [true, false]] as [boolean, boolean][])
      CASES.push({ name: `${repeat ? "repeat" : "first"} · totalOwed ${repeat || owedOther ? ">0" : "=0"} · burnAccrued ${burnZero ? "=0" : ">0"} · ${forced ? "FORCED 1 wei" : "no forced"}`, repeat, owedOther, burnZero, forced });

describe("Submania hook gas — measurement matrix + forced-send regression", () => {
  let HOOK_GAS = 0;

  it("hook gas matrix (cold, as in a plain transfer): worst case ≤ 60% of HOOK_GAS, and every real transfer's hook succeeds", async () => {
    const rows: string[] = [];
    let worst = 0;
    let worstName = "";
    const bad: string[] = [];
    for (const c of CASES) {
      const { s, id, vault } = await buildCase(c);
      HOOK_GAS = Number(await s.nft.HOOK_GAS());
      const cold = await coldHookGas(s, vault, s.alice.address);
      const live = await vault.nftAccrued();
      const tx = await s.nft.connect(s.alice).transferFrom(s.alice.address, s.bob.address, id);
      const rc = await tx.wait();
      const inTx = await hookFrameGas(tx.hash, HOOK_GAS);
      const failed = rc!.logs.some((l: any) => l.fragment?.name === "VaultHookFailed");
      const movedToBob = (await vault.owed(s.alice.address)) === 0n && live > 0n;
      rows.push(`${c.name.padEnd(62)} cold ${String(cold).padStart(6)}  in-tx ${inTx ? String(inTx.used).padStart(6) : "  n/a "}  ${failed ? "HOOK FAILED" : "ok"}${movedToBob ? " → share moved to new holder" : ""}`);
      if (cold > worst) { worst = cold; worstName = c.name; }
      if (failed || (await vault.owed(s.alice.address)) < live) bad.push(c.name);
    }
    console.log(`\n      HOOK_GAS ${HOOK_GAS}\n      ` + rows.join("\n      ") + `\n      worst: ${worst} (${worstName}) = ${((worst * 100) / HOOK_GAS).toFixed(1)}% of HOOK_GAS`);
    expect(bad, "hook failed / share not frozen").to.deep.eq([]);
    expect(worst * 100, "worst-case hook gas must stay ≤ 60% of HOOK_GAS").to.be.lte(60 * HOOK_GAS);
  });

  it("warm case (Market.buy pokes first): hook frame gas inside the real buy tx", async () => {
    const s = await deploy();
    const id = await mintTo(s, s.alice.address);
    const { vault, proc } = await wireVault(s, id);
    const m: any = await (await ethers.getContractFactory("SubmaniaMarket")).deploy(s.nft.target, s.feeW.address, s.owner.address);
    await (await s.nft.connect(s.alice).approve(m.target, id)).wait();
    await (await m.connect(s.alice).list(id, E("1"))).wait();
    await (await s.owner.sendTransaction({ to: proc.target, value: E("0.9") })).wait();
    await forceSend(vault.target, 1n); // buyer's forced wei before the buy: poke syncs it before the hook
    const tx = await m.connect(s.bob).buy(id, { value: E("1") });
    const rc = await tx.wait();
    const hk = await hookFrameGas(tx.hash, Number(await s.nft.HOOK_GAS()));
    console.log(`      market buy: hook frame ${hk?.used} gas (warm after poke), buy total ${rc!.gasUsed}`);
    expect(hk?.ok).to.eq(true);
    expect(await vault.owed(s.alice.address)).to.eq((E("0.9") * 2n) / 3n + ((1n * 2n) / 3n)); // 1 wei forced: 0 to NFT side
    expect(await vault.claimable(s.bob.address)).to.eq(0n);
  });

  it("PoC regression: 1-wei forced send right before a direct transfer must NOT move A's accrued share to B", async () => {
    const s = await deploy();
    const id = await mintTo(s, s.alice.address);
    const { vault } = await wireVault(s, id);
    await (await s.owner.sendTransaction({ to: vault.target, value: E("3") })).wait();
    await (await vault.connect(s.other).poke()).wait(); // keeper just poked: burnAccrued = 0 (most expensive sync)
    const X = await vault.nftAccrued();
    expect(X).to.eq(E("2"));
    await forceSend(vault.target, 1n); // attacker (the future buyer) in a prior tx
    await (await s.nft.connect(s.alice).transferFrom(s.alice.address, s.bob.address, id)).wait();
    expect(await vault.owed(s.alice.address), "A keeps X").to.eq(X);
    expect(await vault.claimable(s.alice.address)).to.eq(X);
    expect(await vault.claimable(s.bob.address), "B gets at most the forced dust").to.be.lte(1n);
    const b0 = await ethers.provider.getBalance(s.bob.address);
    const tx = await vault.connect(s.bob).claim().catch((e: any) => e);
    if (tx?.wait) {
      const rc = await tx.wait();
      expect((await ethers.provider.getBalance(s.bob.address)) - b0 + rc.gasUsed * rc.gasPrice).to.be.lte(1n);
    }
    const a0 = await ethers.provider.getBalance(s.alice.address);
    const rcA = await (await vault.connect(s.alice).claim()).wait();
    expect((await ethers.provider.getBalance(s.alice.address)) - a0 + rcA!.gasUsed * rcA!.gasPrice).to.eq(X);
  });

  it("PoC regression: same-tx forced send + operator transferFrom (third-party marketplace style)", async () => {
    const s = await deploy();
    const id = await mintTo(s, s.alice.address);
    const { vault } = await wireVault(s, id);
    await (await s.owner.sendTransaction({ to: vault.target, value: E("3") })).wait();
    await (await vault.connect(s.other).poke()).wait();
    const X = await vault.nftAccrued();
    const op: any = await (await ethers.getContractFactory("MockSubForceThenTransfer")).deploy();
    await (await s.nft.connect(s.alice).setApprovalForAll(op.target, true)).wait();
    await (await op.connect(s.bob).run(vault.target, s.nft.target, s.alice.address, s.bob.address, id, { value: 1n })).wait();
    expect(await s.nft.ownerOf(id)).to.eq(s.bob.address);
    expect(await vault.owed(s.alice.address)).to.eq(X);
    expect(await vault.claimable(s.bob.address)).to.be.lte(1n);
  });

  it("forced (unsynced) balance across a transfer: recognized later for whoever holds then; invariant holds after claim/poke", async () => {
    const s = await deploy();
    const id = await mintTo(s, s.alice.address);
    const { vault } = await wireVault(s, id);
    await (await s.owner.sendTransaction({ to: vault.target, value: 900n })).wait(); // alice live 600, burn 300
    await forceSend(vault.target, 3000n); // donation, not synced
    expect(await vault.claimable(s.alice.address)).to.eq(600n + 2000n); // view counts unsynced for the current holder
    await (await s.nft.connect(s.alice).transferFrom(s.alice.address, s.bob.address, id)).wait();
    expect(await vault.owed(s.alice.address)).to.eq(600n); // only what was recognized before the transfer
    expect(await vault.claimable(s.bob.address)).to.eq(2000n); // donation goes to the holder at the next sync
    await (await vault.connect(s.bob).claim()).wait();
    await (await vault.connect(s.alice).claim()).wait();
    await (await vault.poke()).wait();
    const inv = (await vault.nftAccrued()) + (await vault.burnAccrued()) + (await vault.totalOwed());
    expect(await vault.accountedQuote()).to.eq(inv);
    expect(await ethers.provider.getBalance(vault.target)).to.eq(await vault.accountedQuote());
    expect(await vault.totalRevenue()).to.eq(3900n);
    expect((await vault.totalClaimed()) + (await vault.totalBurnForwarded())).to.eq(3900n);
  });

  it("gasleft() precondition: every transfer that succeeds hands the hook its full HOOK_GAS; below it, InsufficientGasForHook", async () => {
    const s = await deploy();
    const id = await mintTo(s, s.alice.address);
    const probe: any = await (await ethers.getContractFactory("MockSubGasProbeVault")).deploy();
    await (await s.nft.connect(s.gate).markLaunchUsed(id)).wait();
    await (await s.nft.connect(s.gate).setLaunch(id, s.other.address, probe.target)).wait();
    const hookGas = Number(await s.nft.HOOK_GAS());
    // warm-up transfer so that alice→bob / bob→alice alternate with the same cold/warm shape
    let holder = s.alice, next = s.bob;
    const tryAt = async (g: number) => {
      const snap = await network.provider.send("evm_snapshot");
      try {
        await (await s.nft.connect(holder).transferFrom(holder.address, next.address, id, { gasLimit: g })).wait();
        const seen = Number(await probe.seenGas());
        await network.provider.send("evm_revert", [snap]);
        return { ok: true, seen };
      } catch (e: any) {
        await network.provider.send("evm_revert", [snap]);
        return { ok: false, err: String(e.message || e) };
      }
    };
    let lo = 60_000, hi = 400_000;
    expect((await tryAt(hi)).ok).to.eq(true);
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if ((await tryAt(mid)).ok) hi = mid; else lo = mid;
    }
    const at = await tryAt(hi);
    const below = await tryAt(hi - 1);
    console.log(`      min gasLimit for a hooked transfer: ${hi}; hook saw gasleft() ${at.seen} at entry (HOOK_GAS ${hookGas}); 1 less → ${below.err?.match(/InsufficientGasForHook|out of gas|reverted[^']*/)?.[0]}`);
    expect(below.ok).to.eq(false);
    expect(below.err).to.match(/InsufficientGasForHook/);
    // sweep just above the threshold: the hook never gets less than its budget minus the callee's own entry overhead
    for (let g = hi; g < hi + 4000; g += 97) {
      const r = await tryAt(g);
      expect(r.ok).to.eq(true);
      expect(r.seen!).to.be.gte(hookGas - 200);
    }
  });
});
