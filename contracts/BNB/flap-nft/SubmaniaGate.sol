// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ISubmaniaNFT, ISubmaniaVaultFactory} from "./interfaces/ISubmania.sol";
import {IFlapVaultPortal} from "./interfaces/IFlapVaultTypes.sol";

/**
 * @title SubmaniaGate
 * @notice The only creator our vault factory accepts. An NFT holder launches the NFT's single Flap token here, with
 *         parameters fixed in code: 2%/2% tax, 75% to the vault / 25% deflation, no dividend/LP, BNB quote, V2 migrator,
 *         permanent tax (Flap max 36,500 days), maximum anti-farmer window (365 days).
 *         `msg.value` (optional) is the creator's first buy on the curve; bought tokens are forwarded to the caller and
 *         any BNB the gate ends up holding is refunded.
 *         The token's NAME is the NFT's on-chain character name (unique, validated at mint); the caller only picks the
 *         symbol (2–10 chars, A–Z 0–9, not unique).
 *
 *         Launch permit (FLAP-NFT-1, 2026-12-17): `meta` carries the token's logo, which the server picks and moderates.
 *         Every launch needs an EIP-712 signature of the NFT's `mintSigner` (one server key, one rotation path:
 *         `SubmaniaNFT.setMintSigner`) over
 *         `LaunchPermit(uint256 tokenId,address owner,bytes32 symbolHash,bytes32 metaHash,uint256 deadline)`
 *         under THIS contract's domain ("SubmaniaGate", "1", chain id, gate address). A mint signature can never pass
 *         here (different name, verifyingContract and type hash) and vice versa. No nonce: `markLaunchUsed` lets an
 *         NFT launch exactly once, so a used permit can never succeed again; an unused one only ever launches the
 *         same NFT, for the same owner, with the same symbol and meta, before `deadline`. `salt` is NOT signed
 *         (mined in the browser after preparation).
 */
contract SubmaniaGate is Ownable2Step, Pausable, ReentrancyGuard, EIP712 {
    using SafeERC20 for IERC20;

    uint16 public constant BUY_TAX_BPS = 200;
    uint16 public constant SELL_TAX_BPS = 200;
    uint16 public constant VAULT_BPS = 7500;
    uint16 public constant DEFLATION_BPS = 2500;
    /// Flap Portal maximum (TaxDurationTooLong above it; measured on fork 2026-12-15: 3,153,600,000 s = 36,500 days).
    uint64 public constant TAX_DURATION = 3_153_600_000;
    /// Flap Portal maximum (AntiFarmerDurationTooLong above it; measured on fork: 31,536,000 s = 365 days).
    uint64 public constant ANTI_FARMER_DURATION = 31_536_000;

    ISubmaniaNFT public immutable nft;
    IFlapVaultPortal public immutable vaultPortal;
    ISubmaniaVaultFactory public immutable factory;

    bytes32 public constant LAUNCH_PERMIT_TYPEHASH =
        keccak256("LaunchPermit(uint256 tokenId,address owner,bytes32 symbolHash,bytes32 metaHash,uint256 deadline)");

    mapping(address => uint256) public tokenIdOfToken; // token → NFT id + 1

    uint256 public constant SYMBOL_MIN = 2;
    uint256 public constant SYMBOL_MAX = 10;

    event Launched(
        uint256 indexed tokenId,
        address indexed token,
        address indexed vault,
        address creator,
        uint16 kind,
        string name,
        string symbol,
        bytes32 metaHash,
        uint256 firstBuyBnb
    );

    error ZeroAddress();
    error NotNftOwner();
    error VaultMissing();
    error RefundFailed();
    error InvalidSymbol();
    error PermitExpired();
    error InvalidSignature();

    constructor(ISubmaniaNFT nft_, IFlapVaultPortal vaultPortal_, ISubmaniaVaultFactory factory_, address owner_)
        Ownable(owner_)
        EIP712("SubmaniaGate", "1")
    {
        if (address(nft_) == address(0) || address(vaultPortal_) == address(0) || address(factory_) == address(0)) {
            revert ZeroAddress();
        }
        nft = nft_;
        vaultPortal = vaultPortal_;
        factory = factory_;
    }

    /// @param salt CREATE2 salt Flap requires to produce a token address ending in 7777 (found off-chain; not signed).
    /// @param deadline last valid timestamp of the server's launch permit.
    /// @param signature `mintSigner`'s EIP-712 LaunchPermit over (tokenId, msg.sender, symbol, meta, deadline).
    function launch(
        uint256 tokenId,
        string calldata symbol,
        string calldata meta,
        bytes32 salt,
        uint256 deadline,
        bytes calldata signature
    ) external payable nonReentrant whenNotPaused returns (address token, address vault) {
        if (nft.ownerOf(tokenId) != msg.sender) revert NotNftOwner();
        if (!isValidSymbol(symbol)) revert InvalidSymbol();
        if (block.timestamp > deadline) revert PermitExpired();
        bytes32 metaHash = keccak256(bytes(meta));
        // Permit check: before markLaunchUsed and before any call to Flap (only view calls to our own NFT precede it).
        (address rec, ECDSA.RecoverError err, ) = ECDSA.tryRecover(
            _hashTypedDataV4(
                keccak256(abi.encode(LAUNCH_PERMIT_TYPEHASH, tokenId, msg.sender, keccak256(bytes(symbol)), metaHash, deadline))
            ),
            signature
        );
        if (err != ECDSA.RecoverError.NoError || rec != nft.mintSigner()) revert InvalidSignature();
        string memory name = nft.nameOf(tokenId);
        nft.markLaunchUsed(tokenId); // reverts AlreadyUsed — written BEFORE any external call to Flap

        uint256 bnbBefore = address(this).balance - msg.value;
        token = vaultPortal.newTokenV6WithVault{value: msg.value}(
            IFlapVaultPortal.NewTokenV6WithVaultParams({
                name: name,
                symbol: symbol,
                meta: meta,
                dexThresh: 1,
                salt: salt,
                migratorType: 1,
                quoteToken: address(0),
                quoteAmt: msg.value,
                permitData: "",
                extensionID: bytes32(0),
                extensionData: "",
                dexId: 0,
                lpFeeProfile: 0,
                buyTaxRate: BUY_TAX_BPS,
                sellTaxRate: SELL_TAX_BPS,
                taxDuration: TAX_DURATION,
                antiFarmerDuration: ANTI_FARMER_DURATION,
                mktBps: VAULT_BPS,
                deflationBps: DEFLATION_BPS,
                dividendBps: 0,
                lpBps: 0,
                minimumShareBalance: 0,
                dividendToken: address(0),
                commissionReceiver: address(0),
                tokenVersion: 6,
                vaultFactory: address(factory),
                vaultData: abi.encode(tokenId)
            })
        );
        vault = factory.vaultOfToken(token);
        if (vault == address(0)) revert VaultMissing();
        tokenIdOfToken[token] = tokenId + 1;
        nft.setLaunch(tokenId, token, vault);
        emit Launched(tokenId, token, vault, msg.sender, nft.kindOf(tokenId), name, symbol, metaHash, msg.value);

        uint256 bought = IERC20(token).balanceOf(address(this));
        if (bought != 0) IERC20(token).safeTransfer(msg.sender, bought);
        uint256 refund = address(this).balance - bnbBefore;
        if (refund != 0) {
            (bool ok, ) = msg.sender.call{value: refund}("");
            if (!ok) revert RefundFailed();
        }
    }

    /// @notice The EIP-712 digest a launch permit signs (helper for the server and tests).
    function launchPermitDigest(uint256 tokenId, address owner_, string calldata symbol, string calldata meta, uint256 deadline)
        external
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(
            keccak256(abi.encode(LAUNCH_PERMIT_TYPEHASH, tokenId, owner_, keccak256(bytes(symbol)), keccak256(bytes(meta)), deadline))
        );
    }

    function isValidSymbol(string calldata symbol) public pure returns (bool) {
        bytes calldata b = bytes(symbol);
        if (b.length < SYMBOL_MIN || b.length > SYMBOL_MAX) return false;
        for (uint256 i; i < b.length; ++i) {
            bytes1 c = b[i];
            if (!((c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5A))) return false;
        }
        return true;
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    /// @dev Flap may refund unused first-buy BNB to the gate.
    receive() external payable {}
}
