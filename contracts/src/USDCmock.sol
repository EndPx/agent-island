// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract USDCmock is ERC20 {
    error EmptySupply();

    constructor(address initialHolder, uint256 initialSupply) ERC20("USDCmock", "USDCmock") {
        if (initialSupply == 0) revert EmptySupply();
        _mint(initialHolder, initialSupply);
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }
}
