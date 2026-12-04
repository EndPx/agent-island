// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

// Local test fixture for the application's authorized contract caller.
contract TreasuryFixture {
    address private immutable owner = msg.sender;

    function forward(address target, bytes calldata data) external returns (bytes memory result) {
        require(msg.sender == owner, "Fixture owner required");
        (bool ok, bytes memory output) = target.call(data);
        if (!ok) assembly ("memory-safe") { revert(add(output, 0x20), mload(output)) }
        return output;
    }
}
