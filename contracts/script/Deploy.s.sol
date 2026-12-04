// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {USDCmock} from "../src/USDCmock.sol";
import {BountyFactory} from "../src/BountyFactory.sol";

interface DeployVm {
    function envAddress(string calldata) external view returns (address);
    function envUint(string calldata) external view returns (uint256);
    function startBroadcast() external;
    function stopBroadcast() external;
}

contract Deploy {
    DeployVm private constant vm = DeployVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function run() external returns (USDCmock token, BountyFactory factory) {
        require(block.chainid == vm.envUint("EXPECTED_CHAIN_ID"), "Wrong chain");
        address treasury = vm.envAddress("GOVERNED_ACCOUNT");
        require(treasury.code.length > 0, "Treasury must be an existing contract");
        uint256 supply = vm.envUint("USDCMOCK_SUPPLY_ATOMIC");
        vm.startBroadcast();
        token = new USDCmock(treasury, supply);
        factory = new BountyFactory(IERC20(address(token)), treasury);
        vm.stopBroadcast();
    }
}
