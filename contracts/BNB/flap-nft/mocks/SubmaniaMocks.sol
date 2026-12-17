// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// TEST-ONLY mocks for the local (no-fork) Submania suite. Never deploy.

import {IFlapVaultPortal} from "../interfaces/IFlapVaultTypes.sol";

interface IMockSubVaultFactoryLike {
    function newVault(address taxToken, address quoteToken, address creator, bytes calldata vaultData) external returns (address);
}

/// Launched-token stand-in: name/symbol as passed, first-buy tokens minted to the creator (the gate).
contract MockSubLaunchToken {
    string public name;
    string public symbol;
    mapping(address => uint256) public balanceOf;

    constructor(string memory n, string memory s, address firstBuyer, uint256 amt) {
        name = n;
        symbol = s;
        balanceOf[firstBuyer] = amt;
    }

    function transfer(address to, uint256 v) external returns (bool) {
        balanceOf[msg.sender] -= v;
        balanceOf[to] += v;
        return true;
    }
}

/// VaultPortal stand-in for local launch tests: records the meta it received, creates a token (CREATE2 on salt, so a
/// reused salt reverts like Flap's), asks the vault factory for the vault with `creator = msg.sender` (the gate).
contract MockSubVaultPortal {
    string public lastMeta;
    string public lastSymbol;
    address public lastToken;
    uint256 public launches;

    function newTokenV6WithVault(IFlapVaultPortal.NewTokenV6WithVaultParams calldata p) external payable returns (address token) {
        token = address(new MockSubLaunchToken{salt: p.salt}(p.name, p.symbol, msg.sender, msg.value * 1000));
        IMockSubVaultFactoryLike(p.vaultFactory).newVault(token, p.quoteToken, msg.sender, p.vaultData);
        lastMeta = p.meta;
        lastSymbol = p.symbol;
        lastToken = token;
        launches++;
    }
}

/// Flap tax token stand-in: exposes taxProcessor().
contract MockSubTaxToken {
    address public taxProcessor;

    constructor(address p) {
        taxProcessor = p;
    }
}

/// Flap TaxProcessor stand-in: dispatch() pays its whole balance to `market` with a plain call (like Flap: native, all gas).
contract MockSubProcessor {
    address public market;
    bool public revertDispatch;

    function setMarket(address m) external {
        market = m;
    }

    function setRevert(bool r) external {
        revertDispatch = r;
    }

    function dispatch() external {
        require(!revertDispatch, "dispatch off");
        uint256 b = address(this).balance;
        if (b > 0) {
            (bool ok, ) = market.call{value: b}("");
            ok; // Flap ignores ping failures
        }
    }

    receive() external payable {}
}

/// Vault stand-in for NFT hook tests: mode 0 ok, 1 revert, 2 burn all gas.
contract MockSubHookVault {
    uint8 public mode;
    uint256 public calls;
    address public lastFrom;

    function setMode(uint8 m) external {
        mode = m;
    }

    function onNftTransfer(address from) external {
        if (mode == 1) revert("hook off");
        if (mode == 2) {
            while (true) {}
        }
        calls++;
        lastFrom = from;
    }

    function poke() external view {
        if (mode == 1) revert("poke off");
    }
}

interface IMockV2Router {
    function WETH() external pure returns (address);
    function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256, address[] calldata, address, uint256) external payable;
    function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256, uint256, address[] calldata, address, uint256) external;
}

interface IMockERC20 {
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
}

interface IMockFlapPortal {
    struct ExactInputParams {
        address inputToken;
        address outputToken;
        uint256 inputAmount;
        uint256 minOutputAmount;
        bytes permitData;
    }

    function swapExactInput(ExactInputParams calldata params) external payable returns (uint256);
}

/// Sandwich attacker used by the fork tests: buy with msg.value, later sell its WHOLE balance (amount unknown when the
/// block is assembled), BNB back to the owner.
contract MockSubSandwicher {
    address public immutable owner = msg.sender;

    function buyV2(IMockV2Router r, address token) external payable {
        address[] memory p = new address[](2);
        p[0] = r.WETH();
        p[1] = token;
        r.swapExactETHForTokensSupportingFeeOnTransferTokens{value: msg.value}(0, p, address(this), block.timestamp);
    }

    function sellAllV2(IMockV2Router r, address token) external {
        uint256 b = IMockERC20(token).balanceOf(address(this));
        IMockERC20(token).approve(address(r), b);
        address[] memory p = new address[](2);
        p[0] = token;
        p[1] = r.WETH();
        r.swapExactTokensForETHSupportingFeeOnTransferTokens(b, 0, p, owner, block.timestamp);
    }

    function buyCurve(IMockFlapPortal portal, address token) external payable {
        portal.swapExactInput{value: msg.value}(IMockFlapPortal.ExactInputParams(address(0), token, msg.value, 0, ""));
    }

    function sellAllCurve(IMockFlapPortal portal, address token) external {
        uint256 b = IMockERC20(token).balanceOf(address(this));
        IMockERC20(token).approve(address(portal), b);
        portal.swapExactInput(IMockFlapPortal.ExactInputParams(token, address(0), b, 0, ""));
        (bool ok, ) = owner.call{value: address(this).balance}("");
        require(ok, "pay");
    }

    receive() external payable {}
}

/// Account that rejects BNB (seller / claimer that cannot receive).
contract MockSubRejecter {
    bool public accept;

    function setAccept(bool a) external {
        accept = a;
    }

    function exec(address target, bytes calldata data) external payable returns (bytes memory) {
        (bool ok, bytes memory r) = target.call{value: msg.value}(data);
        if (!ok) {
            assembly {
                revert(add(r, 32), mload(r))
            }
        }
        return r;
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }

    receive() external payable {
        require(accept, "no BNB");
    }
}

/// Forced send (no receive(), no sync): selfdestruct still moves the balance after EIP-6780 (Cancun; BSC included).
contract MockSubForceSend {
    constructor(address payable target) payable {
        selfdestruct(target);
    }
}

interface IMockSubNftLike {
    function transferFrom(address from, address to, uint256 tokenId) external;
}

/// Marketplace-style operator / attacker: in ONE tx, force-sends `msg.value` to `vault` (if any) and then moves the NFT
/// as an approved operator (like a third-party marketplace settling a sale) to `to`.
contract MockSubForceThenTransfer {
    function run(address payable vault, IMockSubNftLike nft, address from, address to, uint256 tokenId) external payable {
        if (msg.value != 0) new MockSubForceSend{value: msg.value}(vault);
        nft.transferFrom(from, to, tokenId);
    }
}

/// Records the gas the NFT hook actually receives (gasleft() at entry of onNftTransfer).
contract MockSubGasProbeVault {
    uint256 public seenGas;

    function onNftTransfer(address) external {
        seenGas = gasleft();
    }

    function poke() external {}
}
