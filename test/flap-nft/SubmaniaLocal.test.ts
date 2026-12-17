/**
 * Submania — local suite (no fork): character mint (kinds, unique names, nonce permits), gate symbol rules, gate hooks,
 * factory rules, vault accounting with a mock Flap processor, beacon upgrades, market, and the server-signed launch
 * permit (through a mock VaultPortal). Runs in the normal `npx hardhat test`.
 */
import { expect } from "chai";
import { ethers } from "hardhat";

const E = (x: string) => ethers.parseEther(x);
const coder = ethers.AbiCoder.defaultAbiCoder();

async function deploy() {
  const [owner, signer, alice, bob, carol, vp, gate, guardian, upAdmin, feeW, burnerEOA, other] = await ethers.getSigners();
  const nft: any = await (await ethers.getContractFactory("SubmaniaNFT")).deploy("Submania", "SUB", signer.address, owner.address);
  const nonce = await ethers.provider.getTransactionCount(owner.address);
  const predicted = ethers.getCreateAddress({ from: owner.address, nonce: nonce + 1 });
  const impl: any = await (await ethers.getContractFactory("SubmaniaVault")).deploy(nft.target, predicted, burnerEOA.address);
  const factory: any = await (await ethers.getContractFactory("SubmaniaVaultFactory")).deploy(vp.address, guardian.address, impl.target, upAdmin.address, owner.address);
  expect(factory.target).to.eq(predicted);
  await (await factory.setGate(gate.address)).wait();
  await (await nft.setGate(gate.address)).wait();
  await (await nft.addKind("monkey", 0)).wait(); // kind 1
  await (await nft.addKind("cat", 0)).wait(); // kind 2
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
async function permit(s: any, nft: any, to: string, kind: number, name: string, nonce: bigint | number, deadline?: bigint, signer = s.signer) {
  const dl = deadline ?? BigInt((await ethers.provider.getBlock("latest"))!.timestamp) + 3600n;
  const net = await ethers.provider.getNetwork();
  const sig = await signer.signTypedData({ name: "SubmaniaNFT", version: "1", chainId: net.chainId, verifyingContract: nft.target }, PERMIT_TYPES, {
    to, kind, name, nonce, deadline: dl,
  });
  return { to, kind, name, nonce: BigInt(nonce), deadline: dl, sig };
}
const mint = (nft: any, p: any, from?: any) => (from ? nft.connect(from) : nft).mintWithPermit(p.to, p.kind, p.name, p.nonce, p.deadline, p.sig);
let autoNonce = 1_000_000;
/** mint `n` characters (kind 1, auto names) to `to` */
async function mintN(s: any, to: string, n: number) {
  for (let i = 0; i < n; i++) {
    const k = autoNonce++;
    await (await mint(s.nft, await permit(s, s.nft, to, 1, "Auto" + k, k))).wait();
  }
}

/** launch-like wiring with a mock Flap processor: returns { vault, proc, tok } for NFT `id` held by alice */
async function wireVault(s: any, id: number) {
  const proc: any = await (await ethers.getContractFactory("MockSubProcessor")).deploy();
  const tok: any = await (await ethers.getContractFactory("MockSubTaxToken")).deploy(proc.target);
  await (await s.factory.connect(s.vp).newVault(tok.target, ethers.ZeroAddress, s.gate.address, coder.encode(["uint256"], [id]))).wait();
  const vault: any = await ethers.getContractAt("SubmaniaVault", await s.factory.vaultOfToken(tok.target));
  await (await proc.setMarket(vault.target)).wait();
  await (await s.nft.connect(s.gate).markLaunchUsed(id)).wait();
  await (await s.nft.connect(s.gate).setLaunch(id, tok.target, vault.target)).wait();
  return { vault, proc, tok };
}

describe("Submania local — character mint", () => {
  it("valid mint (relayed), name stored + survives transfer, nonce cannot mint twice", async () => {
    const s = await deploy();
    const p = await permit(s, s.nft, s.alice.address, 2, "Run Cat", 7);
    await expect(mint(s.nft, p, s.bob)).to.emit(s.nft, "CharacterMinted").withArgs(s.alice.address, 1, 2, "Run Cat", 7);
    expect(await s.nft.ownerOf(1)).to.eq(s.alice.address);
    expect(await s.nft.nameOf(1)).to.eq("Run Cat");
    expect(await s.nft.kindOf(1)).to.eq(2);
    expect(await s.nft.nonceUsed(7)).to.eq(true);
    await expect(mint(s.nft, p)).to.be.revertedWithCustomError(s.nft, "NonceUsed"); // exact replay
    await expect(mint(s.nft, await permit(s, s.nft, s.alice.address, 2, "Other Name", 7))).to.be.revertedWithCustomError(s.nft, "NonceUsed");
    await (await s.nft.connect(s.alice).transferFrom(s.alice.address, s.carol.address, 1)).wait();
    expect(await s.nft.nameOf(1)).to.eq("Run Cat");
    expect(await s.nft.nameTaken("runcat")).to.eq(true);
    expect((await s.nft.kinds(2)).minted).to.eq(1n);
  });

  it("name validation table + normalize/key helpers", async () => {
    const s = await deploy();
    const valid = ["ab", "A1", "Run Cat", "a b c", "Z9 x", "abcdefghijklmnopqrstuvwx" /* 24 */, "0123456789", "MiXeD Case 42"];
    const invalid: [string, string][] = [
      ["a", "too short"], ["abcdefghijklmnopqrstuvwxy", "25 bytes"], ["", "empty"],
      [" ab", "leading space"], ["ab ", "trailing space"], ["a  b", "double space"], ["  ", "spaces only"],
      ["a-b", "hyphen"], ["a_b", "underscore"], ["a.b", "dot"], ["a\tb", "tab"], ["ab!", "punctuation"],
      ["café", "unicode é"], ["Аb", "cyrillic A look-alike"], ["a​b", "zero-width space"], ["ａｂ", "fullwidth"],
    ];
    for (const n of valid) expect(await s.nft.isValidName(n), n).to.eq(true);
    for (const [n, why] of invalid) {
      expect(await s.nft.isValidName(n), why).to.eq(false);
      await expect(s.nft.normalize(n), why).to.be.revertedWithCustomError(s.nft, "InvalidName");
      await expect(mint(s.nft, await permit(s, s.nft, s.alice.address, 1, n, 100)), why).to.be.revertedWithCustomError(s.nft, "InvalidName");
    }
    expect(await s.nft.normalize("Run Cat 9")).to.eq("runcat9");
    expect(await s.nft.nameKey("RUN CAT")).to.eq(ethers.keccak256(ethers.toUtf8Bytes("runcat")));
    expect(await s.nft.nonceUsed(100)).to.eq(false); // failed attempts consume nothing
  });

  it("collision via case/space variants; nonce reusable after a NameTaken revert", async () => {
    const s = await deploy();
    await (await mint(s.nft, await permit(s, s.nft, s.alice.address, 1, "Run Cat", 1))).wait();
    for (const v of ["runcat", "RUNCAT", "Run cat", "R u n C a t", "rUnCaT"]) {
      await expect(mint(s.nft, await permit(s, s.nft, s.bob.address, 1, v, 2)), v).to.be.revertedWithCustomError(s.nft, "NameTaken");
      expect(await s.nft.nameTaken(v)).to.eq(true);
    }
    expect(await s.nft.nonceUsed(2)).to.eq(false);
    await (await mint(s.nft, await permit(s, s.nft, s.bob.address, 1, "Run Dog", 2))).wait(); // same nonce, new name
    expect(await s.nft.nameOf(2)).to.eq("Run Dog");
    expect(await s.nft.nameTaken("Run Fox")).to.eq(false);
    await expect(s.nft.nameTaken("a")).to.be.revertedWithCustomError(s.nft, "InvalidName");
  });

  it("permit bound to to/kind/name/nonce/deadline; wrong signer; expired; other contract (domain); rotation; pause", async () => {
    const s = await deploy();
    const p = await permit(s, s.nft, s.alice.address, 1, "Neo", 5);
    const call = (to: string, kind: number, name: string, nonce: number) => s.nft.mintWithPermit(to, kind, name, nonce, p.deadline, p.sig);
    await expect(call(s.bob.address, 1, "Neo", 5)).to.be.revertedWithCustomError(s.nft, "InvalidSignature");
    await expect(call(s.alice.address, 2, "Neo", 5)).to.be.revertedWithCustomError(s.nft, "InvalidSignature");
    await expect(call(s.alice.address, 1, "Neo2", 5)).to.be.revertedWithCustomError(s.nft, "InvalidSignature");
    await expect(call(s.alice.address, 1, "neo", 5)).to.be.revertedWithCustomError(s.nft, "InvalidSignature"); // exact string signed
    await expect(call(s.alice.address, 1, "Neo", 6)).to.be.revertedWithCustomError(s.nft, "InvalidSignature");
    await expect(s.nft.mintWithPermit(s.alice.address, 1, "Neo", 5, p.deadline + 1n, p.sig)).to.be.revertedWithCustomError(s.nft, "InvalidSignature");
    await expect(mint(s.nft, await permit(s, s.nft, s.alice.address, 1, "Neo", 5, undefined, s.other))).to.be.revertedWithCustomError(s.nft, "InvalidSignature");
    const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
    await expect(mint(s.nft, await permit(s, s.nft, s.alice.address, 1, "Neo", 5, now - 1n))).to.be.revertedWithCustomError(s.nft, "PermitExpired");
    const nft2: any = await (await ethers.getContractFactory("SubmaniaNFT")).deploy("Submania", "SUB", s.signer.address, s.owner.address);
    await (await nft2.addKind("monkey", 0)).wait();
    await expect(mint(nft2, p)).to.be.revertedWithCustomError(nft2, "InvalidSignature"); // verifyingContract in domain
    await expect(s.nft.connect(s.alice).pauseMint()).to.be.revertedWithCustomError(s.nft, "OwnableUnauthorizedAccount");
    await (await s.nft.pauseMint()).wait();
    await expect(mint(s.nft, p)).to.be.revertedWithCustomError(s.nft, "EnforcedPause");
    await (await s.nft.unpauseMint()).wait();
    await (await s.nft.setMintSigner(s.other.address)).wait();
    await expect(mint(s.nft, p)).to.be.revertedWithCustomError(s.nft, "InvalidSignature"); // old signer dead
    await (await mint(s.nft, await permit(s, s.nft, s.alice.address, 1, "Neo", 5, undefined, s.other))).wait();
    await expect(s.nft.setMintSigner(ethers.ZeroAddress)).to.be.revertedWithCustomError(s.nft, "ZeroAddress");
  });

  it("kinds: unknown, disabled/re-enabled, per-kind cap (only lowered, >= minted, never back to unlimited), owner-only", async () => {
    const s = await deploy();
    await expect(mint(s.nft, await permit(s, s.nft, s.alice.address, 9, "Ghost", 1))).to.be.revertedWithCustomError(s.nft, "UnknownKind");
    await expect(s.nft.connect(s.alice).addKind("dog", 0)).to.be.revertedWithCustomError(s.nft, "OwnableUnauthorizedAccount");
    await expect(s.nft.addKind("dog", 2)).to.emit(s.nft, "KindAdded").withArgs(3, "dog", 2);
    await (await s.nft.setKindEnabled(3, false)).wait();
    await expect(mint(s.nft, await permit(s, s.nft, s.alice.address, 3, "Dog One", 1))).to.be.revertedWithCustomError(s.nft, "KindDisabled");
    await (await s.nft.setKindEnabled(3, true)).wait();
    await (await mint(s.nft, await permit(s, s.nft, s.alice.address, 3, "Dog One", 1))).wait();
    await (await mint(s.nft, await permit(s, s.nft, s.alice.address, 3, "Dog Two", 2))).wait();
    await expect(mint(s.nft, await permit(s, s.nft, s.alice.address, 3, "Dog Three", 3))).to.be.revertedWithCustomError(s.nft, "KindFull");
    await expect(s.nft.setKindCap(3, 3)).to.be.revertedWithCustomError(s.nft, "BadCap"); // raise
    await expect(s.nft.setKindCap(3, 0)).to.be.revertedWithCustomError(s.nft, "BadCap"); // back to unlimited
    await expect(s.nft.setKindCap(3, 1)).to.be.revertedWithCustomError(s.nft, "BadCap"); // below minted
    await (await s.nft.setKindCap(3, 2)).wait();
    await (await mint(s.nft, await permit(s, s.nft, s.alice.address, 1, "Monkey Unlimited", 3))).wait(); // other kinds unaffected
    await (await s.nft.setKindCap(1, 5)).wait(); // unlimited → capped (>= minted 1)
    await expect(s.nft.setKindCap(1, 6)).to.be.revertedWithCustomError(s.nft, "BadCap");
    await expect(s.nft.setKindEnabled(42, true)).to.be.revertedWithCustomError(s.nft, "UnknownKind");
    expect(await s.nft.totalMinted()).to.eq(3n);
  });

  it("metadata: baseURI until frozen", async () => {
    const s = await deploy();
    await mintN(s, s.alice.address, 1);
    await (await s.nft.setBaseURI("ipfs://x/")).wait();
    expect(await s.nft.tokenURI(1)).to.eq("ipfs://x/1");
    await (await s.nft.freezeMetadata()).wait();
    await expect(s.nft.setBaseURI("y")).to.be.revertedWithCustomError(s.nft, "MetadataIsFrozen");
  });

  it("gate: symbol validation (2–10, A–Z 0–9), checked before Flap is called", async () => {
    const s = await deploy();
    const gate: any = await (await ethers.getContractFactory("SubmaniaGate")).deploy(s.nft.target, s.vp.address, s.other.address, s.owner.address);
    for (const ok of ["AB", "RUNCAT", "A1B2C3D4E5", "99"]) expect(await gate.isValidSymbol(ok), ok).to.eq(true);
    for (const bad of ["A", "ABCDEFGHIJK", "", "ab", "Ab", "A B", "A-B", "A_B", "ÄB", "$AB"]) expect(await gate.isValidSymbol(bad), bad).to.eq(false);
    await mintN(s, s.alice.address, 1);
    const far = 2n ** 64n;
    await expect(gate.connect(s.bob).launch(1, "AB", "m", ethers.ZeroHash, far, "0x")).to.be.revertedWithCustomError(gate, "NotNftOwner");
    await expect(gate.connect(s.alice).launch(1, "ab", "m", ethers.ZeroHash, far, "0x")).to.be.revertedWithCustomError(gate, "InvalidSymbol");
  });

  it("gate-only launch flags: set once, mark before record, one launch per NFT", async () => {
    const s = await deploy();
    await mintN(s, s.alice.address, 2);
    await expect(s.nft.setGate(s.other.address)).to.be.revertedWithCustomError(s.nft, "GateAlreadySet");
    await expect(s.nft.connect(s.alice).markLaunchUsed(1)).to.be.revertedWithCustomError(s.nft, "OnlyGate");
    await expect(s.nft.connect(s.gate).setLaunch(1, s.other.address, s.other.address)).to.be.revertedWithCustomError(s.nft, "NotMarkedUsed");
    await (await s.nft.connect(s.gate).markLaunchUsed(1)).wait();
    await expect(s.nft.connect(s.gate).markLaunchUsed(1)).to.be.revertedWithCustomError(s.nft, "AlreadyUsed");
    await (await s.nft.connect(s.gate).setLaunch(1, s.other.address, s.carol.address)).wait();
    await expect(s.nft.connect(s.gate).setLaunch(1, s.other.address, s.carol.address)).to.be.revertedWithCustomError(s.nft, "AlreadyRecorded");
    await expect(s.nft.connect(s.gate).markLaunchUsed(99)).to.be.revertedWithCustomError(s.nft, "ERC721NonexistentToken");
  });
});

describe("Submania local — factory rules + upgrades", () => {
  it("newVault: only VaultPortal, only our gate as creator, native quote, one vault per token, 32-byte data", async () => {
    const s = await deploy();
    const d = coder.encode(["uint256"], [1]);
    const t = ethers.Wallet.createRandom().address;
    await expect(s.factory.connect(s.other).newVault(t, ethers.ZeroAddress, s.gate.address, d)).to.be.revertedWithCustomError(s.factory, "OnlyVaultPortal");
    await expect(s.factory.connect(s.vp).newVault(t, ethers.ZeroAddress, s.other.address, d)).to.be.revertedWithCustomError(s.factory, "NotGate");
    await expect(s.factory.connect(s.vp).newVault(t, s.other.address, s.gate.address, d)).to.be.revertedWithCustomError(s.factory, "UnsupportedQuote");
    await expect(s.factory.connect(s.vp).newVault(t, ethers.ZeroAddress, s.gate.address, "0x1234")).to.be.revertedWithCustomError(s.factory, "BadVaultData");
    await (await s.factory.connect(s.vp).newVault(t, ethers.ZeroAddress, s.gate.address, d)).wait();
    await expect(s.factory.connect(s.vp).newVault(t, ethers.ZeroAddress, s.gate.address, d)).to.be.revertedWithCustomError(s.factory, "VaultExists");
    const v: any = await ethers.getContractAt("SubmaniaVault", await s.factory.vaultOfToken(t));
    expect(await v.taxToken()).to.eq(t);
    expect(await v.vaultQuoteToken()).to.eq(ethers.ZeroAddress);
    await expect(v.initialize(t, 2)).to.be.revertedWithCustomError(v, "InvalidInitialization");
    await expect(s.impl.initialize(t, 2)).to.be.revertedWithCustomError(s.impl, "InvalidInitialization");
    expect(await s.factory.isQuoteTokenSupported(ethers.ZeroAddress)).to.eq(true);
    expect(await s.factory.isQuoteTokenSupported(s.other.address)).to.eq(false);
    expect(await s.factory.factorySpecVersion()).to.eq("v2.4");
    expect((await s.factory.tokenCreationPolicies()).length).to.eq(7);
    expect((await v.vaultUISchema()).methods.length).to.eq(6);
    expect(await v.description()).to.contain("NFT #1");
  });

  it("onBeforeLaunch accepts only the fixed parameters", async () => {
    const s = await deploy();
    const T = "tuple(uint8,address,uint16,uint16,uint16,uint16,uint16,uint16,address,uint256)";
    const ok = [6, ethers.ZeroAddress, 200, 200, 7500, 2500, 0, 0, ethers.ZeroAddress, 0];
    expect((await s.factory.onBeforeLaunch(coder.encode([T], [ok])))[0]).to.eq(true);
    for (const [i, v] of [[0, 5], [1, s.other.address], [2, 250], [3, 300], [4, 10000], [5, 0], [6, 100], [7, 100], [8, s.other.address], [9, 1]] as const) {
      const bad = [...ok];
      (bad as any)[i] = v;
      expect((await s.factory.onBeforeLaunch(coder.encode([T], [bad])))[0], `field ${i}`).to.eq(false);
    }
  });

  it("beacon upgrades: Guardian always, upgradeAdmin optional (2-step, renounce), lock is final", async () => {
    const s = await deploy();
    const nonce = await ethers.provider.getTransactionCount(s.owner.address);
    const impl2: any = await (await ethers.getContractFactory("SubmaniaVault")).deploy(s.nft.target, s.factory.target, s.burnerEOA.address);
    const foreign: any = await (await ethers.getContractFactory("SubmaniaVault")).deploy(s.nft.target, s.other.address, s.burnerEOA.address);
    nonce;
    await expect(s.factory.connect(s.other).upgradeVaultImplementation(impl2.target)).to.be.revertedWithCustomError(s.factory, "NotUpgradeAuthority");
    await expect(s.factory.connect(s.owner).upgradeVaultImplementation(impl2.target)).to.be.revertedWithCustomError(s.factory, "NotUpgradeAuthority");
    await expect(s.factory.connect(s.upAdmin).upgradeVaultImplementation(foreign.target)).to.be.revertedWithCustomError(s.factory, "BadVaultData");
    await (await s.factory.connect(s.upAdmin).upgradeVaultImplementation(impl2.target)).wait();
    expect(await s.factory.beaconImplementation()).to.eq(impl2.target);
    await (await s.factory.connect(s.guardian).upgradeVaultImplementation(s.impl.target)).wait();
    await (await s.factory.connect(s.upAdmin).transferUpgradeAdmin(s.guardian.address)).wait();
    await expect(s.factory.connect(s.other).acceptUpgradeAdmin()).to.be.revertedWithCustomError(s.factory, "NotPendingAdmin");
    await (await s.factory.connect(s.guardian).acceptUpgradeAdmin()).wait();
    expect(await s.factory.upgradeAdmin()).to.eq(s.guardian.address);
    await (await s.factory.connect(s.guardian).renounceUpgradeAdmin()).wait();
    expect(await s.factory.upgradeAdmin()).to.eq(ethers.ZeroAddress);
    await expect(s.factory.connect(s.upAdmin).upgradeVaultImplementation(impl2.target)).to.be.revertedWithCustomError(s.factory, "NotUpgradeAuthority");
    await (await s.factory.connect(s.guardian).lockVaultUpgrades()).wait(); // Guardian still can
    expect(await s.factory.isVaultUpgradesLocked()).to.eq(true);
    await expect(s.factory.connect(s.guardian).upgradeVaultImplementation(impl2.target)).to.be.revertedWithCustomError(s.factory, "Locked");
  });
});

describe("Submania local — vault accounting", () => {
  it("2/3 holder · 1/3 burn; transfer mid-stream: previous holder keeps pre-transfer share; sums conserve to the wei", async () => {
    const s = await deploy();
    await mintN(s, s.alice.address, 1);
    const { vault, proc } = await wireVault(s, 1);
    const r1 = 1_000_000_000_000_000_007n; // odd wei to exercise rounding
    await (await s.owner.sendTransaction({ to: proc.target, value: r1 })).wait();
    const burn0 = await ethers.provider.getBalance(s.burnerEOA.address);
    await (await vault.connect(s.other).poke()).wait();
    const toNft1 = (r1 * 2n) / 3n;
    expect(await vault.nftAccrued()).to.eq(toNft1);
    expect((await ethers.provider.getBalance(s.burnerEOA.address)) - burn0).to.eq(r1 - toNft1);
    // revenue arriving WITHOUT a wake call is recognized by the next action (balance-delta model)
    const r2 = 333n;
    await (await s.owner.sendTransaction({ to: proc.target, value: r2 })).wait();
    await (await proc.dispatch()).wait();
    await (await s.nft.connect(s.alice).transferFrom(s.alice.address, s.bob.address, 1)).wait();
    const aliceShare = toNft1 + (r2 * 2n) / 3n;
    expect(await vault.owed(s.alice.address)).to.eq(aliceShare);
    expect(await vault.nftAccrued()).to.eq(0n);
    const r3 = E("0.5") + 1n;
    await (await s.owner.sendTransaction({ to: vault.target, value: r3 })).wait(); // direct (donation) = revenue
    const bobShare = (r3 * 2n) / 3n;
    expect(await vault.claimable(s.bob.address)).to.eq(bobShare);
    expect(await vault.claimable(s.alice.address)).to.eq(aliceShare);
    const a0 = await ethers.provider.getBalance(s.alice.address);
    const rcA = await (await vault.connect(s.alice).claim()).wait();
    expect((await ethers.provider.getBalance(s.alice.address)) - a0 + rcA.gasUsed * rcA.gasPrice).to.eq(aliceShare);
    const b0 = await ethers.provider.getBalance(s.carol.address);
    await (await vault.connect(s.bob).claimTo(s.carol.address)).wait();
    expect((await ethers.provider.getBalance(s.carol.address)) - b0).to.eq(bobShare);
    await expect(vault.connect(s.alice).claim()).to.be.revertedWithCustomError(vault, "NothingToClaim");
    await (await vault.poke()).wait();
    // conservation: everything recognized went to alice + bob + burner; vault keeps nothing
    expect(await vault.totalRevenue()).to.eq(r1 + r2 + r3);
    expect((await vault.totalClaimed()) + (await vault.totalBurnForwarded())).to.eq(r1 + r2 + r3);
    expect(await ethers.provider.getBalance(vault.target)).to.eq(0n);
    expect(await vault.accountedQuote()).to.eq(0n);
    await expect(vault.connect(s.alice).onNftTransfer(s.alice.address)).to.be.revertedWithCustomError(vault, "OnlyNft");
  });

  it("poke survives a reverting dispatch; a burner that rejects BNB keeps funds in the vault (upgrade path)", async () => {
    const s = await deploy();
    await mintN(s, s.alice.address, 1);
    const { vault, proc } = await wireVault(s, 1);
    await (await proc.setRevert(true)).wait();
    await (await s.owner.sendTransaction({ to: vault.target, value: 300n })).wait();
    await expect(vault.poke()).to.emit(vault, "DispatchFailed");
    const rej: any = await (await ethers.getContractFactory("MockSubRejecter")).deploy();
    const impl3: any = await (await ethers.getContractFactory("SubmaniaVault")).deploy(s.nft.target, s.factory.target, rej.target);
    await (await s.factory.connect(s.guardian).upgradeVaultImplementation(impl3.target)).wait();
    await (await s.owner.sendTransaction({ to: vault.target, value: 300n })).wait();
    await expect(vault.poke()).to.emit(vault, "BurnForwardFailed").withArgs(100n);
    expect(await vault.burnAccrued()).to.eq(100n);
    expect(await vault.accountedQuote()).to.eq(100n + 400n);
    expect(await vault.owed(s.alice.address)).to.eq(0n); // state survived the upgrade
    expect(await vault.nftAccrued()).to.eq(400n);
  });

  it("NFT hook: a reverting or gas-burning vault never blocks the transfer; starving the hook reverts", async () => {
    const s = await deploy();
    await mintN(s, s.alice.address, 1);
    const hv: any = await (await ethers.getContractFactory("MockSubHookVault")).deploy();
    await (await s.nft.connect(s.gate).markLaunchUsed(1)).wait();
    await (await s.nft.connect(s.gate).setLaunch(1, s.other.address, hv.target)).wait();
    await (await s.nft.connect(s.alice).transferFrom(s.alice.address, s.bob.address, 1)).wait();
    expect(await hv.lastFrom()).to.eq(s.alice.address);
    await (await hv.setMode(1)).wait();
    await expect(s.nft.connect(s.bob).transferFrom(s.bob.address, s.carol.address, 1)).to.emit(s.nft, "VaultHookFailed");
    await (await hv.setMode(2)).wait();
    const rc = await (await s.nft.connect(s.carol).transferFrom(s.carol.address, s.alice.address, 1, { gasLimit: 500_000 })).wait();
    expect(await s.nft.ownerOf(1)).to.eq(s.alice.address);
    expect(rc.gasUsed).to.be.lt(250_000n); // hook capped at HOOK_GAS
    await (await hv.setMode(0)).wait();
    await expect(s.nft.connect(s.alice).transferFrom(s.alice.address, s.bob.address, 1, { gasLimit: 90_000 })).to.be.reverted; // starved
    expect(await s.nft.ownerOf(1)).to.eq(s.alice.address);
  });
});

describe("Submania local — market", () => {
  async function mk(s: any) {
    const m: any = await (await ethers.getContractFactory("SubmaniaMarket")).deploy(s.nft.target, s.feeW.address, s.owner.address);
    return m;
  }

  it("list / buy pays seller, pokes vault so pre-sale tax goes to the SELLER, buyer earns after", async () => {
    const s = await deploy();
    await mintN(s, s.alice.address, 1);
    const { vault, proc } = await wireVault(s, 1);
    const m = await mk(s);
    await expect(m.connect(s.alice).list(1, E("1"))).to.be.revertedWithCustomError(m, "NotApproved");
    await (await s.nft.connect(s.alice).approve(m.target, 1)).wait();
    await expect(m.connect(s.bob).list(1, E("1"))).to.be.revertedWithCustomError(m, "NotOwner");
    await expect(m.connect(s.alice).list(1, 0)).to.be.revertedWithCustomError(m, "ZeroPrice");
    await (await m.connect(s.alice).list(1, E("1"))).wait();
    await (await s.owner.sendTransaction({ to: proc.target, value: 900n })).wait(); // undispatched tax at sale time
    await expect(m.connect(s.bob).buy(1, { value: E("0.9") })).to.be.revertedWithCustomError(m, "WrongPrice");
    await expect(m.connect(s.alice).buy(1, { value: E("1") })).to.be.revertedWithCustomError(m, "SelfBuy");
    const a0 = await ethers.provider.getBalance(s.alice.address);
    await (await m.connect(s.bob).buy(1, { value: E("1") })).wait();
    expect(await s.nft.ownerOf(1)).to.eq(s.bob.address);
    expect((await ethers.provider.getBalance(s.alice.address)) - a0).to.eq(E("1"));
    expect(await vault.owed(s.alice.address)).to.eq(600n);
    await (await s.owner.sendTransaction({ to: proc.target, value: 300n })).wait();
    await (await vault.poke()).wait();
    expect(await vault.claimable(s.bob.address)).to.eq(200n);
    await expect(m.connect(s.carol).buy(1, { value: E("1") })).to.be.revertedWithCustomError(m, "NotListed");
  });

  it("stale listings: seller moved NFT; NFT came back (nonce); cancel rules", async () => {
    const s = await deploy();
    await mintN(s, s.alice.address, 2);
    const m = await mk(s);
    await (await s.nft.connect(s.alice).setApprovalForAll(m.target, true)).wait();
    await (await m.connect(s.alice).list(1, E("1"))).wait();
    await expect(m.connect(s.bob).cancel(1)).to.be.revertedWithCustomError(m, "NotAllowed");
    await (await s.nft.connect(s.alice).transferFrom(s.alice.address, s.carol.address, 1)).wait();
    await expect(m.connect(s.bob).buy(1, { value: E("1") })).to.be.revertedWithCustomError(m, "StaleListing");
    await (await s.nft.connect(s.carol).transferFrom(s.carol.address, s.alice.address, 1)).wait(); // back to seller
    expect(await m.isFillable(1)).to.eq(false);
    await expect(m.connect(s.bob).buy(1, { value: E("1") })).to.be.revertedWithCustomError(m, "StaleListing");
    await (await m.connect(s.bob).cancel(1)).wait(); // anyone clears a stale listing
    await (await m.connect(s.alice).list(2, E("2"))).wait();
    await (await m.connect(s.alice).cancel(2)).wait();
    await expect(m.connect(s.bob).buy(2, { value: E("2") })).to.be.revertedWithCustomError(m, "NotListed");
  });

  it("reverting seller → pull payment; fee to fee wallet; fee cap", async () => {
    const s = await deploy();
    const rej: any = await (await ethers.getContractFactory("MockSubRejecter")).deploy();
    await mintN(s, rej.target as string, 1);
    const m = await mk(s);
    await expect(m.setFee(501, s.feeW.address)).to.be.revertedWithCustomError(m, "FeeTooHigh");
    await (await m.setFee(500, s.feeW.address)).wait();
    await (await rej.exec(s.nft.target, s.nft.interface.encodeFunctionData("approve", [m.target, 1]))).wait();
    await (await rej.exec(m.target, m.interface.encodeFunctionData("list", [1, E("1")]))).wait();
    const f0 = await ethers.provider.getBalance(s.feeW.address);
    await expect(m.connect(s.bob).buy(1, { value: E("1") })).to.emit(m, "PayoutDeferred").withArgs(rej.target, E("0.95"));
    expect((await ethers.provider.getBalance(s.feeW.address)) - f0).to.eq(E("0.05"));
    expect(await m.pendingWithdrawals(rej.target)).to.eq(E("0.95"));
    await expect(rej.exec(m.target, m.interface.encodeFunctionData("withdraw"))).to.be.reverted; // still rejects
    await (await rej.setAccept(true)).wait();
    await (await rej.exec(m.target, m.interface.encodeFunctionData("withdraw"))).wait();
    expect(await ethers.provider.getBalance(rej.target)).to.eq(E("0.95"));
    expect(await m.totalPending()).to.eq(0n);
  });

  // [FEE-SNAPSHOT 2026-12-18] owner changes the fee between list and buy → the listing keeps the fee it was listed with
  it("fee snapshot: owner raises the fee after listing → seller still gets the listed terms; new listings use the new fee", async () => {
    const s = await deploy();
    await mintN(s, s.alice.address, 2);
    const m = await mk(s);
    await (await m.setFee(100, s.feeW.address)).wait(); // 1%
    await (await s.nft.connect(s.alice).setApprovalForAll(m.target, true)).wait();
    const rcList = await (await m.connect(s.alice).list(1, E("1"))).wait();
    expect((await m.listings(1)).feeBps).to.eq(100n);
    await (await m.setFee(500, s.feeW.address)).wait(); // raised to the 5% cap after listing
    const a0 = await ethers.provider.getBalance(s.alice.address);
    const f0 = await ethers.provider.getBalance(s.feeW.address);
    const tx = m.connect(s.bob).buy(1, { value: E("1") });
    await expect(tx).to.emit(m, "Sold").withArgs(1, s.alice.address, s.bob.address, E("1"), E("0.01"));
    const rcBuy = await (await tx).wait();
    expect((await ethers.provider.getBalance(s.alice.address)) - a0).to.eq(E("0.99"));
    expect((await ethers.provider.getBalance(s.feeW.address)) - f0).to.eq(E("0.01"));
    await (await m.connect(s.alice).list(2, E("1"))).wait(); // listed after the change → 5%
    expect((await m.listings(2)).feeBps).to.eq(500n);
    await expect(m.connect(s.bob).buy(2, { value: E("1") })).to.emit(m, "Sold").withArgs(2, s.alice.address, s.bob.address, E("1"), E("0.05"));
    console.log(`      FEE_SNAPSHOT_NOTES list gas ${rcList!.gasUsed} · buy gas (no vault) ${rcBuy!.gasUsed}`);
  });
});

// ---------------------------------------------------------------------------------------------------------------- launch permit

const LAUNCH_TYPES = {
  LaunchPermit: [
    { name: "tokenId", type: "uint256" },
    { name: "owner", type: "address" },
    { name: "symbolHash", type: "bytes32" },
    { name: "metaHash", type: "bytes32" },
    { name: "deadline", type: "uint256" },
  ],
};
const h = (x: string) => ethers.keccak256(ethers.toUtf8Bytes(x));
const META = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy"; // 59-char CIDv1, the real shape

/** Full local launch wiring: real NFT/Gate/Factory/Vault + MockSubVaultPortal. Alice owns #1 ("Run Cat") and #2. */
async function deployLaunch() {
  const [owner, signer, alice, bob, carol, guardian, burnerEOA, other] = await ethers.getSigners();
  const nft: any = await (await ethers.getContractFactory("SubmaniaNFT")).deploy("Submania", "SUB", signer.address, owner.address);
  const portal: any = await (await ethers.getContractFactory("MockSubVaultPortal")).deploy();
  const n = await ethers.provider.getTransactionCount(owner.address);
  const predicted = ethers.getCreateAddress({ from: owner.address, nonce: n + 1 });
  const impl: any = await (await ethers.getContractFactory("SubmaniaVault")).deploy(nft.target, predicted, burnerEOA.address);
  const factory: any = await (await ethers.getContractFactory("SubmaniaVaultFactory")).deploy(portal.target, guardian.address, impl.target, owner.address, owner.address);
  expect(factory.target).to.eq(predicted);
  const gate: any = await (await ethers.getContractFactory("SubmaniaGate")).deploy(nft.target, portal.target, factory.target, owner.address);
  await (await factory.setGate(gate.target)).wait();
  await (await nft.setGate(gate.target)).wait();
  await (await nft.addKind("towel", 0)).wait();
  const chainId = (await ethers.provider.getNetwork()).chainId;
  const s: any = { owner, signer, alice, bob, carol, guardian, other, nft, portal, factory, gate, chainId };
  await (await mint(nft, await permit(s, nft, alice.address, 1, "Run Cat", 1))).wait();
  await (await mint(nft, await permit(s, nft, alice.address, 1, "Run Dog", 2))).wait();
  return s;
}
const now = async () => BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
const gateDomain = (s: any, gate = s.gate) => ({ name: "SubmaniaGate", version: "1", chainId: s.chainId, verifyingContract: gate.target as string });
async function launchPermit(s: any, o: { tokenId?: number; owner?: string; symbol?: string; meta?: string; deadline?: bigint; by?: any; domain?: any } = {}) {
  const v = {
    tokenId: BigInt(o.tokenId ?? 1),
    owner: o.owner ?? s.alice.address,
    symbol: o.symbol ?? "RUNCAT",
    meta: o.meta ?? META,
    deadline: o.deadline ?? (await now()) + 900n,
  };
  const sig = await (o.by ?? s.signer).signTypedData(o.domain ?? gateDomain(s), LAUNCH_TYPES, {
    tokenId: v.tokenId, owner: v.owner, symbolHash: h(v.symbol), metaHash: h(v.meta), deadline: v.deadline,
  });
  return { ...v, sig };
}
let saltN = 0;
const freshSalt = () => ethers.id("salt" + saltN++);
const doLaunch = (s: any, p: any, from = s.alice, over: any = {}) =>
  s.gate.connect(from).launch(over.tokenId ?? p.tokenId, over.symbol ?? p.symbol, over.meta ?? p.meta, over.salt ?? freshSalt(), over.deadline ?? p.deadline, over.sig ?? p.sig, over.tx ?? {});
const sizeOf = async (c: any) => ((await ethers.provider.getCode(c.target)).length - 2) / 2;

describe("Submania local — launch permit (server-signed meta)", () => {
  it("valid permit launches; meta reaching Flap = signed meta; Launched carries metaHash; gas + runtime size", async () => {
    const s = await deployLaunch();
    const p = await launchPermit(s);
    expect(await s.gate.launchPermitDigest(p.tokenId, p.owner, p.symbol, p.meta, p.deadline)).to.eq(
      ethers.TypedDataEncoder.hash(gateDomain(s), LAUNCH_TYPES, { tokenId: p.tokenId, owner: p.owner, symbolHash: h(p.symbol), metaHash: h(p.meta), deadline: p.deadline })
    );
    const d = await s.gate.eip712Domain();
    expect([d.name, d.version, d.chainId, d.verifyingContract]).to.deep.eq(["SubmaniaGate", "1", s.chainId, s.gate.target]);
    const tx = await doLaunch(s, p, s.alice, { tx: { value: E("0.01") } });
    const rc = await tx.wait();
    const token = await s.portal.lastToken();
    const vault = await s.factory.vaultOfToken(token);
    await expect(tx).to.emit(s.gate, "Launched").withArgs(1, token, vault, s.alice.address, 1, "Run Cat", "RUNCAT", h(META), E("0.01"));
    expect(await s.portal.lastMeta()).to.eq(META);
    expect(await s.portal.lastSymbol()).to.eq("RUNCAT");
    expect(await s.nft.launchUsed(1)).to.eq(true);
    expect(await s.nft.launchedToken(1)).to.eq(token);
    const t: any = await ethers.getContractAt("MockSubLaunchToken", token);
    expect(await t.balanceOf(s.alice.address)).to.eq(E("10")); // first-buy tokens forwarded
    const size = await sizeOf(s.gate);
    console.log(`      LAUNCH_PERMIT_NOTES gateRuntimeBytes=${size} launchGas(mock portal, 0.01 BNB first buy)=${rc.gasUsed}`);
    expect(size).to.be.lt(24576);
    const rc0 = await (await doLaunch(s, await launchPermit(s, { tokenId: 2, symbol: "RUNDOG" }))).wait();
    console.log(`      LAUNCH_PERMIT_NOTES launchGas(mock portal, no first buy)=${rc0.gasUsed}`);
  });

  it("second launch of the same NFT stays impossible, even with a fresh valid permit (no nonce needed)", async () => {
    const s = await deployLaunch();
    const p = await launchPermit(s);
    await (await doLaunch(s, p)).wait();
    await expect(doLaunch(s, p)).to.be.revertedWithCustomError(s.nft, "AlreadyUsed"); // same permit replayed
    await expect(doLaunch(s, await launchPermit(s, { symbol: "OTHER", meta: META + "x" }))).to.be.revertedWithCustomError(s.nft, "AlreadyUsed");
    expect(await s.portal.launches()).to.eq(1n);
  });

  it("direct call without a valid permit reverts before any state change or Flap call", async () => {
    const s = await deployLaunch();
    const dl = (await now()) + 900n;
    for (const sig of ["0x", "0x" + "11".repeat(65), "0x" + "00".repeat(65), ethers.hexlify(ethers.randomBytes(65))]) {
      await expect(s.gate.connect(s.alice).launch(1, "RUNCAT", META, freshSalt(), dl, sig), sig.slice(0, 12)).to.be.revertedWithCustomError(s.gate, "InvalidSignature");
    }
    const wrongSigner = await launchPermit(s, { by: s.other });
    await expect(doLaunch(s, wrongSigner)).to.be.revertedWithCustomError(s.gate, "InvalidSignature");
    const ownerSigned = await launchPermit(s, { by: s.owner }); // the contract owner is not the signer either
    await expect(doLaunch(s, ownerSigned)).to.be.revertedWithCustomError(s.gate, "InvalidSignature");
    const selfSigned = await launchPermit(s, { by: s.alice }); // NFT holder signing for herself
    await expect(doLaunch(s, selfSigned)).to.be.revertedWithCustomError(s.gate, "InvalidSignature");
    expect(await s.nft.launchUsed(1)).to.eq(false);
    expect(await s.portal.launches()).to.eq(0n);
  });

  it("bound to tokenId / owner / symbol / meta / deadline: any tampering fails", async () => {
    const s = await deployLaunch();
    const p = await launchPermit(s);
    await expect(doLaunch(s, p, s.alice, { meta: META.slice(0, -1) + "a" })).to.be.revertedWithCustomError(s.gate, "InvalidSignature"); // tampered meta (logo)
    await expect(doLaunch(s, p, s.alice, { meta: "" })).to.be.revertedWithCustomError(s.gate, "InvalidSignature");
    await expect(doLaunch(s, p, s.alice, { symbol: "RUNCAX" })).to.be.revertedWithCustomError(s.gate, "InvalidSignature"); // tampered symbol
    await expect(doLaunch(s, p, s.alice, { tokenId: 2 })).to.be.revertedWithCustomError(s.gate, "InvalidSignature"); // other NFT, same owner
    await expect(doLaunch(s, p, s.alice, { deadline: p.deadline + 1n })).to.be.revertedWithCustomError(s.gate, "InvalidSignature"); // extended deadline
    expect(await s.portal.launches()).to.eq(0n);
    await (await doLaunch(s, p)).wait(); // the untouched permit still works
  });

  it("wrong owner: permit for another wallet, or the NFT changed hands after signing", async () => {
    const s = await deployLaunch();
    const forBob = await launchPermit(s, { owner: s.bob.address });
    await expect(doLaunch(s, forBob, s.alice)).to.be.revertedWithCustomError(s.gate, "InvalidSignature"); // alice owns, permit names bob
    await expect(doLaunch(s, forBob, s.bob)).to.be.revertedWithCustomError(s.gate, "NotNftOwner"); // bob does not own
    const forAlice = await launchPermit(s);
    await (await s.nft.connect(s.alice).transferFrom(s.alice.address, s.bob.address, 1)).wait();
    await expect(doLaunch(s, forAlice, s.bob)).to.be.revertedWithCustomError(s.gate, "InvalidSignature"); // new owner cannot use the old owner's permit
    await expect(doLaunch(s, forAlice, s.alice)).to.be.revertedWithCustomError(s.gate, "NotNftOwner");
    await (await doLaunch(s, forBob, s.bob)).wait(); // permit naming the current owner works
  });

  it("expired: deadline is inclusive, one second later reverts PermitExpired", async () => {
    const s = await deployLaunch();
    const t = await now();
    const past = await launchPermit(s, { deadline: t - 1n });
    await expect(doLaunch(s, past)).to.be.revertedWithCustomError(s.gate, "PermitExpired");
    const edge = await launchPermit(s, { deadline: t + 100n });
    await ethers.provider.send("evm_setNextBlockTimestamp", [Number(t + 101n)]);
    await expect(doLaunch(s, edge)).to.be.revertedWithCustomError(s.gate, "PermitExpired");
    const edge2 = await launchPermit(s, { tokenId: 2, deadline: (await now()) + 50n });
    await ethers.provider.send("evm_setNextBlockTimestamp", [Number(edge2.deadline)]);
    await (await doLaunch(s, edge2)).wait(); // block.timestamp == deadline is still valid
  });

  it("domain/type separation: mint signatures never launch, launch signatures never mint, foreign gate / NFT domain rejected", async () => {
    const s = await deployLaunch();
    const dl = (await now()) + 900n;
    // a real MintPermit by the same key (NFT domain), submitted as a launch signature
    const mp = await permit(s, s.nft, s.alice.address, 1, "Neo", 77, dl);
    await expect(s.gate.connect(s.alice).launch(1, "RUNCAT", META, freshSalt(), dl, mp.sig)).to.be.revertedWithCustomError(s.gate, "InvalidSignature");
    // LaunchPermit type under the NFT's domain
    const wrongDomain = await launchPermit(s, { deadline: dl, domain: { name: "SubmaniaNFT", version: "1", chainId: s.chainId, verifyingContract: s.nft.target } });
    await expect(doLaunch(s, wrongDomain)).to.be.revertedWithCustomError(s.gate, "InvalidSignature");
    // LaunchPermit for a different gate address / chain id
    const gate2: any = await (await ethers.getContractFactory("SubmaniaGate")).deploy(s.nft.target, s.portal.target, s.factory.target, s.owner.address);
    await expect(doLaunch(s, await launchPermit(s, { domain: gateDomain(s, gate2) }))).to.be.revertedWithCustomError(s.gate, "InvalidSignature");
    await expect(doLaunch(s, await launchPermit(s, { domain: { ...gateDomain(s), chainId: 56n } }))).to.be.revertedWithCustomError(s.gate, "InvalidSignature");
    // the reverse: a valid LaunchPermit signature submitted to mintWithPermit
    const lp = await launchPermit(s, { deadline: dl });
    await expect(s.nft.mintWithPermit(s.alice.address, 1, "Neo", 77, dl, lp.sig)).to.be.revertedWithCustomError(s.nft, "InvalidSignature");
    // and a MintPermit-shaped payload signed under the GATE domain does not mint either
    const mintUnderGate = await s.signer.signTypedData(gateDomain(s), PERMIT_TYPES, { to: s.alice.address, kind: 1, name: "Neo", nonce: 77, deadline: dl });
    await expect(s.nft.mintWithPermit(s.alice.address, 1, "Neo", 77, dl, mintUnderGate)).to.be.revertedWithCustomError(s.nft, "InvalidSignature");
    expect(await s.nft.nonceUsed(77)).to.eq(false);
    expect(await s.portal.launches()).to.eq(0n);
    await (await mint(s.nft, mp)).wait(); // both originals still valid in their own place
    await (await doLaunch(s, lp)).wait();
  });

  it("signature malleability: high-s twin and 64-byte compact form are rejected", async () => {
    const s = await deployLaunch();
    const p = await launchPermit(s);
    const sig = ethers.Signature.from(p.sig);
    const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    const highS = ethers.concat([sig.r, ethers.toBeHex(N - BigInt(sig.s), 32), ethers.toBeHex(sig.v === 27 ? 28 : 27, 1)]);
    // a real twin: the raw ecrecover precompile (no low-s rule) recovers the signer from it
    const digest = await s.gate.launchPermitDigest(p.tokenId, p.owner, p.symbol, p.meta, p.deadline);
    const raw = await ethers.provider.call({ to: "0x0000000000000000000000000000000000000001", data: ethers.concat([digest, ethers.toBeHex(sig.v === 27 ? 28 : 27, 32), sig.r, ethers.toBeHex(N - BigInt(sig.s), 32)]) });
    expect(ethers.getAddress(ethers.dataSlice(raw, 12))).to.eq(s.signer.address);
    await expect(doLaunch(s, p, s.alice, { sig: highS })).to.be.revertedWithCustomError(s.gate, "InvalidSignature");
    await expect(doLaunch(s, p, s.alice, { sig: sig.compactSerialized })).to.be.revertedWithCustomError(s.gate, "InvalidSignature");
    await expect(doLaunch(s, p, s.alice, { sig: p.sig + "00" })).to.be.revertedWithCustomError(s.gate, "InvalidSignature");
    await (await doLaunch(s, p)).wait();
  });

  it("signer rotation on the NFT kills outstanding launch permits; the new key works; pause still applies", async () => {
    const s = await deployLaunch();
    const old = await launchPermit(s);
    await (await s.nft.setMintSigner(s.other.address)).wait();
    await expect(doLaunch(s, old)).to.be.revertedWithCustomError(s.gate, "InvalidSignature");
    const fresh = await launchPermit(s, { by: s.other });
    await (await s.gate.pause()).wait();
    await expect(doLaunch(s, fresh)).to.be.revertedWithCustomError(s.gate, "EnforcedPause");
    await (await s.gate.unpause()).wait();
    await (await doLaunch(s, fresh)).wait();
  });
});
