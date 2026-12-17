// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IFlapPortal} from "./interfaces/IFlapVaultTypes.sol";

interface IPancakeV2RouterB {
    function WETH() external pure returns (address);
    function factory() external pure returns (address);
    function swapExactETHForTokensSupportingFeeOnTransferTokens(
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external payable;
}

interface IPancakeV2FactoryB {
    function getPair(address a, address b) external view returns (address);
}

interface IPancakeV2PairB {
    function getReserves() external view returns (uint112, uint112, uint32);
    function token0() external view returns (address);
}

/**
 * @title SubmaniaBurner
 * @notice Single global sink for the burn share of every Submania vault. `buybackBurn()` is permissionless and needs no
 *         trust in the caller: the spend per call is capped and calls are rate limited, so a sandwich around it cannot
 *         recover the attacker's own round-trip cost (main token tax both ways + LP fee). Bought tokens go to 0x…dEaD.
 *
 *         - main token graduated (Flap Portal status 4): spend ≤ capBps of the main V2 pair's WBNB reserve, read in the
 *           same call (a front-run that grows the reserve also grows the cap proportionally — the ratio, which is what
 *           decides sandwich profit, stays ≤ capBps).
 *         - main token on the Flap curve (status 1): spend ≤ curveCap BNB per call, bought via the Portal, then sent
 *           to dead (transfers to dead are allowed in BondingCurve state; measured on fork).
 *         - `mainToken` is set once by the owner; until then BNB simply accumulates.
 *
 *         Same-block guard (graduated path): if the main pair's reserves were already updated in this block
 *         (`blockTimestampLast == block.timestamp`), the call reverts. A sandwich's front-run must land in the same block
 *         BEFORE our buy, so it always trips this guard — including the atomic flash-loan variant (buy + buybackBurn +
 *         sell in one tx). Measured before the guard: the reserve-relative cap grows with the attacker's front-run
 *         (10x-reserve front-run → burner spent 11% of the pre-attack reserve) and the attacker's loss shrank from
 *         -4.7% to -0.95% of size as the front-run grew — trending toward profit at flash-loan sizes.
 *
 *         Keeper by default: only `keeper` (non-zero, set in the constructor, rotatable by the owner) may call, unless
 *         nobody has bought back for KEEPER_GRACE since the later of the last buyback / keeper change (then anyone may —
 *         the BNB can never be stuck behind a dead keeper). Defaults: 25 bps of the WBNB reserve per call, 1 call/hour.
 */
contract SubmaniaBurner is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;
    uint8 internal constant STATUS_TRADABLE = 1;
    uint8 internal constant STATUS_DEX = 4;

    uint256 public constant MIN_INTERVAL_LO = 30;
    uint256 public constant MIN_INTERVAL_HI = 1 days;
    uint16 public constant CAP_BPS_HI = 200;
    uint256 public constant CURVE_CAP_LO = 0.001 ether;
    uint256 public constant CURVE_CAP_HI = 1 ether;
    uint256 public constant KEEPER_GRACE = 1 days;

    IFlapPortal public immutable portal;
    IPancakeV2RouterB public immutable router;
    address public immutable wbnb;
    IPancakeV2FactoryB public immutable v2Factory;

    address public mainToken;
    uint256 public minInterval = 3600;
    uint16 public capBps = 25;
    uint256 public curveCap = 0.05 ether;
    uint256 public lastBuyback;
    uint256 public totalSpent;
    uint256 public totalBurned;
    address public keeper;
    uint256 public keeperSetAt;

    event Received(address indexed from, uint256 amount);
    event MainTokenSet(address indexed token);
    event KeeperSet(address indexed keeper);
    event ParamsSet(uint256 minInterval, uint16 capBps, uint256 curveCap);
    event BuybackBurn(address indexed caller, uint256 bnbSpent, uint256 tokensBurned, bool viaCurve);

    error ZeroAddress();
    error MainTokenAlreadySet();
    error MainTokenNotSet();
    error NotFlapBnbToken();
    error TooSoon(uint256 nextAt);
    error NothingToSpend();
    error NotTradable(uint8 status);
    error NoPair();
    error OutOfBounds();
    error NothingBurned();
    error PoolMovedThisBlock();
    error OnlyKeeper();

    constructor(IFlapPortal portal_, IPancakeV2RouterB router_, address keeper_, address owner_) Ownable(owner_) {
        if (address(portal_) == address(0) || address(router_) == address(0) || keeper_ == address(0)) revert ZeroAddress();
        keeper = keeper_;
        keeperSetAt = block.timestamp;
        emit KeeperSet(keeper_);
        portal = portal_;
        router = router_;
        wbnb = router_.WETH();
        v2Factory = IPancakeV2FactoryB(router_.factory());
    }

    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    function setMainToken(address token) external onlyOwner {
        if (token == address(0)) revert ZeroAddress();
        if (mainToken != address(0)) revert MainTokenAlreadySet();
        IFlapPortal.TokenStateV9Safe memory st = portal.getTokenV9Safe(token);
        if ((st.status != STATUS_TRADABLE && st.status != STATUS_DEX) || st.quoteTokenAddress != address(0)) {
            revert NotFlapBnbToken();
        }
        mainToken = token;
        emit MainTokenSet(token);
    }

    function setParams(uint256 minInterval_, uint16 capBps_, uint256 curveCap_) external onlyOwner {
        if (minInterval_ < MIN_INTERVAL_LO || minInterval_ > MIN_INTERVAL_HI) revert OutOfBounds();
        if (capBps_ == 0 || capBps_ > CAP_BPS_HI) revert OutOfBounds();
        if (curveCap_ < CURVE_CAP_LO || curveCap_ > CURVE_CAP_HI) revert OutOfBounds();
        minInterval = minInterval_;
        capBps = capBps_;
        curveCap = curveCap_;
        emit ParamsSet(minInterval_, capBps_, curveCap_);
    }

    function setKeeper(address keeper_) external onlyOwner {
        if (keeper_ == address(0)) revert ZeroAddress();
        keeper = keeper_;
        keeperSetAt = block.timestamp; // grace counts from the later of this and the last buyback
        emit KeeperSet(keeper_);
    }

    /// @notice The BNB the next `buybackBurn()` would spend (0 if not callable yet).
    function nextSpend() public view returns (uint256 spend, bool viaCurve) {
        address main = mainToken;
        if (main == address(0) || block.timestamp < lastBuyback + minInterval) return (0, false);
        uint256 bal = address(this).balance;
        uint8 status = portal.getTokenV9Safe(main).status;
        if (status == STATUS_TRADABLE) {
            spend = bal < curveCap ? bal : curveCap;
            viaCurve = true;
        } else if (status == STATUS_DEX) {
            address pair = v2Factory.getPair(main, wbnb);
            if (pair == address(0)) return (0, false);
            (uint112 r0, uint112 r1, uint32 tsLast) = IPancakeV2PairB(pair).getReserves();
            if (tsLast == uint32(block.timestamp)) return (0, false); // pool moved in this block
            uint256 wbnbReserve = IPancakeV2PairB(pair).token0() == wbnb ? r0 : r1;
            uint256 cap = (wbnbReserve * capBps) / 10_000;
            spend = bal < cap ? bal : cap;
        }
    }

    function buybackBurn() external nonReentrant returns (uint256 spent, uint256 burned) {
        address main = mainToken;
        if (main == address(0)) revert MainTokenNotSet();
        if (msg.sender != keeper) {
            uint256 lastActive = lastBuyback > keeperSetAt ? lastBuyback : keeperSetAt;
            if (block.timestamp < lastActive + KEEPER_GRACE) revert OnlyKeeper();
        }
        uint256 next = lastBuyback + minInterval;
        if (block.timestamp < next) revert TooSoon(next);
        uint8 status = portal.getTokenV9Safe(main).status;
        if (status != STATUS_TRADABLE && status != STATUS_DEX) revert NotTradable(status);
        if (status == STATUS_DEX) {
            address pair = v2Factory.getPair(main, wbnb);
            if (pair == address(0)) revert NoPair();
            (, , uint32 tsLast) = IPancakeV2PairB(pair).getReserves();
            if (tsLast == uint32(block.timestamp)) revert PoolMovedThisBlock();
        }
        bool viaCurve;
        (spent, viaCurve) = nextSpend();
        if (spent == 0) revert NothingToSpend();
        lastBuyback = block.timestamp;
        totalSpent += spent;

        uint256 dead0 = IERC20(main).balanceOf(DEAD);
        if (viaCurve) {
            uint256 got = portal.swapExactInput{value: spent}(
                IFlapPortal.ExactInputParams({
                    inputToken: address(0),
                    outputToken: main,
                    inputAmount: spent,
                    minOutputAmount: 1,
                    permitData: ""
                })
            );
            IERC20(main).safeTransfer(DEAD, got);
        } else {
            address[] memory path = new address[](2);
            path[0] = wbnb;
            path[1] = main;
            router.swapExactETHForTokensSupportingFeeOnTransferTokens{value: spent}(1, path, DEAD, block.timestamp);
        }
        burned = IERC20(main).balanceOf(DEAD) - dead0;
        if (burned == 0) revert NothingBurned();
        totalBurned += burned;
        emit BuybackBurn(msg.sender, spent, burned, viaCurve);
    }
}
