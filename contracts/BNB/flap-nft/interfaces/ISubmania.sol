// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

interface ISubmaniaNFT is IERC721 {
    function vaultOf(uint256 tokenId) external view returns (address);
    function launchedToken(uint256 tokenId) external view returns (address);
    function launchUsed(uint256 tokenId) external view returns (bool);
    function transferNonce(uint256 tokenId) external view returns (uint256);
    function nameOf(uint256 tokenId) external view returns (string memory);
    function kindOf(uint256 tokenId) external view returns (uint16);
    /// Server key that signs mint permits AND (in the gate's own EIP-712 domain) launch permits.
    function mintSigner() external view returns (address);
    function markLaunchUsed(uint256 tokenId) external;
    function setLaunch(uint256 tokenId, address token, address vault) external;
}

interface ISubmaniaVault {
    function onNftTransfer(address from) external;
    function poke() external;
}

interface ISubmaniaVaultFactory {
    function vaultOfToken(address token) external view returns (address);
}
