import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-ethers";
import "@nomicfoundation/hardhat-chai-matchers";

// These settings are the ones that produced the bytecode deployed on BSC mainnet
// (see README "Reproducing the deployed bytecode"). Changing any of them, or moving the
// .sol files away from contracts/BNB/flap-nft/, changes the bytecode.
const SOLC = {
  version: "0.8.26",
  settings: {
    optimizer: { enabled: true, runs: 200 },
    evmVersion: "cancun",
    viaIR: true,
  },
};

// The BSC fork test reads FORK_RPC_URL from the process environment only.
// Nothing here loads a .env file and nothing is required to compile or run the local tests.
const FORK_RPC_URL = process.env.FORK_RPC_URL;

const config: HardhatUserConfig = {
  solidity: { compilers: [SOLC] },
  networks: {
    hardhat: {
      chainId: Number(process.env.FORK_CHAIN_ID || 31337),
      forking: FORK_RPC_URL ? { url: FORK_RPC_URL } : undefined,
      // BSC is not in Hardhat's built-in hardfork table; without this the forked node
      // cannot pick an EVM for chain 56.
      chains: {
        56: { hardforkHistory: { cancun: 0 } },
      },
    },
  },
  mocha: { timeout: 3_600_000 },
  paths: {
    sources: "./contracts",
    tests: "./test",
    cache: "./cache",
    artifacts: "./artifacts",
  },
};

export default config;
