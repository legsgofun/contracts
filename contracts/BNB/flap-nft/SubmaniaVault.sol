// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {ISubmaniaNFT} from "./interfaces/ISubmania.sol";
import {
    IFlapTaxTokenV3,
    IFlapTaxProcessor,
    VaultUISchema,
    VaultMethodSchema,
    FieldDescriptor,
    ApproveAction
} from "./interfaces/IFlapVaultTypes.sol";

/**
 * @title SubmaniaVault
 * @notice One per launched token, deployed by SubmaniaVaultFactory as an OpenZeppelin `BeaconProxy`. It is the token's
 *         Flap "Funds Recipient" (mktBps 7500 share of the tax, after Flap's 10% protocol cut). Flap vault spec V3:
 *         native quote (`vaultQuoteToken() == address(0)`), light `receive()`, balance-delta accounting.
 *
 *         Every BNB recognized is split once: 2/3 → `nftAccrued` (owned by whoever holds the NFT now), the rest → `burnAccrued`
 *         (forwarded to the global SubmaniaBurner by `poke()`). When the NFT moves, the NFT contract calls
 *         `onNftTransfer(from)`, which freezes `nftAccrued` into `owed[from]`.
 *
 *         Invariant (after every external entry point): accountedQuote == nftAccrued + burnAccrued + totalOwed
 *                                                         and accountedQuote <= address(this).balance.
 *
 *         No admin functions exist (the Flap Guardian mandate applies to permissioned functions; the only restricted
 *         entry point is the NFT contract's hook, which carries no discretion). Upgrades go through the factory's beacon.
 */
contract SubmaniaVault is Initializable, ReentrancyGuard {
    using Strings for uint256;

    ISubmaniaNFT public immutable nft;
    address public immutable factory;
    address payable public immutable burner;

    address public taxToken;
    uint256 public tokenId;

    uint256 public accountedQuote;
    uint256 public nftAccrued;
    uint256 public burnAccrued;
    uint256 public totalOwed;
    mapping(address => uint256) public owed;

    uint256 public totalRevenue;
    uint256 public totalToNft;
    uint256 public totalBurnForwarded;
    uint256 public totalClaimed;

    event RevenueRecognized(uint256 amount, uint256 toNft, uint256 toBurn);
    event HolderCredited(address indexed previousHolder, uint256 amount);
    event Claimed(address indexed account, address indexed to, uint256 amount);
    event BurnForwarded(uint256 amount);
    event BurnForwardFailed(uint256 amount);
    event DispatchFailed(bytes reason);

    error OnlyFactory();
    error OnlyNft();
    error ZeroAddress();
    error NothingToClaim();
    error SendFailed();

    constructor(ISubmaniaNFT nft_, address factory_, address payable burner_) {
        if (address(nft_) == address(0) || factory_ == address(0) || burner_ == address(0)) revert ZeroAddress();
        nft = nft_;
        factory = factory_;
        burner = burner_;
        _disableInitializers();
    }

    function initialize(address taxToken_, uint256 tokenId_) external initializer {
        if (msg.sender != factory) revert OnlyFactory();
        if (taxToken_ == address(0)) revert ZeroAddress();
        taxToken = taxToken_;
        tokenId = tokenId_;
    }

    // ------------------------------------------------------------------ revenue intake

    /// @dev Light by design (Flap: "keep receive() light"): one balance read, ≤5 SSTOREs, one event, no external calls.
    receive() external payable {
        _sync();
    }

    /// @notice Recognize revenue that arrived without a wake call. Idempotent.
    function sync() external {
        _sync();
    }

    function _sync() internal {
        uint256 bal = address(this).balance;
        uint256 acc = accountedQuote;
        if (bal <= acc) return;
        uint256 rev = bal - acc;
        uint256 toNft = (rev * 2) / 3;
        uint256 toBurn = rev - toNft; // rounding dust goes to the burn side; the two always sum to rev
        accountedQuote = bal;
        nftAccrued += toNft;
        burnAccrued += toBurn;
        totalRevenue += rev;
        totalToNft += toNft;
        emit RevenueRecognized(rev, toNft, toBurn);
    }

    // ------------------------------------------------------------------ NFT hook

    /// @notice Called by the NFT contract on every real transfer of this vault's NFT. Freezes the holder's share.
    /// @dev Freeze ONLY, no `_sync()` (FLAP-NFT-1 HOOK-GAS, 2026-12-18). The NFT runs this hook under try/catch with a
    ///      fixed gas budget; if it fails the transfer still happens and the live share would go to the NEW holder. With
    ///      `_sync()` inside, anyone could raise the hook's cost with a 1-wei forced send (selfdestruct) right before a
    ///      transfer (measured worst case 95,855 of 100,000). Without it the cost depends on nothing an outsider controls.
    ///      Safe because every real revenue path (Flap dispatch, direct sends) enters through `receive()`, which syncs;
    ///      balance that is still unsynced here can only be a forced send, i.e. a donation, and it is recognized at the
    ///      next sync for whoever holds the NFT then. The invariant is untouched: only nftAccrued → totalOwed moves.
    function onNftTransfer(address from) external {
        if (msg.sender != address(nft)) revert OnlyNft();
        uint256 amt = nftAccrued;
        if (amt == 0) return;
        nftAccrued = 0;
        owed[from] += amt;
        totalOwed += amt;
        emit HolderCredited(from, amt);
    }

    // ------------------------------------------------------------------ payouts

    /// @notice Pays the caller's frozen share plus, if the caller holds the NFT now, the live share.
    function claim() external returns (uint256) {
        return _claim(payable(msg.sender));
    }

    /// @notice Same as `claim()` but pays to `to` (for holders that cannot receive BNB).
    function claimTo(address payable to) external returns (uint256) {
        if (to == address(0)) revert ZeroAddress();
        return _claim(to);
    }

    function _claim(address payable to) internal nonReentrant returns (uint256 amt) {
        _sync();
        amt = owed[msg.sender];
        if (amt != 0) {
            owed[msg.sender] = 0;
            totalOwed -= amt;
        }
        if (nft.ownerOf(tokenId) == msg.sender) {
            uint256 live = nftAccrued;
            if (live != 0) {
                nftAccrued = 0;
                amt += live;
            }
        }
        if (amt == 0) revert NothingToClaim();
        accountedQuote -= amt;
        totalClaimed += amt;
        emit Claimed(msg.sender, to, amt);
        (bool ok, ) = to.call{value: amt}("");
        if (!ok) revert SendFailed();
    }

    /// @notice Permissionless keeper hook: ask Flap's TaxProcessor to dispatch pending tax (try/catch), recognize it, and
    ///         forward the burn share to the burner. Never reverts because of Flap or the burner.
    function poke() external nonReentrant {
        try IFlapTaxTokenV3(taxToken).taxProcessor() returns (address proc) {
            if (proc != address(0)) {
                try IFlapTaxProcessor(proc).dispatch() {} catch (bytes memory reason) {
                    emit DispatchFailed(reason);
                }
            }
        } catch (bytes memory reason) {
            emit DispatchFailed(reason);
        }
        _sync();
        uint256 amt = burnAccrued;
        if (amt == 0) return;
        burnAccrued = 0;
        accountedQuote -= amt;
        (bool ok, ) = burner.call{value: amt}("");
        if (ok) {
            totalBurnForwarded += amt;
            emit BurnForwarded(amt);
        } else {
            burnAccrued = amt;
            accountedQuote += amt;
            emit BurnForwardFailed(amt);
        }
    }

    // ------------------------------------------------------------------ views

    /// @notice What `account` would receive from `claim()` now (excluding not-yet-dispatched / not-yet-synced revenue).
    function claimable(address account) external view returns (uint256 amt) {
        amt = owed[account];
        uint256 bal = address(this).balance;
        uint256 live = nftAccrued;
        if (bal > accountedQuote) live += ((bal - accountedQuote) * 2) / 3;
        if (nft.ownerOf(tokenId) == account) amt += live;
    }

    /// @notice Flap vault spec V3: revenue currency. address(0) = native BNB; immutable for the life of the vault.
    function vaultQuoteToken() external pure returns (address) {
        return address(0);
    }

    function vaultSpecVersion() external pure returns (string memory) {
        return "v3";
    }

    function description() external view returns (string memory) {
        return string.concat(
            "Submania vault for NFT #",
            tokenId.toString(),
            ". Tax revenue (native BNB): 2/3 to the current NFT holder (claim), 1/3 buys the Submania main token and sends it to 0x...dEaD. "
            "Revenue earned before an NFT transfer stays claimable by the previous holder. No commission, no admin. Revenue so far (wei): ",
            totalRevenue.toString(),
            "; claimed: ",
            totalClaimed.toString(),
            "; sent to burner: ",
            totalBurnForwarded.toString(),
            "."
        );
    }

    function vaultUISchema() external pure returns (VaultUISchema memory s) {
        s.vaultType = "SubmaniaVault";
        s.description =
            "NFT-bound revenue vault: 2/3 of tax revenue to the NFT holder, 1/3 to buyback-and-burn of the Submania main token.";
        s.methods = new VaultMethodSchema[](6);
        s.methods[0] = _m("vaultQuoteToken", "Revenue currency (zero address = native BNB).", _noF(), _f1("quoteToken", "address", "Revenue currency", 0), false);
        s.methods[1] = _m("claimable", "BNB the account can claim now.", _f1("account", "address", "Account", 0), _f1("amount", "uint256", "Claimable BNB", 18), false);
        s.methods[2] = _m("nftAccrued", "Live share of the current NFT holder.", _noF(), _f1("amount", "uint256", "BNB", 18), false);
        s.methods[3] = _m("poke", "Dispatch pending tax from Flap and forward the burn share. Anyone can call.", _noF(), _noF(), true);
        s.methods[4] = _m("claim", "Claim your share (previous holders keep what accrued before their transfer).", _noF(), _noF(), true);
        s.methods[5] = _m("sync", "Recognize revenue that arrived without a wake call.", _noF(), _noF(), true);
    }

    function _m(string memory n, string memory d, FieldDescriptor[] memory i, FieldDescriptor[] memory o, bool w)
        private
        pure
        returns (VaultMethodSchema memory m)
    {
        m.name = n;
        m.description = d;
        m.inputs = i;
        m.outputs = o;
        m.approvals = new ApproveAction[](0);
        m.isWriteMethod = w;
    }

    function _noF() private pure returns (FieldDescriptor[] memory) {
        return new FieldDescriptor[](0);
    }

    function _f1(string memory n, string memory t, string memory d, uint8 dec) private pure returns (FieldDescriptor[] memory f) {
        f = new FieldDescriptor[](1);
        f[0] = FieldDescriptor(n, t, d, dec);
    }
}
