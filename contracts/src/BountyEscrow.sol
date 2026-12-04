// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

struct BountyConfig {
    bytes32 draftId;
    bytes32 rulesHash;
    address creator;
    address attestor;
    address evaluator;
    uint256 reward;
    uint64 submitUntil;
    uint64 finalizeUntil;
}

contract BountyEscrow is EIP712 {
    using SafeERC20 for IERC20;

    error WrongPhase();
    error InvalidPermit();
    error WrongRevision();
    error InvalidVerdict();

    event EntryRegistered(address indexed wallet, uint64 indexed revision, bytes32 sourceHash, bytes32 identityHash);
    event PrizePaid(address indexed winner, uint64 indexed revision, bytes32 sourceHash, bytes32 reportHash, uint256 amount);
    event Refunded(address indexed treasury, uint256 amount);

    enum State { Open, Paid, Refunded }

    struct Entry {
        uint64 revision;
        bytes32 sourceHash;
        bytes32 identityHash;
    }

    struct EntryPermit {
        address wallet;
        bytes32 identityHash;
        bytes32 sourceHash;
        uint64 revision;
        uint64 deadline;
    }

    struct Verdict {
        bytes32 rulesHash;
        address winner;
        uint64 revision;
        bytes32 sourceHash;
        bytes32 reportHash;
    }

    bytes32 public constant ENTRY_TYPEHASH =
        keccak256("EntryPermit(address wallet,bytes32 identityHash,bytes32 sourceHash,uint64 revision,uint64 deadline)");
    bytes32 public constant VERDICT_TYPEHASH =
        keccak256("Verdict(bytes32 rulesHash,address winner,uint64 revision,bytes32 sourceHash,bytes32 reportHash)");

    IERC20 public immutable token;
    address public immutable treasury;
    address public immutable attestor;
    address public immutable evaluator;
    uint256 public immutable reward;
    uint64 public immutable submitUntil;
    uint64 public immutable finalizeUntil;
    bytes32 public immutable rulesHash;
    State public state;
    mapping(address => Entry) public entries;

    constructor(IERC20 token_, address treasury_, BountyConfig memory config) EIP712("Agent Island Bounty", "1") {
        token = token_;
        treasury = treasury_;
        attestor = config.attestor;
        evaluator = config.evaluator;
        reward = config.reward;
        submitUntil = config.submitUntil;
        finalizeUntil = config.finalizeUntil;
        rulesHash = config.rulesHash;
    }

    function permitDigest(EntryPermit calldata permit) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(ENTRY_TYPEHASH, permit)));
    }

    function verdictDigest(Verdict calldata verdict) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(VERDICT_TYPEHASH, verdict)));
    }

    function submit(EntryPermit calldata permit, bytes calldata signature) external {
        if (state != State.Open || block.timestamp >= submitUntil) revert WrongPhase();
        if (
            permit.wallet != msg.sender || block.timestamp >= permit.deadline ||
            permit.deadline > submitUntil || permit.sourceHash == bytes32(0) || permit.identityHash == bytes32(0)
        ) revert InvalidPermit();
        if (permit.revision != entries[msg.sender].revision + 1) revert WrongRevision();
        if (ECDSA.recover(permitDigest(permit), signature) != attestor) revert InvalidPermit();

        entries[msg.sender] = Entry(permit.revision, permit.sourceHash, permit.identityHash);
        emit EntryRegistered(msg.sender, permit.revision, permit.sourceHash, permit.identityHash);
    }

    function finalize(Verdict calldata verdict, bytes calldata signature) external {
        if (state != State.Open || block.timestamp < submitUntil || block.timestamp >= finalizeUntil) revert WrongPhase();
        if (verdict.rulesHash != rulesHash || verdict.reportHash == bytes32(0)) revert InvalidVerdict();
        Entry storage entry = entries[verdict.winner];
        if (entry.revision == 0 || entry.revision != verdict.revision || entry.sourceHash != verdict.sourceHash) {
            revert WrongRevision();
        }
        if (ECDSA.recover(verdictDigest(verdict), signature) != evaluator) revert InvalidVerdict();

        state = State.Paid;
        token.safeTransfer(verdict.winner, reward);
        emit PrizePaid(verdict.winner, verdict.revision, verdict.sourceHash, verdict.reportHash, reward);
    }

    function refund() external {
        if (state != State.Open || block.timestamp < finalizeUntil) revert WrongPhase();
        state = State.Refunded;
        token.safeTransfer(treasury, reward);
        emit Refunded(treasury, reward);
    }
}
