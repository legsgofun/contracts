# Compiler inputs

Standard-JSON inputs for solc `0.8.26+commit.8a97fa7a` (optimizer 200 runs, evmVersion cancun, viaIR). Each file
contains every source file verbatim and reproduces exactly the bytecode at the address listed next to it. Contract
identifier inside each input: `contracts/BNB/flap-nft/<Contract>.sol:<Contract>`.

| Input | Verifies (BSC mainnet) | Status |
|---|---|---|
| `2026-12-17/SubmaniaNFT.standard-input.json` | `0xca1f52673Bda478E062383187a0221E13F1eDC2c` | current |
| `2026-12-17/SubmaniaGate.standard-input.json` | `0x3EdB9eC9d2F3aF8c9AcEcCAd24C432aB04377aF9` | current |
| `2026-12-17/SubmaniaVaultFactory.standard-input.json` | `0x42738c742898445B57024F994b6c4eFb9efD46D3` | current |
| `2026-12-17/SubmaniaBurner.standard-input.json` | `0xd80528320F8D3eada1ef7D708ECB4A101da9DFa4` | current |
| `2026-12-17/SubmaniaVault.standard-input.json` | `0x9Cce5B51df354c4e61B62Dc08b4bd9Ec03267D09` | superseded |
| `2026-12-17/SubmaniaMarket.standard-input.json` | `0x69d744290f7a6D39A7631225829a4dd81329057d` | superseded |
| `2026-12-18/SubmaniaVault.standard-input.json` | `0x06c290BA8de63E53C80819D0eD5B36D30E8C65f3` | current |
| `2026-12-18/SubmaniaMarket.standard-input.json` | `0xf735d604F6B0B08882c6C849e3273C98C0dBA5E4` | current |

The 2026-12-18 build only produced new deployments for the vault implementation and the market. Its NFT, gate and
burner inputs are byte-identical to the 2026-12-17 ones and are not repeated. Its vault factory input was not deployed
(the deployed factory is the 2026-12-17 one), so it is not included.

`node scripts/check-bytecode.mjs --rpc <url>` compiles every file here and compares the result with the chain.
