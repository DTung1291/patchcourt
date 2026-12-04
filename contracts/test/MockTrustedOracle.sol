// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

contract MockTrustedOracle {
    address public lastOracle;
    bytes32 public lastFulfillmentUid;
    bytes32 public lastDemandHash;
    bool public lastDecision;
    uint256 public calls;

    function arbitrate(bytes32 fulfillmentUid, bytes calldata demand, bool decision) external {
        lastOracle = msg.sender;
        lastFulfillmentUid = fulfillmentUid;
        lastDemandHash = keccak256(demand);
        lastDecision = decision;
        ++calls;
    }
}
