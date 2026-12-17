// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ISubmaniaVault} from "./interfaces/ISubmania.sol";

/**
 * @title SubmaniaNFT
 * @notice Unlimited-supply character NFTs. One mint = one character of a `kind` (monkey, cat, …) with a UNIQUE name
 *         chosen by the minter, stored on chain forever and never reusable. Free mint (gas only) against an EIP-712
 *         permit from `mintSigner`: `MintPermit(address to, uint16 kind, string name, uint256 nonce, uint256 deadline)`.
 *         A nonce is consumed only on success (if the name got taken meanwhile, the server may re-sign the same nonce
 *         with another name) and can never mint twice. The domain binds chain id + this contract.
 *
 *         Names: 2–24 bytes of [A-Za-z0-9] with single inner spaces only. Uniqueness key = lowercase, spaces removed
 *         ("Run Cat" == "runcat" == "RUNCAT"). Anything else (unicode, punctuation, look-alikes) is rejected.
 *
 *         Kinds: owner adds / enables / disables them. Optional per-kind cap (0 = unlimited). Rule: once a cap is set
 *         it can only be LOWERED, never to below what is already minted, and never back to unlimited.
 *
 *         Each NFT may launch exactly ONE Flap token through the gate (set once); the token takes the NFT's name. When an
 *         NFT with a vault changes hands, the vault is told (`onNftTransfer(from)`) so revenue accrued so far belongs to
 *         the previous holder. The hook runs under try/catch with a fixed gas budget, so a broken vault can never freeze
 *         the NFT; the transfer reverts only if the caller supplied too little gas for the hook's full budget (otherwise
 *         a buyer could starve the hook on purpose and take the seller's accrued revenue).
 */
contract SubmaniaNFT is ERC721, Ownable2Step, Pausable, EIP712 {
    using ECDSA for bytes32;

    bytes32 public constant MINT_PERMIT_TYPEHASH =
        keccak256("MintPermit(address to,uint16 kind,string name,uint256 nonce,uint256 deadline)");
    uint256 public constant NAME_MIN = 2;
    uint256 public constant NAME_MAX = 24;
    /// Gas handed to `vault.onNftTransfer`. Measured worst case ≈ 40k (BeaconProxy + cold slots); 2x headroom.
    uint256 public constant HOOK_GAS = 100_000;

    struct Kind {
        bool exists;
        bool enabled;
        uint64 cap; // 0 = unlimited
        uint64 minted;
        string label;
    }

    address public mintSigner;
    address public gate;
    uint256 public totalMinted;
    uint16 public kindCount; // kinds are 1..kindCount
    string private _base;
    bool public metadataFrozen;

    mapping(uint16 => Kind) public kinds;
    mapping(uint256 => uint16) public kindOf;
    mapping(uint256 => string) private _names;
    mapping(bytes32 => uint256) public tokenOfNameKey; // normalized-name key → tokenId (0 = free)
    mapping(uint256 => bool) public nonceUsed;
    mapping(uint256 => bool) public launchUsed;
    mapping(uint256 => address) public launchedToken;
    mapping(uint256 => address) public vaultOf;
    /// Incremented on every transfer (not mint); lets the market reject listings made before the NFT left and came back.
    mapping(uint256 => uint256) public transferNonce;

    event MintSignerSet(address indexed signer);
    event GateSet(address indexed gate);
    event BaseURISet(string baseURI);
    event MetadataFrozen();
    event KindAdded(uint16 indexed kind, string label, uint64 cap);
    event KindEnabled(uint16 indexed kind, bool enabled);
    event KindCapSet(uint16 indexed kind, uint64 cap);
    event CharacterMinted(address indexed to, uint256 indexed tokenId, uint16 indexed kind, string name, uint256 nonce);
    event LaunchUsed(uint256 indexed tokenId);
    event LaunchRecorded(uint256 indexed tokenId, address indexed token, address indexed vault);
    event VaultHookFailed(uint256 indexed tokenId, address indexed vault, address indexed from, bytes reason);

    error ZeroAddress();
    error GateAlreadySet();
    error OnlyGate();
    error PermitExpired();
    error InvalidSignature();
    error NonceUsed();
    error UnknownKind();
    error KindDisabled();
    error KindFull();
    error BadCap();
    error InvalidName();
    error NameTaken();
    error MetadataIsFrozen();
    error AlreadyUsed();
    error NotMarkedUsed();
    error AlreadyRecorded();
    error InsufficientGasForHook();

    constructor(string memory name_, string memory symbol_, address mintSigner_, address owner_)
        ERC721(name_, symbol_)
        Ownable(owner_)
        EIP712("SubmaniaNFT", "1")
    {
        if (mintSigner_ == address(0)) revert ZeroAddress();
        mintSigner = mintSigner_;
        emit MintSignerSet(mintSigner_);
    }

    // ------------------------------------------------------------------ mint

    /// @notice Anyone may submit (relayer friendly); the character always goes to `to`.
    function mintWithPermit(address to, uint16 kind, string calldata name, uint256 nonce, uint256 deadline, bytes calldata signature)
        external
        whenNotPaused
        returns (uint256 tokenId)
    {
        if (to == address(0)) revert ZeroAddress();
        if (block.timestamp > deadline) revert PermitExpired();
        if (nonceUsed[nonce]) revert NonceUsed();
        (address rec, ECDSA.RecoverError err, ) = ECDSA.tryRecover(permitDigest(to, kind, name, nonce, deadline), signature);
        if (err != ECDSA.RecoverError.NoError || rec != mintSigner) revert InvalidSignature();

        Kind storage k = kinds[kind];
        if (!k.exists) revert UnknownKind();
        if (!k.enabled) revert KindDisabled();
        if (k.cap != 0 && k.minted >= k.cap) revert KindFull();
        bytes32 key = nameKey(name); // reverts InvalidName
        if (tokenOfNameKey[key] != 0) revert NameTaken();

        tokenId = ++totalMinted;
        nonceUsed[nonce] = true;
        k.minted += 1;
        kindOf[tokenId] = kind;
        _names[tokenId] = name;
        tokenOfNameKey[key] = tokenId;
        emit CharacterMinted(to, tokenId, kind, name, nonce);
        _mint(to, tokenId); // _mint: no receiver callback → no reentrancy here
    }

    function permitDigest(address to, uint16 kind, string calldata name, uint256 nonce, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(
            keccak256(abi.encode(MINT_PERMIT_TYPEHASH, to, kind, keccak256(bytes(name)), nonce, deadline))
        );
    }

    // ------------------------------------------------------------------ names

    function nameOf(uint256 tokenId) external view returns (string memory) {
        _requireOwned(tokenId);
        return _names[tokenId];
    }

    /// @notice True if a name with the same key (case/space-insensitive) exists. Reverts InvalidName for invalid input.
    function nameTaken(string calldata name) external view returns (bool) {
        return tokenOfNameKey[nameKey(name)] != 0;
    }

    function isValidName(string calldata name) public pure returns (bool) {
        bytes calldata b = bytes(name);
        uint256 n = b.length;
        if (n < NAME_MIN || n > NAME_MAX) return false;
        if (b[0] == 0x20 || b[n - 1] == 0x20) return false;
        for (uint256 i; i < n; ++i) {
            bytes1 c = b[i];
            if (c == 0x20) {
                if (b[i - 1] == 0x20) return false; // i > 0 guaranteed (b[0] is not a space)
            } else if (!((c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A))) {
                return false;
            }
        }
        return true;
    }

    /// @notice Uniqueness form: lowercase, spaces removed. Reverts InvalidName for invalid input.
    function normalize(string calldata name) public pure returns (string memory out) {
        if (!isValidName(name)) revert InvalidName();
        bytes calldata b = bytes(name);
        bytes memory o = new bytes(b.length);
        uint256 j;
        for (uint256 i; i < b.length; ++i) {
            bytes1 c = b[i];
            if (c == 0x20) continue;
            if (c >= 0x41 && c <= 0x5A) c = bytes1(uint8(c) + 32);
            o[j++] = c;
        }
        assembly {
            mstore(o, j)
        }
        out = string(o);
    }

    /// @notice keccak256 of `normalize(name)`; the on-chain uniqueness key.
    function nameKey(string calldata name) public pure returns (bytes32) {
        return keccak256(bytes(normalize(name)));
    }

    // ------------------------------------------------------------------ kinds (owner)

    function addKind(string calldata label, uint64 cap) external onlyOwner returns (uint16 kind) {
        kind = ++kindCount;
        kinds[kind] = Kind({exists: true, enabled: true, cap: cap, minted: 0, label: label});
        emit KindAdded(kind, label, cap);
    }

    function setKindEnabled(uint16 kind, bool enabled) external onlyOwner {
        Kind storage k = kinds[kind];
        if (!k.exists) revert UnknownKind();
        k.enabled = enabled;
        emit KindEnabled(kind, enabled);
    }

    /// @notice Cap can only go down: non-zero, >= already minted, and <= the current cap if one is set.
    function setKindCap(uint16 kind, uint64 cap) external onlyOwner {
        Kind storage k = kinds[kind];
        if (!k.exists) revert UnknownKind();
        if (cap == 0 || cap < k.minted || (k.cap != 0 && cap > k.cap)) revert BadCap();
        k.cap = cap;
        emit KindCapSet(kind, cap);
    }

    // ------------------------------------------------------------------ gate hooks

    /// @notice Gate marks the NFT used BEFORE it calls Flap (one NFT → one token, ever).
    function markLaunchUsed(uint256 tokenId) external {
        if (msg.sender != gate) revert OnlyGate();
        _requireOwned(tokenId);
        if (launchUsed[tokenId]) revert AlreadyUsed();
        launchUsed[tokenId] = true;
        emit LaunchUsed(tokenId);
    }

    function setLaunch(uint256 tokenId, address token, address vault) external {
        if (msg.sender != gate) revert OnlyGate();
        if (!launchUsed[tokenId]) revert NotMarkedUsed();
        if (launchedToken[tokenId] != address(0)) revert AlreadyRecorded();
        if (token == address(0) || vault == address(0)) revert ZeroAddress();
        launchedToken[tokenId] = token;
        vaultOf[tokenId] = vault;
        emit LaunchRecorded(tokenId, token, vault);
    }

    // ------------------------------------------------------------------ transfer hook

    function _update(address to, uint256 tokenId, address auth) internal override returns (address from) {
        from = super._update(to, tokenId, auth);
        if (from != address(0)) {
            unchecked {
                ++transferNonce[tokenId];
            }
            address vault = vaultOf[tokenId];
            if (vault != address(0) && to != address(0)) {
                // EIP-150: the callee gets at most 63/64 of what is left. Require enough for the full budget so the
                // hook can only fail for a genuine vault fault, never because the caller starved it.
                if (gasleft() < (HOOK_GAS * 64) / 63 + 5_000) revert InsufficientGasForHook();
                try ISubmaniaVault(vault).onNftTransfer{gas: HOOK_GAS}(from) {}
                catch (bytes memory reason) {
                    emit VaultHookFailed(tokenId, vault, from, reason);
                }
            }
        }
    }

    // ------------------------------------------------------------------ admin

    function setGate(address gate_) external onlyOwner {
        if (gate_ == address(0)) revert ZeroAddress();
        if (gate != address(0)) revert GateAlreadySet();
        gate = gate_;
        emit GateSet(gate_);
    }

    function setMintSigner(address signer) external onlyOwner {
        if (signer == address(0)) revert ZeroAddress();
        mintSigner = signer;
        emit MintSignerSet(signer);
    }

    function pauseMint() external onlyOwner {
        _pause();
    }

    function unpauseMint() external onlyOwner {
        _unpause();
    }

    function setBaseURI(string calldata baseURI_) external onlyOwner {
        if (metadataFrozen) revert MetadataIsFrozen();
        _base = baseURI_;
        emit BaseURISet(baseURI_);
    }

    function freezeMetadata() external onlyOwner {
        if (metadataFrozen) revert MetadataIsFrozen();
        metadataFrozen = true;
        emit MetadataFrozen();
    }

    function _baseURI() internal view override returns (string memory) {
        return _base;
    }
}
