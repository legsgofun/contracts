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
  500 bps.

Tax flow for one launched token, measured on a BSC mainnet fork with the real flap contracts (flap keeps 10% of the
tax for itself): of every 2% tax, 0.20% goes to flap, 0.45% to flap's deflation, 1.35% to the vault; of that, 0.90% is
for the NFT holder and 0.45% for the burner.

## Deployed contracts (BSC mainnet, chain id 56)

Deployed on 2026-12-17. Full record, constructor arguments and transaction hashes: [`deployments/56.json`](deployments/56.json).

| Contract | Address |
|---|---|
| `SubmaniaNFT` (Legsgo, LEGSGO) | `0xca1f52673Bda478E062383187a0221E13F1eDC2c` |
| `SubmaniaGate` | `0x3EdB9eC9d2F3aF8c9AcEcCAd24C432aB04377aF9` |
| `SubmaniaVaultFactory` | `0x42738c742898445B57024F994b6c4eFb9efD46D3` |
| `SubmaniaVault` (implementation behind the beacon) | `0x9Cce5B51df354c4e61B62Dc08b4bd9Ec03267D09` |
| `SubmaniaBurner` | `0xd80528320F8D3eada1ef7D708ECB4A101da9DFa4` |
| `SubmaniaMarket` | `0x69d744290f7a6D39A7631225829a4dd81329057d` |

External contracts used:

| | Address |
|---|---|
| flap Portal | `0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0` |
| flap VaultPortal | `0x90497450f2a706f1951b5bdda52B4E5d16f34C06` |
| flap Guardian | `0x9e27098dcD8844bcc6287a557E0b4D09C86B8a4b` |
| PancakeSwap V2 router | `0x10ED43C718714eb63d5aA57B78B54704E256024E` |

## Status

- Not audited.
- All owner roles, `mintSigner`, the burner `keeper`, the factory `upgradeAdmin` and the market fee wallet are still
  held by the deployer address `0xAd762e0591f7067d7A32DA179D169815ec6403E4`. They will be rotated.
- The burner's main coin is not set yet (`mainToken` is `0x0`); until it is, the burner only accumulates BNB.
- Vault upgrades are not locked.
- Source code of all six contracts is verified on Sourcify (exact match, see below). BscScan's own verification is
  pending.

## Source verification

All six contracts are verified on [Sourcify](https://sourcify.dev) with an exact match of both the creation and the
runtime bytecode (checked on 2026-12-18):

| Contract | Verified source |
|---|---|
| `SubmaniaNFT` | https://repo.sourcify.dev/56/0xca1f52673Bda478E062383187a0221E13F1eDC2c |
| `SubmaniaGate` | https://repo.sourcify.dev/56/0x3EdB9eC9d2F3aF8c9AcEcCAd24C432aB04377aF9 |
| `SubmaniaVaultFactory` | https://repo.sourcify.dev/56/0x42738c742898445B57024F994b6c4eFb9efD46D3 |
| `SubmaniaVault` (implementation) | https://repo.sourcify.dev/56/0x9Cce5B51df354c4e61B62Dc08b4bd9Ec03267D09 |
| `SubmaniaBurner` | https://repo.sourcify.dev/56/0xd80528320F8D3eada1ef7D708ECB4A101da9DFa4 |
| `SubmaniaMarket` | https://repo.sourcify.dev/56/0x69d744290f7a6D39A7631225829a4dd81329057d |

`node scripts/verify-sourcify.mjs --status` prints the current state; it needs no key. The exact standard-JSON
compiler inputs that were submitted are in [`verify/`](verify/). `scripts/verify-bscscan.mjs` submits the same inputs
to BscScan and needs an Etherscan API key in the environment.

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
- `SubmaniaMarket`: set the fee (max 500 bps) and fee wallet.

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
contracts/BNB/flap-nft/            the six production contracts
contracts/BNB/flap-nft/interfaces/ ISubmania.sol, IFlapVaultTypes.sol
contracts/BNB/flap-nft/mocks/      SubmaniaMocks.sol (tests only, not deployed)
test/flap-nft/                     SubmaniaLocal.test.ts, SubmaniaFork.bsc.test.ts
deployments/56.json                BSC mainnet deployment record
verify/                            standard-JSON compiler input per contract
deployed/bytecode.json             hashes of the deployed creation and runtime bytecode
scripts/check-bytecode.mjs         rebuild-and-compare script
scripts/verify-sourcify.mjs        submit to / query Sourcify (no key)
scripts/verify-bscscan.mjs         submit to BscScan (needs ETHERSCAN_API_KEY)
```

The sources stay under `contracts/BNB/flap-nft/` on purpose. Solidity embeds a hash of the contract metadata in the
bytecode, and that metadata contains the source file paths. Moving the files changes the bytecode, and it would no
longer match the chain.

## Build and test

Requires Node 22.

```
npm ci
npx hardhat compile
npm test
```

`npm test` runs the local suite (26 tests). No environment variables or keys are needed.

The fork suite (11 tests) runs against BSC mainnet state with the real flap Portal, VaultPortal and PancakeSwap V2.
Nothing is sent to a real chain. It needs an RPC URL in the process environment:

```
FORK_RPC_URL=<bsc rpc url> npm run test:fork
```

`npm run test:fork` sets `FLAP_FORK=mainnet` and `FORK_CHAIN_ID=56` itself. Without `FLAP_FORK=mainnet` the fork suite
is skipped. See `.env.example`; the config does not read any `.env` file.

## Reproducing the deployed bytecode

Compiler settings (from `hardhat.config.ts`, identical to the deployment build and to `verify/*.standard-input.json`):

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
node scripts/check-bytecode.mjs --rpc https://bsc-rpc.publicnode.com
```

Without `--rpc`, the script compares the keccak256 of the fresh creation and runtime bytecode of all six contracts
with `deployed/bytecode.json`. With `--rpc <url>` it also reads, read-only:

- the runtime code at each address in `deployments/56.json`, sets the immutable byte ranges to zero and compares it
  with the fresh runtime bytecode;
- the deployment transaction, and checks that its input equals the fresh creation bytecode followed by the
  ABI-encoded constructor arguments recorded in `deployments/56.json`.

It exits with code 1 on any mismatch.

## License

MIT, see [LICENSE](LICENSE). Security reports: see [SECURITY.md](SECURITY.md).
