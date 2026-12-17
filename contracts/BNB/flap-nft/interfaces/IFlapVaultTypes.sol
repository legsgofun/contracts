// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @dev Flap (flap.sh, BSC) declarations used by the Submania set. Struct layouts are copied field-for-field from Flap's
 *      public MIT interfaces (github.com/flap-sh/FlapVaultExample: src/flap/IVaultPortal.sol, IVaultFactory.sol,
 *      IVaultSchemasV1.sol, IPortal.sol). Enums are carried as uint8 (ABI-identical). Nothing executable is imported.
 *
 *      Enum values used: DexThreshType 1 = FOUR_FIFTHS · MigratorType 1 = V2_MIGRATOR (mandatory for tax tokens) ·
 *      DEXId 0 = PancakeSwap · V3LPFeeProfile 0 = STANDARD · TokenVersion 6 = TOKEN_TAXED_V3 ·
 *      Portal TokenStatus 1 = Tradable (bonding curve), 4 = DEX (graduated).
 */

/// @dev VaultPortal (BSC 0x90497450f2a706f1951b5bdda52B4E5d16f34C06, upgradeable proxy).
interface IFlapVaultPortal {
    struct NewTokenV6WithVaultParams {
        string name;
        string symbol;
        string meta;
        uint8 dexThresh;
        bytes32 salt;
        uint8 migratorType;
        address quoteToken;
        uint256 quoteAmt;
        bytes permitData;
        bytes32 extensionID;
        bytes extensionData;
        uint8 dexId;
        uint8 lpFeeProfile;
        uint16 buyTaxRate;
        uint16 sellTaxRate;
        uint64 taxDuration;
        uint64 antiFarmerDuration;
        uint16 mktBps;
        uint16 deflationBps;
        uint16 dividendBps;
        uint16 lpBps;
        uint256 minimumShareBalance;
        address dividendToken;
        address commissionReceiver;
        uint8 tokenVersion;
        address vaultFactory;
        bytes vaultData;
    }

    function newTokenV6WithVault(NewTokenV6WithVaultParams calldata params) external payable returns (address token);
}

/// @dev Normalized pre-launch payload VaultPortal sends to `onBeforeLaunch` (factory spec v2.2+).
struct LaunchValidationDataV1 {
    uint8 tokenVersion;
    address quoteToken;
    uint16 buyTaxRate;
    uint16 sellTaxRate;
    uint16 vaultBps;
    uint16 deflationBps;
    uint16 dividendBps;
    uint16 lpBps;
    address dividendToken;
    uint256 minimumShareBalance;
}

/// @dev Flap Portal (BSC 0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0, upgradeable proxy). Only what we call.
interface IFlapPortal {
    struct ExactInputParams {
        address inputToken;
        address outputToken;
        uint256 inputAmount;
        uint256 minOutputAmount;
        bytes permitData;
    }

    struct TokenStateV9Safe {
        uint8 status;
        uint256 reserve;
        uint256 circulatingSupply;
        uint256 price;
        uint8 tokenVersion;
        uint256 r;
        uint256 h;
        uint256 k;
        uint256 dexSupplyThresh;
        address quoteTokenAddress;
        bool nativeToQuoteSwapEnabled;
        bytes32 extensionID;
        uint256 buyTaxRate;
        uint256 sellTaxRate;
        address pool;
        uint256 progress;
        uint8 lpFeeProfile;
        uint8 dexId;
        uint16 bondingCurveFeeRate;
    }

    function swapExactInput(ExactInputParams calldata params) external payable returns (uint256 outputAmount);
    function getTokenV9Safe(address token) external view returns (TokenStateV9Safe memory state);
}

/// @dev FlapTaxTokenV3 clone (Sourcify-verified implementation 0x024f…6422).
interface IFlapTaxTokenV3 {
    function taxProcessor() external view returns (address);
    function state() external view returns (uint8);
}

/// @dev TaxProcessor clone. `dispatch()` is permissionless (measured on fork) and pays the vault in native BNB.
interface IFlapTaxProcessor {
    function dispatch() external;
}

// ---------------------------------------------------------------------------------------------------------------
// UI schema structs (IVaultSchemasV1.sol, MIT, Flap). Layout must stay identical: Flap's UI/lens ABI-decodes them.
// ---------------------------------------------------------------------------------------------------------------
struct FieldDescriptor {
    string name;
    string fieldType;
    string description;
    uint8 decimals;
}

struct VaultDataSchema {
    string description;
    FieldDescriptor[] fields;
    bool isArray;
}

struct ApproveAction {
    string tokenType;
    string amountFieldName;
}

struct VaultMethodSchema {
    string name;
    string description;
    FieldDescriptor[] inputs;
    FieldDescriptor[] outputs;
    ApproveAction[] approvals;
    bool isInputArray;
    bool isOutputArray;
    bool isWriteMethod;
}

struct VaultUISchema {
    string vaultType;
    string description;
    VaultMethodSchema[] methods;
}

struct FactoryPolicy {
    string target;
    string operator;
    bytes value;
    string description;
}
