// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {BountyConfig, BountyEscrow} from "./BountyEscrow.sol";

contract BountyFactory {
    using SafeERC20 for IERC20;

    error UnauthorizedTreasury();
    error InvalidConfiguration();
    error DuplicateDraft();
    error IncompleteFunding();

    event BountyCreated(bytes32 indexed draftId, address indexed escrow, address indexed creator,
        bytes32 rulesHash, address token, uint256 reward, uint64 submitUntil, uint64 finalizeUntil);

    IERC20 public immutable token;
    address public immutable treasury;
    mapping(bytes32 => address) public childOf;

    constructor(IERC20 token_, address treasury_) {
        if (address(token_).code.length == 0 || treasury_.code.length == 0) revert InvalidConfiguration();
        token = token_;
        treasury = treasury_;
    }

    function createFunded(BountyConfig calldata config) external returns (address escrow) {
        if (msg.sender != treasury) revert UnauthorizedTreasury();
        if (childOf[config.draftId] != address(0)) revert DuplicateDraft();
        if (
            config.draftId == bytes32(0) || config.rulesHash == bytes32(0) || config.creator == address(0) ||
            config.attestor == address(0) || config.evaluator == address(0) || config.attestor == config.evaluator ||
            config.reward == 0 || block.timestamp >= config.submitUntil || config.submitUntil >= config.finalizeUntil
        ) revert InvalidConfiguration();

        escrow = address(new BountyEscrow(token, treasury, config));
        childOf[config.draftId] = escrow;
        uint256 beforeFunding = token.balanceOf(escrow);
        token.safeTransferFrom(treasury, escrow, config.reward);
        if (token.balanceOf(escrow) - beforeFunding != config.reward) revert IncompleteFunding();

        emit BountyCreated(config.draftId, escrow, config.creator, config.rulesHash, address(token),
            config.reward, config.submitUntil, config.finalizeUntil);
    }
}
