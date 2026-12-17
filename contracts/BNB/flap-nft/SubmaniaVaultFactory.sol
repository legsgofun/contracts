// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {BeaconProxy} from "@openzeppelin/contracts/proxy/beacon/BeaconProxy.sol";
import {UpgradeableBeacon} from "@openzeppelin/contracts/proxy/beacon/UpgradeableBeacon.sol";
import {SubmaniaVault} from "./SubmaniaVault.sol";
import {
    LaunchValidationDataV1,
    VaultDataSchema,
    FieldDescriptor,
    FactoryPolicy
} from "./interfaces/IFlapVaultTypes.sol";

/**
 * @title SubmaniaVaultFactory
 * @notice Flap vault factory (spec v2.4) for Submania tokens. Only Flap's VaultPortal may call `newVault`, and only for
 *         launches whose creator (the VaultPortal's msg.sender) is our SubmaniaGate. Each vault is a `BeaconProxy` on
 *         one `UpgradeableBeacon` owned by this factory.
 *
 *         Upgrade authority (Flap low-risk requirements, docs 2026-12-15): the Flap Guardian can ALWAYS upgrade/lock and
 *         nobody can remove that. `upgradeAdmin` (ours) is an optional second authority, transferable in two steps and
 *         renounceable; Flap's badge text asks for the Guardian to be the ONLY upgrade authority → renounce it then.
 *         `lockVaultUpgrades()` makes every vault permanently immutable.
 */
contract SubmaniaVaultFactory is Ownable2Step {
    uint8 internal constant TOKEN_TAXED_V3 = 6;
    uint16 public constant BUY_TAX_BPS = 200;
    uint16 public constant SELL_TAX_BPS = 200;
    uint16 public constant VAULT_BPS = 7500;
    uint16 public constant DEFLATION_BPS = 2500;

    address public immutable vaultPortal;
    address public immutable guardian;
    UpgradeableBeacon public immutable beacon;

    address public gate;
    address public upgradeAdmin;
    address public pendingUpgradeAdmin;
    bool public upgradesLocked;

    mapping(address => address) public vaultOfToken;

    event GateSet(address indexed gate);
    event VaultCreated(address indexed taxToken, address indexed vault, uint256 indexed tokenId);
    event UpgradeAdminTransferStarted(address indexed from, address indexed to);
    event UpgradeAdminSet(address indexed admin);
    event VaultImplementationUpgraded(address indexed implementation, address indexed by);
    event VaultUpgradesLocked(address indexed by);

    error ZeroAddress();
    error OnlyVaultPortal();
    error NotGate();
    error GateAlreadySet();
    error UnsupportedQuote();
    error BadVaultData();
    error VaultExists();
    error NotUpgradeAuthority();
    error NotPendingAdmin();
    error Locked();

    constructor(address vaultPortal_, address guardian_, address vaultImpl_, address upgradeAdmin_, address owner_)
        Ownable(owner_)
    {
        if (vaultPortal_ == address(0) || guardian_ == address(0) || vaultImpl_ == address(0)) revert ZeroAddress();
        if (SubmaniaVault(payable(vaultImpl_)).factory() != address(this)) revert BadVaultData(); // impl bound to us
        vaultPortal = vaultPortal_;
        guardian = guardian_;
        beacon = new UpgradeableBeacon(vaultImpl_, address(this));
        upgradeAdmin = upgradeAdmin_; // may be zero (Guardian-only from day one)
        emit UpgradeAdminSet(upgradeAdmin_);
    }

    function setGate(address gate_) external onlyOwner {
        if (gate_ == address(0)) revert ZeroAddress();
        if (gate != address(0)) revert GateAlreadySet();
        gate = gate_;
        emit GateSet(gate_);
    }

    // ------------------------------------------------------------------ Flap factory interface

    /// @dev VaultPortal passes the PREDICTED token address (no code yet) — never call it here.
    function newVault(address taxToken, address quoteToken, address creator, bytes calldata vaultData)
        external
        returns (address vault)
    {
        if (msg.sender != vaultPortal) revert OnlyVaultPortal();
        address g = gate;
        if (g == address(0) || creator != g) revert NotGate();
        if (quoteToken != address(0)) revert UnsupportedQuote();
        if (vaultData.length != 32) revert BadVaultData();
        if (taxToken == address(0)) revert ZeroAddress();
        if (vaultOfToken[taxToken] != address(0)) revert VaultExists();
        uint256 tokenId = abi.decode(vaultData, (uint256));
        vault = address(new BeaconProxy(address(beacon), abi.encodeCall(SubmaniaVault.initialize, (taxToken, tokenId))));
        vaultOfToken[taxToken] = vault;
        emit VaultCreated(taxToken, vault, tokenId);
    }

    function isQuoteTokenSupported(address quoteToken) external pure returns (bool) {
        return quoteToken == address(0);
    }

    /// @notice Flap spec v2.2+ pre-launch validation: only the fixed Submania parameters pass.
    function onBeforeLaunch(bytes calldata validationData) external pure returns (bool, string memory) {
        LaunchValidationDataV1 memory d = abi.decode(validationData, (LaunchValidationDataV1));
        if (d.tokenVersion != TOKEN_TAXED_V3) return (false, "tokenVersion must be TOKEN_TAXED_V3");
        if (d.quoteToken != address(0)) return (false, "quote must be native BNB");
        if (d.buyTaxRate != BUY_TAX_BPS || d.sellTaxRate != SELL_TAX_BPS) return (false, "tax must be 200/200 bps");
        if (d.vaultBps != VAULT_BPS || d.deflationBps != DEFLATION_BPS) return (false, "split must be vault 7500 / deflation 2500");
        if (d.dividendBps != 0 || d.lpBps != 0) return (false, "dividend and lp must be 0");
        if (d.dividendToken != address(0) || d.minimumShareBalance != 0) return (false, "no dividend token");
        return (true, "");
    }

    /// @notice "v2.4": VaultPortal also checks vault.vaultQuoteToken() == launch quote.
    function factorySpecVersion() external pure returns (string memory) {
        return "v2.4";
    }

    function vaultDataSchema() external pure returns (VaultDataSchema memory s) {
        s.description = "Submania NFT vault. Only the Submania gate can launch with this factory.";
        s.fields = new FieldDescriptor[](1);
        s.fields[0] = FieldDescriptor("tokenId", "uint256", "Submania NFT id that launches this token", 0);
        s.isArray = false;
    }

    function tokenCreationPolicies() external pure returns (FactoryPolicy[] memory p) {
        p = new FactoryPolicy[](7);
        p[0] = FactoryPolicy("quoteToken", "eq", abi.encode(address(0)), "Native BNB only.");
        p[1] = FactoryPolicy("buyTaxRate", "eq", abi.encode(uint256(BUY_TAX_BPS)), "Buy tax 2%.");
        p[2] = FactoryPolicy("sellTaxRate", "eq", abi.encode(uint256(SELL_TAX_BPS)), "Sell tax 2%.");
        p[3] = FactoryPolicy("mktBps", "eq", abi.encode(uint256(VAULT_BPS)), "75% of tax to the vault.");
        p[4] = FactoryPolicy("deflationBps", "eq", abi.encode(uint256(DEFLATION_BPS)), "25% of tax burned.");
        p[5] = FactoryPolicy("dividendBps", "eq", abi.encode(uint256(0)), "No dividend.");
        p[6] = FactoryPolicy("lpBps", "eq", abi.encode(uint256(0)), "No LP share.");
    }

    // ------------------------------------------------------------------ upgrades (Guardian always; upgradeAdmin optional)

    modifier onlyUpgradeAuthority() {
        if (msg.sender != guardian && (msg.sender != upgradeAdmin || msg.sender == address(0))) revert NotUpgradeAuthority();
        _;
    }

    function upgradeVaultImplementation(address newImplementation) external onlyUpgradeAuthority {
        if (upgradesLocked) revert Locked();
        if (SubmaniaVault(payable(newImplementation)).factory() != address(this)) revert BadVaultData();
        beacon.upgradeTo(newImplementation);
        emit VaultImplementationUpgraded(newImplementation, msg.sender);
    }

    /// @notice Irreversible: renounces the beacon, so no vault can ever be upgraded again.
    function lockVaultUpgrades() external onlyUpgradeAuthority {
        if (upgradesLocked) revert Locked();
        upgradesLocked = true;
        beacon.renounceOwnership();
        emit VaultUpgradesLocked(msg.sender);
    }

    function isVaultUpgradesLocked() external view returns (bool) {
        return upgradesLocked;
    }

    function beaconImplementation() external view returns (address) {
        return beacon.implementation();
    }

    /// @notice Step 1 (current upgradeAdmin or Guardian). `to = guardian` is the badge path; `to = 0` + accept is not
    ///         possible, use `renounceUpgradeAdmin()`.
    function transferUpgradeAdmin(address to) external onlyUpgradeAuthority {
        if (to == address(0)) revert ZeroAddress();
        pendingUpgradeAdmin = to;
        emit UpgradeAdminTransferStarted(msg.sender, to);
    }

    function acceptUpgradeAdmin() external {
        if (msg.sender != pendingUpgradeAdmin) revert NotPendingAdmin();
        upgradeAdmin = msg.sender;
        pendingUpgradeAdmin = address(0);
        emit UpgradeAdminSet(msg.sender);
    }

    /// @notice Leaves the Guardian as the only upgrade authority.
    function renounceUpgradeAdmin() external {
        if (msg.sender != upgradeAdmin || msg.sender == address(0)) revert NotUpgradeAuthority();
        upgradeAdmin = address(0);
        pendingUpgradeAdmin = address(0);
        emit UpgradeAdminSet(address(0));
    }
}
