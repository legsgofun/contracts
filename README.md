# Legsgo contracts

Smart contracts behind [legsgo.fun](https://legsgo.fun) on BNB Smart Chain (BSC).

The contract names use the project's working name, `Submania`. The deployed NFT collection is named
`Legsgo` (symbol `LEGSGO`).

## What the system does

- **Character NFT** (`SubmaniaNFT`). ERC-721 with unlimited supply. Each NFT is a character of a `kind` with a name
  chosen by the minter. Names are 2 to 24 bytes of `A-Z a-z 0-9` with single inner spaces, unique on chain
  case- and space-insensitively ("Run Cat" = "runcat"), and never reusable. Minting is free apart from gas but needs an
  EIP-712 `MintPermit` signed by `mintSigner`, an off-chain server key.
- **One token per NFT** (`SubmaniaGate`). The NFT holder launches exactly one [flap.sh](https://flap.sh) tax token for
  their NFT. The token's name is the NFT's character name; the holder picks only the symbol (2 to 10 characters,
  `A-Z 0-9`). Launch parameters are fixed in code: 2% buy tax and 2% sell tax, 75% of flap's tax-processor share to the
  token's vault and 25% to deflation, no dividend, no LP share, BNB quote, PancakeSwap V2 migrator, tax duration
  3,153,600,000 s, anti-farmer duration 31,536,000 s. Every launch needs an EIP-712 `LaunchPermit` signed by the same
  `mintSigner` key over `(tokenId, owner, keccak256(symbol), keccak256(meta), deadline)`. `meta` carries the token logo,
  so the server decides which logo a token can launch with.
- **Per-token vault** (`SubmaniaVault`, deployed by `SubmaniaVaultFactory` as an OpenZeppelin `BeaconProxy`). It is the
  token's flap "Funds Recipient". Every BNB it receives is split once: two thirds to whoever holds the NFT at that
  moment (claimable with `claim()` / `claimTo()`), the rest to the burner. When the NFT changes hands, the amount
  accrued so far stays with the previous holder. The vault has no admin functions.
- **Burner** (`SubmaniaBurner`, one for the whole system). Spends the BNB it receives on buying the main coin and
  sending it to `0x000000000000000000000000000000000000dEaD`. The main coin is set once by the owner. Spend per call is
  capped (graduated: `capBps` of the PancakeSwap V2 pair's WBNB reserve, default 25 bps, max 200; on the flap curve:
  `curveCap`, default 0.05 BNB), calls are rate limited (`minInterval`, default 3600 s), a call reverts if the pair's
  reserves already moved in the same block, and only the `keeper` may call unless nobody has bought back for one day.
- **NFT market** (`SubmaniaMarket`). Fixed-price BNB listings; the seller keeps the NFT until it sells. A purchase first
  calls the vault's `poke()`, so tax that is still pending is credited to the seller. Fee defaults to 0 bps, capped at
  500 bps; each listing keeps the fee that was in force when it was listed.

Tax flow for one launched token, measured on a BSC mainnet fork with the real flap contracts (flap keeps 10% of the
tax for itself): of every 2% tax, 0.20% goes to flap, 0.45% to flap's deflation, 1.35% to the vault; of that, 0.90% is
for the NFT holder and 0.45% for the burner.

## Deployed contracts (BSC mainnet, chain id 56)

First deployed on 2026-12-17; the vault implementation and the market were replaced on 2026-12-18 (see
[Changes since first deployment](#changes-since-first-deployment-2026-12-18)). Full record, constructor arguments and
transaction hashes: [`deployments/56.json`](deployments/56.json).

Current:

| Contract | Address | Deployed |
|---|---|---|
| `SubmaniaNFT` (Legsgo, LEGSGO) | `0xca1f52673Bda478E062383187a0221E13F1eDC2c` | 2026-12-17 |
| `SubmaniaGate` | `0x3EdB9eC9d2F3aF8c9AcEcCAd24C432aB04377aF9` | 2026-12-17 |
| `SubmaniaVaultFactory` | `0x42738c742898445B57024F994b6c4eFb9efD46D3` | 2026-12-17 |
| `SubmaniaVault` (implementation behind the beacon) | `0x06c290BA8de63E53C80819D0eD5B36D30E8C65f3` | 2026-12-18 |
| `SubmaniaBurner` | `0xd80528320F8D3eada1ef7D708ECB4A101da9DFa4` | 2026-12-17 |
| `SubmaniaMarket` | `0xf735d604F6B0B08882c6C849e3273C98C0dBA5E4` | 2026-12-18 |

Superseded (still on chain, no longer used by the system):

| Contract | Address | Superseded | Replaced by | How |
|---|---|---|---|---|
| `SubmaniaVault` (implementation) | `0x9Cce5B51df354c4e61B62Dc08b4bd9Ec03267D09` | 2026-12-18 | `0x06c290BA8de63E53C80819D0eD5B36D30E8C65f3` | beacon upgraded by `SubmaniaVaultFactory.upgradeVaultImplementation`, tx `0xe60bf4dac060eb933c257b45b9b26cf4ce68d7fc2525f5012dbf10a993b8a407` |
| `SubmaniaMarket` | `0x69d744290f7a6D39A7631225829a4dd81329057d` | 2026-12-18 | `0xf735d604F6B0B08882c6C849e3273C98C0dBA5E4` | new deployment; the old market has no kill switch and stays callable, but no NFT had been minted, so it never held a listing |

Their sources are kept for reading in [`history/2026-12-17/`](history/2026-12-17/).

External contracts used:

| | Address |
|---|---|
| flap Portal | `0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0` |
| flap VaultPortal | `0x90497450f2a706f1951b5bdda52B4E5d16f34C06` |
| flap Guardian | `0x9e27098dcD8844bcc6287a557E0b4D09C86B8a4b` |
| PancakeSwap V2 router | `0x10ED43C718714eb63d5aA57B78B54704E256024E` |

## Status

- Not audited.
- `mintSigner` is a separate server key, `0xfcAFB766384C59743599Cd6cc8665CB2C3ABf6F6` (set on 2026-12-18, tx
  `0xcad99ca97582a2312b61e4fa45eacbaa3cb33b8ca9c563f73eb35b22ca9ff435`).
- All owner roles, the burner `keeper`, the factory `upgradeAdmin` and the market fee wallet are still held by the
  deployer address `0xAd762e0591f7067d7A32DA179D169815ec6403E4`. They will be rotated.
- The burner's main coin is not set yet (`mainToken` is `0x0`); until it is, the burner only accumulates BNB.
- Vault upgrades are not locked.
- Source code: see [Source verification](#source-verification).

## Changes since first deployment (2026-12-18)

Two contracts were replaced. Nothing else changed: the NFT, gate, vault factory and burner keep their addresses and
code. No NFT had been minted at the time, so no vault, listing or balance was affected.

**`SubmaniaVault`: the NFT transfer hook no longer syncs the balance.** The NFT calls `onNftTransfer(from)` on every
transfer of an NFT that has a vault, with a fixed gas budget of 100,000 and under `try/catch`, so a failing vault can
never block the NFT. If the hook ran out of gas, the transfer would still go through and the previous holder's share
would stay in the vault for the new holder. The old hook started with `_sync()`, whose cost anyone could raise by
force-sending 1 wei to the vault (`selfdestruct`) just before a transfer; the measured worst case was 95,855 of the
100,000 budget. The hook now only moves the accrued share to the previous holder. Every real revenue path enters
through `receive()`, which syncs; a balance that is still unsynced at transfer time can only come from a forced send
and is credited at the next sync to whoever holds the NFT then. Measured worst case after the change: 59,259 gas
(`test/flap-nft/SubmaniaHookGas.test.ts`). Deployed as a new implementation and switched to through the factory's
beacon; all vaults use it.

**`SubmaniaMarket`: a listing keeps its fee.** Before, `buy` charged the fee in force at the time of the sale, so a
fee raised by the owner after listing would cut the seller's proceeds. A listing now stores `feeBps` when it is
created and `buy` charges that value. The new field is appended to the `Listing` struct, so the first three outputs of
`listings(tokenId)` are unchanged. The market is not upgradeable, so it was deployed again.

## Source verification

Every address, current and superseded, is verified on [Sourcify](https://sourcify.dev) with an exact match of both
the creation and the runtime bytecode (checked on 2026-12-18), using the compiler inputs in [`verify/`](verify/):

| Contract | Address | Sourcify | BscScan |
|---|---|---|---|
| `SubmaniaNFT` | `0xca1f52673Bda478E062383187a0221E13F1eDC2c` | [exact match](https://repo.sourcify.dev/56/0xca1f52673Bda478E062383187a0221E13F1eDC2c) | verified |
| `SubmaniaGate` | `0x3EdB9eC9d2F3aF8c9AcEcCAd24C432aB04377aF9` | [exact match](https://repo.sourcify.dev/56/0x3EdB9eC9d2F3aF8c9AcEcCAd24C432aB04377aF9) | verified |
| `SubmaniaVaultFactory` | `0x42738c742898445B57024F994b6c4eFb9efD46D3` | [exact match](https://repo.sourcify.dev/56/0x42738c742898445B57024F994b6c4eFb9efD46D3) | verified |
| `SubmaniaVault` (implementation) | `0x06c290BA8de63E53C80819D0eD5B36D30E8C65f3` | [exact match](https://repo.sourcify.dev/56/0x06c290BA8de63E53C80819D0eD5B36D30E8C65f3) | verified |
| `SubmaniaBurner` | `0xd80528320F8D3eada1ef7D708ECB4A101da9DFa4` | [exact match](https://repo.sourcify.dev/56/0xd80528320F8D3eada1ef7D708ECB4A101da9DFa4) | verified |
| `SubmaniaMarket` | `0xf735d604F6B0B08882c6C849e3273C98C0dBA5E4` | [exact match](https://repo.sourcify.dev/56/0xf735d604F6B0B08882c6C849e3273C98C0dBA5E4) | verified |
| `SubmaniaVault` (superseded) | `0x9Cce5B51df354c4e61B62Dc08b4bd9Ec03267D09` | [exact match](https://repo.sourcify.dev/56/0x9Cce5B51df354c4e61B62Dc08b4bd9Ec03267D09) | verified |
| `SubmaniaMarket` (superseded) | `0x69d744290f7a6D39A7631225829a4dd81329057d` | [exact match](https://repo.sourcify.dev/56/0x69d744290f7a6D39A7631225829a4dd81329057d) | verified |

`node scripts/verify-sourcify.mjs --status` prints the current Sourcify state; it needs no key.
`scripts/verify-bscscan.mjs` submits the same inputs to BscScan and needs an Etherscan API key in the environment;
`node scripts/verify-bscscan.mjs --dry-run` needs no key and checks every deployment transaction against the record.

## Trust model

Read this before relying on the contracts.

**Owner** (OpenZeppelin `Ownable2Step` on the NFT, gate, factory, burner and market):

- `SubmaniaNFT`: add kinds, enable or disable a kind, lower a kind's cap (never raise it, never below the number
  minted, never back to unlimited), rotate `mintSigner`, pause and unpause minting, set the base URI until
  `freezeMetadata()` is called (irreversible), set the gate once.
- `SubmaniaGate`: pause and unpause launches.
- `SubmaniaVaultFactory`: set the gate once.
- `SubmaniaBurner`: set the main coin once (must be a flap token with BNB quote), change `minInterval` (30 s to 1 day),
  `capBps` (1 to 200) and `curveCap` (0.001 to 1 BNB) within those bounds, rotate the keeper.
- `SubmaniaMarket`: set the fee (max 500 bps) and fee wallet. A new fee applies only to listings made after the
  change.

The owner cannot move funds out of vaults, the burner or the market, and cannot change a launched token's tax.

**Upgrades.** Vaults are beacon proxies. `upgradeVaultImplementation` and `lockVaultUpgrades` on the factory can be
called by the flap Guardian at any time (this cannot be removed) and by `upgradeAdmin` while it is set.
`upgradeAdmin` can be handed over in two steps or renounced. An upgraded vault implementation could redirect the BNB
held by every vault. `lockVaultUpgrades()` ends upgrades permanently.

**Off-chain signer.** Every mint and every launch needs a signature from `mintSigner`. Whoever holds that key decides
who can mint, which names are allowed beyond the on-chain character rules, and which logo metadata a token launches
with. If the key leaks, an attacker could mint unlimited characters and take names; the owner can pause minting and
rotate the signer, which invalidates all outstanding mint and launch permits.

**flap.sh.** Token creation, the bonding curve, tax collection and dispatch to the vault are flap's contracts, which are
upgradeable by flap. If flap changes or blocks its interface, launches can fail (a failed launch leaves the NFT
unused). The gate's VaultPortal and factory addresses are immutable, so such a change would need a new deployment for
NFTs that have not launched yet.

**Burner.** A buyback on a schedule is predictable. The cap, rate limit, same-block guard and keeper reduce
sandwiching but do not remove it. Someone who buys the main coin ahead of many buybacks and holds can profit from
them.

## Repository layout

```
contracts/BNB/flap-nft/            the six contracts as currently deployed
contracts/BNB/flap-nft/interfaces/ ISubmania.sol, IFlapVaultTypes.sol
contracts/BNB/flap-nft/mocks/      SubmaniaMocks.sol (tests only, not deployed)
test/flap-nft/                     SubmaniaLocal, SubmaniaHookGas, SubmaniaFork.bsc
history/2026-12-17/                superseded SubmaniaVault.sol and SubmaniaMarket.sol (reading copies, not compiled)
deployments/56.json                BSC mainnet deployment record (current, superseded, upgrades)
verify/<date>/                     standard-JSON compiler inputs, see verify/README.md
deployed/bytecode.json             recorded bytecode hashes of every deployed address
scripts/check-bytecode.mjs         rebuild-and-compare script
scripts/verify-sourcify.mjs        submit to / query Sourcify (no key)
scripts/verify-bscscan.mjs         submit to BscScan (needs ETHERSCAN_API_KEY)
```

The sources stay under `contracts/BNB/flap-nft/` on purpose. Solidity embeds a hash of the contract metadata in the
bytecode, and that metadata contains the source file paths and the hashes of all source files a contract imports.
Moving the files changes the bytecode, and it would no longer match the chain.

## Build and test

Requires Node 22.

```
npm ci
npx hardhat compile
npm test
```

`npm test` runs the local suites (`SubmaniaLocal`, 27 tests, and `SubmaniaHookGas`, 6 tests; 33 in total). No
environment variables or keys are needed.

The fork suite (11 tests) runs against BSC mainnet state with the real flap Portal, VaultPortal and PancakeSwap V2.
Nothing is sent to a real chain. It needs an RPC URL in the process environment:

```
FORK_RPC_URL=<bsc rpc url> npm run test:fork
```

`npm run test:fork` sets `FLAP_FORK=mainnet` and `FORK_CHAIN_ID=56` itself. Without `FLAP_FORK=mainnet` the fork suite
is skipped. See `.env.example`; the config does not read any `.env` file.

## Reproducing the deployed bytecode

Compiler settings (from `hardhat.config.ts`, identical to the deployment builds and to every file in `verify/`):

| | |
|---|---|
| solc | 0.8.26 (`0.8.26+commit.8a97fa7a`) |
| optimizer | enabled, 200 runs |
| evmVersion | cancun |
| viaIR | true |
| OpenZeppelin Contracts | 5.4.0 |

```
npx hardhat compile
node scripts/check-bytecode.mjs
node scripts/check-bytecode.mjs --rpc https://bsc-dataseed.bnbchain.org
```

The contracts were compiled in two generations, and each deployed address belongs to one of them
(`deployed/bytecode.json`, `verify/README.md`):

- **2026-12-17**: NFT, gate, vault factory, burner, and the now superseded vault implementation and market.
- **2026-12-18**: the current vault implementation and market.

For every address the script checks:

1. **Fresh build.** The hardhat build of the current `contracts/` tree must give exactly the recorded creation and
   runtime bytecode for the NFT, gate, burner, vault implementation and market. The vault factory is the one
   exception, explained below. Superseded addresses are skipped here because their sources are no longer in
   `contracts/`.
2. **Archived compiler input.** The standard-JSON input for the address in `verify/<generation>/` is compiled again
   with solc 0.8.26 (the `solc` npm package, pinned) and must give exactly the recorded creation and runtime bytecode.
   These inputs contain every source file verbatim, so the superseded versions and the factory stay checkable.
3. **Chain** (with `--rpc <url>`; read-only `eth_chainId`, `eth_getCode`, `eth_getTransactionByHash`,
   `eth_getTransactionReceipt`). The runtime code at the address, with immutable byte ranges set to zero, must equal
   the archived-input runtime (and the fresh build where step 1 applies). The deployment transaction must be a
   successful plain contract creation whose receipt names the address and whose input equals the archived-input
   creation code followed by the ABI-encoded constructor arguments from `deployments/56.json`.

**Why the vault factory differs in a fresh build.** `SubmaniaVaultFactory` imports `SubmaniaVault.sol` (it uses the
vault's `initialize` selector when creating vaults and checks `factory()` on new implementations). It was compiled on
2026-12-17, when that file was the old version. Solidity's metadata, whose hash is stored in the 53-byte CBOR block at
the end of the runtime code, includes the hash of every imported source file. A fresh build against the new
`SubmaniaVault.sol` therefore differs from the deployed factory in 32 bytes, all inside that metadata block, in both
the runtime and the creation code; the executable code is identical. The script asserts exactly this (every differing
byte lies inside the metadata block and the code before it is byte-identical) and, independently, compiles
`verify/2026-12-17/SubmaniaVaultFactory.standard-input.json` and requires an exact match with the chain.

It exits with code 1 on any failed check. Some public RPCs refuse receipts of older transactions as "archive"
requests (on 2026-12-18 `https://bsc-rpc.publicnode.com` did, with HTTP 403); use another one in that case.

## License

MIT, see [LICENSE](LICENSE). Security reports: see [SECURITY.md](SECURITY.md).
