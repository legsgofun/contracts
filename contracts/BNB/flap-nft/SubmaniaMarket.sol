// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ISubmaniaNFT, ISubmaniaVault} from "./interfaces/ISubmania.sol";

/**
 * @title SubmaniaMarket
 * @notice Fixed-price BNB listings for SubmaniaNFT. Approval based: the seller keeps the NFT until it sells. A listing is
 *         only buyable while the seller still owns the NFT AND the NFT has not moved since listing (transferNonce), so
 *         an old listing cannot come back to life when the NFT returns to the seller. `buy` pokes the NFT's vault first
 *         so pending tax is dispatched and, via the NFT transfer hook, credited to the SELLER.
 *         Payouts: a direct send with a gas cap; if it fails the amount is credited for `withdraw()` (pull payment).
 */
contract SubmaniaMarket is Ownable2Step, ReentrancyGuard {
    uint16 public constant MAX_FEE_BPS = 500;
    uint256 public constant PAYOUT_GAS = 50_000;
    uint256 public constant POKE_GAS = 1_000_000;

    ISubmaniaNFT public immutable nft;

    struct Listing {
        address seller;
        uint256 price;
        uint256 nonce;
        // [FEE-SNAPSHOT 2026-12-18] fee in force when listed; `buy` charges this, so a later `setFee` cannot cut the
        // seller's proceeds below the listed terms. Appended last so `listings(id)` keeps its first three outputs.
        uint16 feeBps;
    }

    mapping(uint256 => Listing) public listings;
    mapping(address => uint256) public pendingWithdrawals;
    uint256 public totalPending;
    uint16 public feeBps;
    address public feeWallet;

    event Listed(uint256 indexed tokenId, address indexed seller, uint256 price);
    event Cancelled(uint256 indexed tokenId, address indexed by);
    event Sold(uint256 indexed tokenId, address indexed seller, address indexed buyer, uint256 price, uint256 fee);
    event PokeFailed(uint256 indexed tokenId, bytes reason);
    event PayoutDeferred(address indexed to, uint256 amount);
    event Withdrawn(address indexed account, uint256 amount);
    event FeeSet(uint16 feeBps, address feeWallet);

    error ZeroAddress();
    error ZeroPrice();
    error NotOwner();
    error NotApproved();
    error NotListed();
    error StaleListing();
    error WrongPrice();
    error NotAllowed();
    error FeeTooHigh();
    error NothingToWithdraw();
    error SendFailed();
    error SelfBuy();
    error InsufficientGas();

    constructor(ISubmaniaNFT nft_, address feeWallet_, address owner_) Ownable(owner_) {
        if (address(nft_) == address(0) || feeWallet_ == address(0)) revert ZeroAddress();
        nft = nft_;
        feeWallet = feeWallet_;
        emit FeeSet(0, feeWallet_);
    }

    function list(uint256 tokenId, uint256 price) external {
        if (price == 0) revert ZeroPrice();
        if (nft.ownerOf(tokenId) != msg.sender) revert NotOwner();
        if (nft.getApproved(tokenId) != address(this) && !nft.isApprovedForAll(msg.sender, address(this))) revert NotApproved();
        listings[tokenId] = Listing(msg.sender, price, nft.transferNonce(tokenId), feeBps); // [FEE-SNAPSHOT]
        emit Listed(tokenId, msg.sender, price);
    }

    /// @notice Seller cancels; anyone may clear a listing that can no longer be filled (stale).
    function cancel(uint256 tokenId) external {
        Listing memory l = listings[tokenId];
        if (l.seller == address(0)) revert NotListed();
        if (msg.sender != l.seller && _fillable(tokenId, l)) revert NotAllowed();
        delete listings[tokenId];
        emit Cancelled(tokenId, msg.sender);
    }

    function buy(uint256 tokenId) external payable nonReentrant {
        Listing memory l = listings[tokenId];
        if (l.seller == address(0)) revert NotListed();
        if (msg.value != l.price) revert WrongPrice();
        if (msg.sender == l.seller) revert SelfBuy();
        if (!_fillable(tokenId, l)) revert StaleListing();
        delete listings[tokenId];

        address vault = nft.vaultOf(tokenId);
        if (vault != address(0)) {
            // Same reasoning as the NFT hook: a buyer must not be able to starve the poke on purpose (undispatched tax
            // would then be credited to the buyer instead of the seller).
            if (gasleft() < (POKE_GAS * 64) / 63 + 250_000) revert InsufficientGas();
            try ISubmaniaVault(vault).poke{gas: POKE_GAS}() {} catch (bytes memory reason) {
                emit PokeFailed(tokenId, reason);
            }
        }
        nft.safeTransferFrom(l.seller, msg.sender, tokenId); // hook credits pre-sale revenue to the seller

        uint256 fee = (l.price * l.feeBps) / 10_000; // [FEE-SNAPSHOT] listed terms, not the live fee
        emit Sold(tokenId, l.seller, msg.sender, l.price, fee);
        if (fee != 0) _pay(feeWallet, fee);
        _pay(l.seller, l.price - fee);
    }

    function withdraw() external nonReentrant {
        uint256 amt = pendingWithdrawals[msg.sender];
        if (amt == 0) revert NothingToWithdraw();
        pendingWithdrawals[msg.sender] = 0;
        totalPending -= amt;
        emit Withdrawn(msg.sender, amt);
        (bool ok, ) = payable(msg.sender).call{value: amt}("");
        if (!ok) revert SendFailed();
    }

    function setFee(uint16 feeBps_, address feeWallet_) external onlyOwner {
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        if (feeWallet_ == address(0)) revert ZeroAddress();
        feeBps = feeBps_;
        feeWallet = feeWallet_;
        emit FeeSet(feeBps_, feeWallet_);
    }

    function isFillable(uint256 tokenId) external view returns (bool) {
        Listing memory l = listings[tokenId];
        return l.seller != address(0) && _fillable(tokenId, l);
    }

    function _fillable(uint256 tokenId, Listing memory l) internal view returns (bool) {
        if (nft.transferNonce(tokenId) != l.nonce) return false;
        if (nft.ownerOf(tokenId) != l.seller) return false;
        return nft.getApproved(tokenId) == address(this) || nft.isApprovedForAll(l.seller, address(this));
    }

    function _pay(address to, uint256 amt) internal {
        (bool ok, ) = payable(to).call{value: amt, gas: PAYOUT_GAS}("");
        if (!ok) {
            pendingWithdrawals[to] += amt;
            totalPending += amt;
            emit PayoutDeferred(to, amt);
        }
    }
}
