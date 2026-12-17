/**
 * Submania — full life on a BSC MAINNET FORK against the real Flap Portal / VaultPortal / PancakeSwap V2.
 * Nothing is sent to a real chain.
 *
 *   FLAP_FORK=mainnet FORK_CHAIN_ID=56 FORK_RPC_URL=<rpc> npx hardhat test test/flap-nft/SubmaniaFork.bsc.test.ts
 *
 * Prints `SUBMANIA_NOTES {...}` at the end: every number in the report / CONTRACT.md FLAP-NFT-1 comes from it.
 */
import { expect } from "chai";
import { ethers, network } from "hardhat";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { keccak_256 } = require("@noble/hashes/sha3");

const E = (x: string) => ethers.parseEther(x);
const DEAD = "0x000000000000000000000000000000000000dEaD";
const DAY = 86400;
const M = {
  portal: "0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0",
  vaultPortal: "0x90497450f2a706f1951b5bdda52B4E5d16f34C06",
  taxImpl: "0x024f18294970B5c76c0691b87f138A0317156422",
  guardian: "0x9e27098dcD8844bcc6287a557E0b4D09C86B8a4b",
  v2Router: "0x10ED43C718714eb63d5aA57B78B54704E256024E",
  wbnb: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c",
};
const MAIN_GRADUATED = "0xbD6D61d83cb2B749C140fddd5ea85049b25D7777"; // real Flap tax token, graduated, 3%/3%, BNB quote
const MAIN_CURVE = "0x5b421F13e302435D0c370A4e4FdeC04B22197777"; // real Flap token still on the curve

const NEWTOKEN_TUPLE =
  "(string name,string symbol,string meta,uint8 dexThresh,bytes32 salt,uint8 migratorType,address quoteToken,uint256 quoteAmt,address beneficiary,bytes permitData,bytes32 extensionID,bytes extensionData,uint8 dexId,uint8 lpFeeProfile,uint16 buyTaxRate,uint16 sellTaxRate,uint64 taxDuration,uint64 antiFarmerDuration,uint16 mktBps,uint16 deflationBps,uint16 dividendBps,uint16 lpBps,uint256 minimumShareBalance,address dividendToken,address commissionReceiver,uint8 tokenVersion)";
const VAULT_TUPLE =
  "(string name,string symbol,string meta,uint8 dexThresh,bytes32 salt,uint8 migratorType,address quoteToken,uint256 quoteAmt,bytes permitData,bytes32 extensionID,bytes extensionData,uint8 dexId,uint8 lpFeeProfile,uint16 buyTaxRate,uint16 sellTaxRate,uint64 taxDuration,uint64 antiFarmerDuration,uint16 mktBps,uint16 deflationBps,uint16 dividendBps,uint16 lpBps,uint256 minimumShareBalance,address dividendToken,address commissionReceiver,uint8 tokenVersion,address vaultFactory,bytes vaultData)";
const PORTAL_ABI = [
  "function getTokenV9Safe(address token) view returns ((uint8 status,uint256 reserve,uint256 circulatingSupply,uint256 price,uint8 tokenVersion,uint256 r,uint256 h,uint256 k,uint256 dexSupplyThresh,address quoteTokenAddress,bool nativeToQuoteSwapEnabled,bytes32 extensionID,uint256 buyTaxRate,uint256 sellTaxRate,address pool,uint256 progress,uint8 lpFeeProfile,uint8 dexId,uint16 bondingCurveFeeRate))",
  "function swapExactInput((address inputToken,address outputToken,uint256 inputAmount,uint256 minOutputAmount,bytes permitData) params) payable returns (uint256)",
  `function newTokenV6(${NEWTOKEN_TUPLE} p) payable returns (address)`,
  "error VanityAddressRequirementNotMet(address token)",
  "error TokenAlreadyStaged(address token)",
];
const VP_ABI = [
  `function newTokenV6WithVault(${VAULT_TUPLE} p) payable returns (address)`,
  "function tryGetVault(address taxToken) view returns (bool found, (address vault,address vaultFactory,string description,bool isOfficial,uint8 riskLevel) info)",
];
const TOKEN_ABI = [
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function state() view returns (uint8)",
  "function mainPool() view returns (address)",
  "function taxProcessor() view returns (address)",
  "function buyTaxRate() view returns (uint16)",
  "function sellTaxRate() view returns (uint16)",
  "function liquidationThreshold() view returns (uint256)",
  "function taxExpirationTime() view returns (uint256)",
  "function antiFarmerDuration() view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function transfer(address,uint256) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
];
const PROC_ABI = [
  "function feeConfigV2() view returns ((uint16 marketBps,uint16 deflationBps,uint16 lpBps,uint16 dividendBps,uint16 feeRate,bool isWeth,uint16 commissionBps,address dividendToken))",
  "function marketAddress() view returns (address)",
  "function marketQuoteBalance() view returns (uint256)",
  "function feeQuoteBalance() view returns (uint256)",
  "function dispatch()",
];
const V2R_ABI = [
  "function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256,address[],address,uint256) payable",
  "function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256,uint256,address[],address,uint256)",
];
const PAIR_ABI = [
  "function token0() view returns (address)",
  "function getReserves() view returns (uint112,uint112,uint32)",
  "event Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)",
];

const run = process.env.FLAP_FORK === "mainnet";

(run ? describe : describe.skip)("Submania — BSC mainnet fork (real Flap)", function () {
  this.timeout(3_600_000);
  const notes: Record<string, any> = { gas: {} };
  let s: any;

  // ---- vanity salt (CREATE2 by the Portal of an EIP-1167 clone of the tax impl; suffix 0x7777)
  const initHash = ethers.keccak256(ethers.concat(["0x3d602d80600a3d3981f3363d3d373d3d3d363d73", M.taxImpl, "0x5af43d82803e903d91602b57fd5bf3"]));
  const buf = new Uint8Array(85);
  buf[0] = 0xff;
  buf.set(ethers.getBytes(M.portal), 1);
  buf.set(ethers.getBytes(initHash), 53);
  buf.set(ethers.randomBytes(24), 21);
  const sv = new DataView(buf.buffer, 21, 32);
  let ctr = 0;
  function findSalt(): string {
    for (;;) {
      ctr++;
      sv.setUint32(24, ctr >>> 0);
      sv.setUint32(28, Math.floor(ctr / 2 ** 32));
      const h = keccak_256(buf);
      if (h[30] === 0x77 && h[31] === 0x77) return ethers.hexlify(buf.slice(21, 53));
    }
  }
  const bal = (a: any) => ethers.provider.getBalance(typeof a === "string" ? a : a.target ?? a.address);
  const tok = (a: string) => ethers.getContractAt(TOKEN_ABI, a) as any;
  const dl = async () => BigInt((await ethers.provider.getBlock("latest"))!.timestamp) + 3600n;
  const pct = (part: bigint, whole: bigint) => Number((part * 10_000_000n) / whole) / 100_000; // % with 5 decimals
  const gasOf = async (p: Promise<any>) => (await (await p).wait()).gasUsed as bigint;
  let metaN = 0;
  const meta = () => "bafysubmania" + Date.now() + "x" + metaN++;

  async function permit(to: string, kind: number, name: string, nonce: number) {
    const deadline = (await dl()) + 86400n;
    const sig = await s.signer.signTypedData(
      { name: "SubmaniaNFT", version: "1", chainId: 56n, verifyingContract: s.nft.target },
      { MintPermit: [{ name: "to", type: "address" }, { name: "kind", type: "uint16" }, { name: "name", type: "string" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] },
      { to, kind, name, nonce, deadline }
    );
    return [to, kind, name, nonce, deadline, sig] as const;
  }
  /** Server-side launch permit (FLAP-NFT-1, 2026-12-17): mintSigner's EIP-712 LaunchPermit under the GATE domain. */
  async function lp(tokenId: number, owner: string, symbol: string, metaStr: string) {
    const deadline = (await dl()) + 900n;
    const h = (x: string) => ethers.keccak256(ethers.toUtf8Bytes(x));
    const sig = await s.signer.signTypedData(
      { name: "SubmaniaGate", version: "1", chainId: 56n, verifyingContract: s.gate.target },
      { LaunchPermit: [{ name: "tokenId", type: "uint256" }, { name: "owner", type: "address" }, { name: "symbolHash", type: "bytes32" }, { name: "metaHash", type: "bytes32" }, { name: "deadline", type: "uint256" }] },
      { tokenId, owner, symbolHash: h(symbol), metaHash: h(metaStr), deadline }
    );
    return [deadline, sig] as const;
  }
  /** gate.launch(tokenId, symbol, meta, salt) with a valid permit for `who` */
  async function launchAs(who: any, tokenId: number, symbol: string, metaStr: string, salt: string, opts: any = {}) {
    return s.gate.connect(who).launch(tokenId, symbol, metaStr, salt, ...(await lp(tokenId, who.address, symbol, metaStr)), opts);
  }
  async function curveBuy(who: any, token: string, bnb: bigint) {
    return (await s.portal.connect(who).swapExactInput({ inputToken: ethers.ZeroAddress, outputToken: token, inputAmount: bnb, minOutputAmount: 0, permitData: "0x" }, { value: bnb, gasLimit: 10_000_000 })).wait();
  }
  async function curveSell(who: any, token: string, amt: bigint) {
    await (await (await tok(token)).connect(who).approve(M.portal, amt)).wait();
    return (await s.portal.connect(who).swapExactInput({ inputToken: token, outputToken: ethers.ZeroAddress, inputAmount: amt, minOutputAmount: 0, permitData: "0x" }, { gasLimit: 10_000_000 })).wait();
  }
  async function v2Buy(who: any, token: string, bnb: bigint) {
    return (await s.v2.connect(who).swapExactETHForTokensSupportingFeeOnTransferTokens(0, [M.wbnb, token], who.address, await dl(), { value: bnb, gasLimit: 3_000_000 })).wait();
  }
  async function v2Sell(who: any, token: string, amt: bigint) {
    await (await (await tok(token)).connect(who).approve(M.v2Router, amt)).wait();
    return (await s.v2.connect(who).swapExactTokensForETHSupportingFeeOnTransferTokens(amt, 0, [token, M.wbnb], who.address, await dl(), { gasLimit: 5_000_000 })).wait();
  }
  const vaultAt = (a: string) => ethers.getContractAt("SubmaniaVault", a) as any;

  before(async () => {
    if (!process.env.FORK_RPC_URL) throw new Error("FORK_RPC_URL missing");
    if ((await ethers.provider.getNetwork()).chainId !== 56n) throw new Error("run with FORK_CHAIN_ID=56");
    await network.provider.send("evm_mine", []);
    const [owner, signer, alice, bob, carol, dave, whale, keeper, attacker, feeW] = await ethers.getSigners();
    for (const w of [whale, bob, attacker, owner]) await network.provider.send("hardhat_setBalance", [w.address, "0x" + E("100000").toString(16)]);
    const burner: any = await (await ethers.getContractFactory("SubmaniaBurner")).deploy(M.portal, M.v2Router, keeper.address, owner.address);
    const nft: any = await (await ethers.getContractFactory("SubmaniaNFT")).deploy("Submania", "SUBM", signer.address, owner.address);
    const nonce = await ethers.provider.getTransactionCount(owner.address);
    const predicted = ethers.getCreateAddress({ from: owner.address, nonce: nonce + 1 });
    const impl: any = await (await ethers.getContractFactory("SubmaniaVault")).deploy(nft.target, predicted, burner.target);
    const factory: any = await (await ethers.getContractFactory("SubmaniaVaultFactory")).deploy(M.vaultPortal, M.guardian, impl.target, owner.address, owner.address);
    const gate: any = await (await ethers.getContractFactory("SubmaniaGate")).deploy(nft.target, M.vaultPortal, factory.target, owner.address);
    await (await factory.setGate(gate.target)).wait();
    await (await nft.setGate(gate.target)).wait();
    for (const k of ["monkey", "cat", "dog"]) await (await nft.addKind(k, 0)).wait();
    const market: any = await (await ethers.getContractFactory("SubmaniaMarket")).deploy(nft.target, feeW.address, owner.address);
    const portal: any = await ethers.getContractAt(PORTAL_ABI, M.portal);
    const vp: any = await ethers.getContractAt(VP_ABI, M.vaultPortal);
    const v2: any = await ethers.getContractAt(V2R_ABI, M.v2Router);
    s = { owner, signer, alice, bob, carol, dave, whale, keeper, attacker, feeW, burner, nft, impl, factory, gate, market, portal, vp, v2 };
    notes.block = (await ethers.provider.getBlock("latest"))!.number;
    // runtime sizes (the local network hides EIP-170)
    notes.runtimeBytes = {};
    for (const [k, c] of Object.entries({ nft, impl, factory, gate, market, burner })) notes.runtimeBytes[k] = ((await ethers.provider.getCode((c as any).target)).length - 2) / 2;
    notes.runtimeBytes.limit = 24576;
  });

  after(() => {
    console.log("SUBMANIA_NOTES " + JSON.stringify(notes, (_, v) => (typeof v === "bigint" ? v.toString() : v), 1));
  });

  it("mint by permit on chain 56 (domain = fork chain id + NFT address)", async () => {
    notes.gas.mintName24 = await gasOf(s.nft.connect(s.keeper).mintWithPermit(...(await permit(s.alice.address, 2, "Submania Cat One Twenty4", 1)))); // relayed
    notes.gas.mintName2 = await gasOf(s.nft.mintWithPermit(...(await permit(s.alice.address, 1, "Mo", 2))));
    notes.gas.mintName9 = await gasOf(s.nft.mintWithPermit(...(await permit(s.alice.address, 3, "Rex The 3", 3))));
    await (await s.nft.mintWithPermit(...(await permit(s.bob.address, 1, "Bobby", 4)))).wait();
    expect(Buffer.byteLength("Submania Cat One Twenty4")).to.eq(24);
    expect(await s.nft.balanceOf(s.alice.address)).to.eq(3n);
    expect(await s.nft.nameOf(1)).to.eq("Submania Cat One Twenty4");
    await expect(s.nft.mintWithPermit(...(await permit(s.bob.address, 1, "MO", 5)))).to.be.revertedWithCustomError(s.nft, "NameTaken");
    await expect(s.nft.mintWithPermit(...(await permit(s.alice.address, 1, "Mo", 2)))).to.be.revertedWithCustomError(s.nft, "NonceUsed");
  });

  it("launch guards: non-owner, launch permit (none / tampered meta / mint signature), wrong salt suffix, front-run salt (NFT stays unused), factory rejects non-gate creators", async () => {
    await expect(s.gate.connect(s.bob).launch(1, "AA", meta(), findSalt(), 2n ** 64n, "0x")).to.be.revertedWithCustomError(s.gate, "NotNftOwner");
    // launch permit on chain 56: no permit / a mint signature / a permit for other meta all revert before Flap is called
    const m0 = meta();
    const [d0, sig0] = await lp(1, s.alice.address, "AA", m0);
    await expect(s.gate.connect(s.alice).launch(1, "AA", m0, findSalt(), d0, "0x")).to.be.revertedWithCustomError(s.gate, "InvalidSignature");
    await expect(s.gate.connect(s.alice).launch(1, "AA", meta(), findSalt(), d0, sig0)).to.be.revertedWithCustomError(s.gate, "InvalidSignature"); // tampered meta
    const mintSig = (await permit(s.alice.address, 1, "Neo Fork", 99))[5];
    await expect(s.gate.connect(s.alice).launch(1, "AA", m0, findSalt(), d0, mintSig)).to.be.revertedWithCustomError(s.gate, "InvalidSignature");
    expect(await s.nft.launchUsed(1)).to.eq(false);
    let r: any;
    try { const mm = meta(); await s.gate.connect(s.alice).launch.staticCall(1, "AA", mm, ethers.id("no-vanity"), ...(await lp(1, s.alice.address, "AA", mm))); r = "OK(!)"; } catch (e: any) { r = e?.data ? (s.portal.interface.parseError(e.data)?.name ?? e.data.slice(0, 10)) : String(e.message).slice(0, 80); }
    notes.wrongSalt = r;
    expect(r).to.not.eq("OK(!)");
    expect(await s.nft.launchUsed(1)).to.eq(false);
    // front-run: attacker launches ANY token on the Portal with the victim's salt first
    const salt = findSalt();
    const base = { name: "X", symbol: "X", meta: meta(), dexThresh: 1, salt, migratorType: 1, quoteToken: ethers.ZeroAddress, quoteAmt: 0, beneficiary: s.attacker.address, permitData: "0x", extensionID: ethers.ZeroHash, extensionData: "0x", dexId: 0, lpFeeProfile: 0, buyTaxRate: 100, sellTaxRate: 100, taxDuration: 86400, antiFarmerDuration: 0, mktBps: 10000, deflationBps: 0, dividendBps: 0, lpBps: 0, minimumShareBalance: 0, dividendToken: ethers.ZeroAddress, commissionReceiver: ethers.ZeroAddress, tokenVersion: 6 };
    await (await s.portal.connect(s.attacker).newTokenV6(base, { gasLimit: 15_000_000 })).wait();
    let fr: any;
    try { await (await launchAs(s.alice, 2, "BB", meta(), salt, { gasLimit: 15_000_000 })).wait(); fr = "OK(!)"; } catch (e: any) { fr = "reverted"; }
    notes.frontRunSalt = { victimLaunch: fr, nft2UsedAfter: await s.nft.launchUsed(2) };
    expect(fr).to.eq("reverted");
    expect(await s.nft.launchUsed(2)).to.eq(false);
    // factory: direct call, and a launch through VaultPortal by someone else using OUR factory
    await expect(s.factory.connect(s.attacker).newVault(s.attacker.address, ethers.ZeroAddress, s.gate.target, ethers.AbiCoder.defaultAbiCoder().encode(["uint256"], [1]))).to.be.revertedWithCustomError(s.factory, "OnlyVaultPortal");
    const vbase = { ...base, meta: meta(), salt: findSalt(), buyTaxRate: 200, sellTaxRate: 200, taxDuration: 3153600000, antiFarmerDuration: 31536000, mktBps: 7500, deflationBps: 2500, vaultFactory: s.factory.target, vaultData: ethers.AbiCoder.defaultAbiCoder().encode(["uint256"], [1]) };
    delete (vbase as any).beneficiary;
    let fx: any;
    try { await (await s.vp.connect(s.attacker).newTokenV6WithVault(vbase, { gasLimit: 15_000_000 })).wait(); fx = "OK(!)"; } catch (e: any) { fx = e?.data ? (s.factory.interface.parseError(e.data)?.name ?? e.data.slice(0, 10)) : "reverted(no data)"; }
    notes.foreignCreatorViaVaultPortal = fx;
    // exact Flap bounds used by the gate (staticCall on the Portal plain path, same validation)
    const probe = async (af: number, td: number) => { try { await s.portal.connect(s.attacker).newTokenV6.staticCall({ ...base, meta: meta(), salt: findSalt(), taxDuration: td, antiFarmerDuration: af }, { gasLimit: 15_000_000 }); return "ok"; } catch (e: any) { return e?.data ? e.data.slice(0, 10) : "revert"; } };
    notes.bounds = { af365d: await probe(31536000, 3153600000), af365dPlus1: await probe(31536001, 3153600000), td36500dPlus1: await probe(0, 3153600001) };
    expect(notes.bounds.af365d).to.eq("ok");
    expect(notes.bounds.af365dPlus1).to.not.eq("ok");
    expect(fx).to.not.eq("OK(!)");
  });

  it("launch NFT #1 through the gate with a 0.1 BNB first buy: fixed params land on chain", async () => {
    const a0 = await bal(s.alice.address);
    const metaA = meta();
    const tx = await launchAs(s.alice, 1, "SUB1", metaA, findSalt(), { value: E("0.1"), gasLimit: 15_000_000 });
    const rc = await tx.wait();
    notes.gas.launchWithFirstBuy = rc.gasUsed;
    const ev = rc.logs.map((l: any) => { try { return s.gate.interface.parseLog(l); } catch { return null; } }).find((x: any) => x?.name === "Launched");
    const token = ev.args.token, vault = ev.args.vault;
    s.tokA = token; s.vaultA = await vaultAt(vault);
    const t = await tok(token);
    const procAddr = await t.taxProcessor();
    s.procA = await ethers.getContractAt(PROC_ABI, procAddr);
    const fc = await s.procA.feeConfigV2();
    const [found, info] = await s.vp.tryGetVault(token);
    notes.launchA = {
      token, vault, processor: procAddr, marketAddress: await s.procA.marketAddress(),
      feeConfigV2: fc.toArray().map((x: any) => x.toString()), buyTax: await t.buyTaxRate(), sellTax: await t.sellTaxRate(),
      taxDurationStored: await t.taxExpirationTime(), antiFarmerDuration: await t.antiFarmerDuration(),
      aliceTokens: await t.balanceOf(s.alice.address), gateTokens: await t.balanceOf(s.gate.target), gateBnb: await bal(s.gate.target),
      aliceBnbSpentInclGas: a0 - (await bal(s.alice.address)), tryGetVault: { found, isOfficial: info.isOfficial, riskLevel: Number(info.riskLevel) },
      nftRecorded: { used: await s.nft.launchUsed(1), token: await s.nft.launchedToken(1), vault: await s.nft.vaultOf(1) },
      vaultInit: { taxToken: await s.vaultA.taxToken(), tokenId: await s.vaultA.tokenId(), quote: await s.vaultA.vaultQuoteToken() },
    };
    expect(await s.procA.marketAddress()).to.eq(vault);
    // the Flap token's on-chain name is exactly the NFT's character name; symbol as chosen; event carries kind + name
    expect(await t.name()).to.eq(await s.nft.nameOf(1));
    expect(await t.name()).to.eq("Submania Cat One Twenty4");
    expect(await t.symbol()).to.eq("SUB1");
    expect(ev.args.kind).to.eq(2n);
    expect(ev.args.name).to.eq("Submania Cat One Twenty4");
    expect(ev.args.symbol).to.eq("SUB1");
    expect(ev.args.metaHash).to.eq(ethers.keccak256(ethers.toUtf8Bytes(metaA)));
    notes.launchA.tokenName = await t.name();
    expect(fc.marketBps).to.eq(7500n); expect(fc.deflationBps).to.eq(2500n);
    expect(await t.antiFarmerDuration()).to.eq(31536000n);
    expect(await t.taxExpirationTime()).to.eq(3153600000n);
    expect(await t.balanceOf(s.alice.address)).to.be.gt(0n);
    expect(await t.balanceOf(s.gate.target)).to.eq(0n);
    expect(await bal(s.gate.target)).to.eq(0n);
    await expect(launchAs(s.alice, 1, "AG", meta(), findSalt())).to.be.revertedWithCustomError(s.nft, "AlreadyUsed");
    // the NFT that was front-run can still launch with a fresh salt
    notes.gas.launchNoFirstBuy = await gasOf(launchAs(s.alice, 2, "SUB2", meta(), findSalt(), { gasLimit: 15_000_000 }));
    expect(await s.nft.launchUsed(2)).to.eq(true);
  });

  /** One step of curve/V2 trading + poke, returning the exact split of what reached our side. */
  async function pokeAndSplit(tag: string) {
    const v = s.vaultA;
    const n0 = await v.nftAccrued(), o0 = await v.totalOwed(), b0 = await bal(s.burner), r0 = await v.totalRevenue();
    const rc = await (await v.connect(s.keeper).poke({ gasLimit: 2_000_000 })).wait();
    notes.gas[`poke_${tag}`] = rc.gasUsed;
    const rev = (await v.totalRevenue()) - r0;
    const toNft = (await v.nftAccrued()) - n0 + ((await v.totalOwed()) - o0);
    const toBurner = (await bal(s.burner)) - b0;
    return { rev, toNft, toBurner };
  }

  it("curve phase: trades → poke → split 2/3 : 1/3; NFT transfer mid-stream; sums conserve to the wei", async () => {
    const t = await tok(s.tokA);
    // 1 BNB curve buy
    const fee0 = await s.procA.feeQuoteBalance();
    await curveBuy(s.bob, s.tokA, E("1"));
    const flapCut = (await s.procA.feeQuoteBalance()) - fee0;
    let sp = await pokeAndSplit("curve");
    notes.curveBuy1BNB = { vaultRevenue: sp.rev, toNftOwner: sp.toNft, toBurner: sp.toBurner, flapCut, pctNft: pct(sp.toNft, E("1")), pctBurner: pct(sp.toBurner, E("1")), pctFlap: pct(flapCut, E("1")) };
    expect(sp.toNft + sp.toBurner).to.eq(sp.rev);
    const aliceShare1 = sp.toNft;
    // holder claims live share
    const a0 = await bal(s.alice.address);
    const rcC = await (await s.vaultA.connect(s.alice).claim()).wait();
    notes.gas.claimHolder = rcC.gasUsed;
    expect((await bal(s.alice.address)) - a0 + rcC.gasUsed * rcC.gasPrice).to.eq(aliceShare1);
    // more volume, dispatched, then alice transfers NFT #1 to carol; then more volume
    await curveSell(s.bob, s.tokA, (await t.balanceOf(s.bob.address)) / 2n);
    sp = await pokeAndSplit("curveSell");
    const aliceShare2 = sp.toNft;
    const tr = await (await s.nft.connect(s.alice).transferFrom(s.alice.address, s.carol.address, 1)).wait();
    notes.gas.nftTransferWithHook = tr.gasUsed;
    expect(await s.vaultA.owed(s.alice.address)).to.eq(aliceShare2);
    await curveBuy(s.dave, s.tokA, E("2"));
    sp = await pokeAndSplit("curve2");
    const carolShare = sp.toNft;
    expect(await s.vaultA.claimable(s.carol.address)).to.eq(carolShare);
    expect(await s.vaultA.claimable(s.alice.address)).to.eq(aliceShare2);
    const al0 = await bal(s.alice.address), ca0 = await bal(s.carol.address);
    const r1 = await (await s.vaultA.connect(s.alice).claim()).wait();
    const r2 = await (await s.vaultA.connect(s.carol).claim()).wait();
    expect((await bal(s.alice.address)) - al0 + r1.gasUsed * r1.gasPrice).to.eq(aliceShare2);
    expect((await bal(s.carol.address)) - ca0 + r2.gasUsed * r2.gasPrice).to.eq(carolShare);
    // conservation: every wei recognized = claimed + forwarded to burner; vault holds nothing
    expect((await s.vaultA.totalClaimed()) + (await s.vaultA.totalBurnForwarded())).to.eq(await s.vaultA.totalRevenue());
    expect(await bal(s.vaultA.target)).to.eq(0n);
    expect(await s.vaultA.accountedQuote()).to.eq(0n);
    notes.transferMidStream = { aliceBefore: aliceShare1 + aliceShare2, carolAfter: carolShare, conserved: true };
  });

  it("graduation → V2 trades (tax liquidation) → poke → claim; exact V2 split", async () => {
    let n = 0;
    while (Number((await s.portal.getTokenV9Safe(s.tokA)).status) !== 4 && n < 60) { await curveBuy(s.whale, s.tokA, E("3")); n++; }
    expect(Number((await s.portal.getTokenV9Safe(s.tokA)).status)).to.eq(4);
    const t = await tok(s.tokA);
    await pokeAndSplit("afterGraduation");
    const pair: any = await ethers.getContractAt(PAIR_ABI, await t.mainPool());
    notes.graduationA = { buys: n, state: Number(await t.state()), taxExpiration: await t.taxExpirationTime(), pair: pair.target };
    const thr = await t.liquidationThreshold();
    let vol = 0n;
    for (let i = 0; i < 30 && (await t.balanceOf(s.tokA)) < thr; i++) { await v2Buy(s.bob, s.tokA, E("2")); vol += E("2"); }
    const held = await t.balanceOf(s.tokA);
    const fee0 = await s.procA.feeQuoteBalance();
    const sellAmt = (await t.balanceOf(s.bob.address)) / 4n;
    const rcS = await v2Sell(s.bob, s.tokA, sellAmt);
    const flapCut = (await s.procA.feeQuoteBalance()) - fee0;
    const t0 = (await pair.token0()).toLowerCase();
    const swaps = rcS.logs.filter((l: any) => l.address.toLowerCase() === (pair.target as string).toLowerCase()).map((l: any) => pair.interface.parseLog(l)).filter((x: any) => x?.name === "Swap");
    const liqWbnb: bigint = t0 === M.wbnb.toLowerCase() ? swaps[0].args.amount0Out : swaps[0].args.amount1Out;
    const deadTransfers = rcS.logs.filter((l: any) => l.address.toLowerCase() === s.tokA.toLowerCase()).map((l: any) => t.interface.parseLog(l)).filter((x: any) => x?.name === "Transfer" && x.args.to === DEAD);
    const sp = await pokeAndSplit("v2");
    // per unit of the TAXED volume that produced `held` tax tokens: tax = 2% of tokens; value ≈ liqWbnb (swap-back price)
    notes.v2Phase = {
      buyVolumeBnb: vol, taxTokensLiquidated: held, liquidationWbnbOut: liqWbnb, flapCut, deflationTokensToDead: deadTransfers.map((x: any) => x.args.value),
      vaultRevenue: sp.rev, toNftOwner: sp.toNft, toBurner: sp.toBurner,
      shareOfLiquidation: { nft: pct(sp.toNft, liqWbnb), burner: pct(sp.toBurner, liqWbnb), flap: pct(flapCut, liqWbnb) },
    };
    expect(sp.toNft + sp.toBurner).to.eq(sp.rev);
    const due = await s.vaultA.claimable(s.carol.address); // includes the graduation-phase share
    expect(due).to.be.gte(sp.toNft);
    const c0 = await bal(s.carol.address);
    const rc = await (await s.vaultA.connect(s.carol).claim()).wait();
    expect((await bal(s.carol.address)) - c0 + rc.gasUsed * rc.gasPrice).to.eq(due);
    expect((await s.vaultA.totalClaimed()) + (await s.vaultA.totalBurnForwarded())).to.eq(await s.vaultA.totalRevenue());
  });

  it("market on fork: list → V2 tax pending in Flap → buy pokes → pre-sale revenue credited to SELLER", async () => {
    const t = await tok(s.tokA);
    await (await s.nft.connect(s.carol).approve(s.market.target, 1)).wait();
    await (await s.market.connect(s.carol).list(1, E("3"))).wait();
    const thr = await t.liquidationThreshold();
    for (let i = 0; i < 30 && (await t.balanceOf(s.tokA)) < thr; i++) await v2Buy(s.bob, s.tokA, E("2"));
    await v2Sell(s.bob, s.tokA, (await t.balanceOf(s.bob.address)) / 4n); // liquidates → BNB waits in the processor
    const pending = await s.procA.marketQuoteBalance();
    expect(pending).to.be.gt(0n);
    const owedC0 = await s.vaultA.owed(s.carol.address);
    const c0 = await bal(s.carol.address);
    const rc = await (await s.market.connect(s.dave).buy(1, { value: E("3"), gasLimit: 3_000_000 })).wait();
    notes.gas.marketBuyWithPoke = rc.gasUsed;
    expect(await s.nft.ownerOf(1)).to.eq(s.dave.address);
    expect((await bal(s.carol.address)) - c0).to.eq(E("3"));
    const credited = (await s.vaultA.owed(s.carol.address)) - owedC0;
    notes.marketSale = { processorPendingBeforeBuy: pending, creditedToSeller: credited };
    expect(credited).to.be.gt(0n);
    expect(await s.vaultA.nftAccrued()).to.eq(0n); // buyer starts from zero
  });

  it("burner: setMainToken rules; buyback on GRADUATED main (cap = 0.25% of WBNB reserve) and rate limit", async () => {
    await expect(s.burner.connect(s.keeper).buybackBurn()).to.be.revertedWithCustomError(s.burner, "MainTokenNotSet");
    await expect(s.burner.setMainToken(M.wbnb)).to.be.reverted; // not a Flap token
    await expect(s.burner.setParams(10, 100, E("0.05"))).to.be.revertedWithCustomError(s.burner, "OutOfBounds");
    await expect(s.burner.setParams(60, 201, E("0.05"))).to.be.revertedWithCustomError(s.burner, "OutOfBounds");
    await (await s.burner.setMainToken(MAIN_GRADUATED)).wait();
    await expect(s.burner.setMainToken(MAIN_CURVE)).to.be.revertedWithCustomError(s.burner, "MainTokenAlreadySet");
    await (await s.owner.sendTransaction({ to: s.burner.target, value: E("50") })).wait(); // make the cap bind
    const main = await tok(MAIN_GRADUATED);
    const pair: any = await ethers.getContractAt(PAIR_ABI, await main.mainPool());
    const [r0, r1] = await pair.getReserves();
    const wres = (await pair.token0()).toLowerCase() === M.wbnb.toLowerCase() ? r0 : r1;
    const [spend] = await s.burner.nextSpend();
    expect(await s.burner.capBps()).to.eq(25n);
    expect(await s.burner.minInterval()).to.eq(3600n);
    expect(spend).to.eq((wres * 25n) / 10000n);
    const d0 = await main.balanceOf(DEAD);
    const rc = await (await s.burner.connect(s.keeper).buybackBurn({ gasLimit: 3_000_000 })).wait();
    notes.gas.buybackBurnV2 = rc.gasUsed;
    const burned = (await main.balanceOf(DEAD)) - d0;
    notes.burnerGraduated = { wbnbReserve: wres, spend, burned };
    expect(burned).to.be.gt(0n);
    await expect(s.burner.connect(s.keeper).buybackBurn()).to.be.revertedWithCustomError(s.burner, "TooSoon");
    await network.provider.send("evm_increaseTime", [3000]);
    await network.provider.send("evm_mine", []);
    await expect(s.burner.connect(s.keeper).buybackBurn()).to.be.revertedWithCustomError(s.burner, "TooSoon"); // < 1 h
  });

  it("burner: buyback on a CURVE-stage main (Portal buy → dead), cap 0.05 BNB", async () => {
    const b2: any = await (await ethers.getContractFactory("SubmaniaBurner")).deploy(M.portal, M.v2Router, s.keeper.address, s.owner.address);
    await (await b2.setMainToken(MAIN_CURVE)).wait();
    await (await s.owner.sendTransaction({ to: b2.target, value: E("1") })).wait();
    const main = await tok(MAIN_CURVE);
    const d0 = await main.balanceOf(DEAD);
    const rc = await (await b2.connect(s.keeper).buybackBurn({ gasLimit: 3_000_000 })).wait();
    notes.gas.buybackBurnCurve = rc.gasUsed;
    const ev = rc.logs.map((l: any) => { try { return b2.interface.parseLog(l); } catch { return null; } }).find((x: any) => x?.name === "BuybackBurn");
    expect(ev.args.bnbSpent).to.eq(E("0.05"));
    expect(ev.args.viaCurve).to.eq(true);
    expect((await main.balanceOf(DEAD)) - d0).to.eq(ev.args.tokensBurned);
    notes.burnerCurve = { spent: ev.args.bnbSpent, burned: ev.args.tokensBurned, curveState: Number(await main.state()) };
    s.burnerCurve = b2;
  });

  // ---------------------------------------------------------------- sandwich
  async function setupBurnerFor(main: string, fund: bigint) {
    const b: any = await (await ethers.getContractFactory("SubmaniaBurner")).deploy(M.portal, M.v2Router, s.keeper.address, s.owner.address);
    await (await b.setMainToken(main)).wait(); // defaults: 25 bps / 3600 s / keeper
    await (await s.owner.sendTransaction({ to: b.target, value: fund })).wait();
    return b;
  }
  async function wres(main: string) {
    const t = await tok(main);
    const pair: any = await ethers.getContractAt(PAIR_ABI, await t.mainPool());
    const [r0, r1] = await pair.getReserves();
    return (await pair.token0()).toLowerCase() === M.wbnb.toLowerCase() ? r0 : r1;
  }
  /** attacker P&L (gross, BNB, excl. gas) for: buy A → [k burner calls, `gap` s apart] → sell all. Same block if k=1 && sameBlock. */
  async function sandwich(main: string, A: bigint, k: number, sameBlock: boolean, curve = false, withBurner = true) {
    const snap = await network.provider.send("evm_snapshot", []);
    const sw: any = await (await ethers.getContractFactory("MockSubSandwicher")).connect(s.attacker).deploy();
    const b = await setupBurnerFor(main, E("500"));
    let burnerReverted = false;
    const x0 = curve ? 0n : await wres(main);
    const a0 = await bal(s.attacker.address);
    const fees = (p: number) => ({ maxFeePerGas: ethers.parseUnits("200", "gwei"), maxPriorityFeePerGas: ethers.parseUnits(String(p), "gwei") });
    let gasPaid = 0n;
    const spentBy: bigint[] = [];
    const add = (rc: any) => { if (rc.from.toLowerCase() === s.attacker.address.toLowerCase()) gasPaid += rc.gasUsed * rc.gasPrice; };
    if (sameBlock) {
      await network.provider.send("evm_setAutomine", [false]);
      const t1 = await (curve ? sw.connect(s.attacker).buyCurve(M.portal, main, { value: A, gasLimit: 3_000_000, ...fees(30) }) : sw.connect(s.attacker).buyV2(M.v2Router, main, { value: A, gasLimit: 3_000_000, ...fees(30) }));
      const t2 = withBurner ? await b.connect(s.keeper).buybackBurn({ gasLimit: 3_000_000, ...fees(20) }) : null;
      const t3 = await (curve ? sw.connect(s.attacker).sellAllCurve(M.portal, main, { gasLimit: 5_000_000, ...fees(10) }) : sw.connect(s.attacker).sellAllV2(M.v2Router, main, { gasLimit: 5_000_000, ...fees(10) }));
      await network.provider.send("evm_mine", []);
      await network.provider.send("evm_setAutomine", [true]);
      const r1 = await t1.wait(), r3 = await t3.wait();
      let r2: any = null;
      if (t2) { try { r2 = await t2.wait(); } catch { burnerReverted = true; } }
      add(r1); add(r3);
      if (r2) {
        expect(r1.blockNumber).to.eq(r2.blockNumber);
        expect(r1.index < r2.index && r2.index < r3.index).to.eq(true); // order buy → burner → sell
        spentBy.push((await b.totalSpent()));
      }
    } else {
      add(await (await (curve ? sw.connect(s.attacker).buyCurve(M.portal, main, { value: A, gasLimit: 3_000_000 }) : sw.connect(s.attacker).buyV2(M.v2Router, main, { value: A, gasLimit: 3_000_000 }))).wait());
      for (let i = 0; i < k; i++) {
        if (withBurner) await (await b.connect(s.keeper).buybackBurn({ gasLimit: 3_000_000 })).wait();
        await network.provider.send("evm_increaseTime", [3601]);
        await network.provider.send("evm_mine", []);
      }
      spentBy.push(await b.totalSpent());
      add(await (await (curve ? sw.connect(s.attacker).sellAllCurve(M.portal, main, { gasLimit: 5_000_000 }) : sw.connect(s.attacker).sellAllV2(M.v2Router, main, { gasLimit: 5_000_000 }))).wait());
    }
    const pnl = (await bal(s.attacker.address)) - a0 + gasPaid; // gross (gas added back)
    await network.provider.send("evm_revert", [snap]);
    return { A, k, sameBlock, burnerReverted, wbnbReserve: x0, burnerSpent: spentBy[0] ?? 0n, pnlGross: pnl, pnlPctOfA: pct(pnl < 0n ? -pnl : pnl, A) * (pnl < 0n ? -1 : 1) };
  }

  it("sandwich: one block (automine off) and over consecutive intervals — graduated 2%-tax token (our own A) and 3%-tax stand-in", async () => {
    const out: any = {};
    for (const [label, main] of [["ourTokenA_2pct", s.tokA], ["standIn_3pct", MAIN_GRADUATED]] as const) {
      const X = await wres(main);
      out[label] = { wbnbReserve: X, oneBlock: [] as any[], baselineNoBurner: [] as any[], multiInterval: [] as any[] };
      for (const f of [10n, 50n, 200n, 1000n, 10000n]) { // attacker size as % of reserve / 100
        const A = (X * f) / 100n;
        const r = await sandwich(main, A, 1, true);
        expect(r.burnerReverted, "same-block guard").to.eq(true); // front-run in the same block → PoolMovedThisBlock
        out[label].oneBlock.push(r);
        out[label].baselineNoBurner.push(await sandwich(main, A, 1, true, false, false));
      }
      // hold across k keeper calls at the defaults (25 bps / 1 h): attacker sizes 0.1X, 0.5X, 2X
      for (const f of [10n, 50n, 200n]) for (const k of [5, 10, 24]) out[label].multiInterval.push(await sandwich(main, (X * f) / 100n, k, false));
    }
    notes.sandwich = out;
  });

  it("burner keeper by default: non-zero keeper required, only keeper, rotation, anyone after 1 day of inactivity", async () => {
    const F = await ethers.getContractFactory("SubmaniaBurner");
    await expect(F.deploy(M.portal, M.v2Router, ethers.ZeroAddress, s.owner.address)).to.be.revertedWithCustomError(F, "ZeroAddress");
    const b = await setupBurnerFor(MAIN_GRADUATED, E("5"));
    expect(await b.keeper()).to.eq(s.keeper.address);
    await expect(b.setKeeper(ethers.ZeroAddress)).to.be.revertedWithCustomError(b, "ZeroAddress");
    await expect(b.connect(s.attacker).setKeeper(s.attacker.address)).to.be.revertedWithCustomError(b, "OwnableUnauthorizedAccount");
    await expect(b.connect(s.attacker).buybackBurn()).to.be.revertedWithCustomError(b, "OnlyKeeper"); // fresh burner: no free-for-all
    await (await b.connect(s.keeper).buybackBurn({ gasLimit: 3_000_000 })).wait();
    await network.provider.send("evm_increaseTime", [7200]);
    await network.provider.send("evm_mine", []);
    await expect(b.connect(s.attacker).buybackBurn()).to.be.revertedWithCustomError(b, "OnlyKeeper");
    await network.provider.send("evm_increaseTime", [86400]);
    await network.provider.send("evm_mine", []);
    await (await b.connect(s.attacker).buybackBurn({ gasLimit: 3_000_000 })).wait(); // keeper silent > 1 day
    await expect(b.setKeeper(s.dave.address)).to.emit(b, "KeeperSet").withArgs(s.dave.address); // rotation restarts the clock
    await network.provider.send("evm_increaseTime", [3700]);
    await network.provider.send("evm_mine", []);
    await expect(b.connect(s.keeper).buybackBurn()).to.be.revertedWithCustomError(b, "OnlyKeeper"); // old keeper out
    await (await b.connect(s.dave).buybackBurn({ gasLimit: 3_000_000 })).wait();
  });

  it("sandwich on the curve path (0.05 BNB cap)", async () => {
    notes.sandwichCurve = [];
    for (const A of [E("0.5"), E("2"), E("5")]) {
      notes.sandwichCurve.push(await sandwich(MAIN_CURVE, A, 1, true, true));
      notes.sandwichCurve.push(await sandwich(MAIN_CURVE, A, 1, true, true, false));
    }
  });
});
