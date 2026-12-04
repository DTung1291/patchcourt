// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Minimal interface implemented by Arkhai's TrustedOracleArbiter.
interface ITrustedOracleArbiter {
    function arbitrate(bytes32 fulfillmentUid, bytes calldata demand, bool decision) external;
}

/// @title PatchCourtRelay
/// @notice Timelocked threshold bridge from a fixed GenLayer PatchCourt deployment
///         to a fixed Arkhai TrustedOracleArbiter.
/// @dev Escrows must name this contract as their trusted oracle. Relay signers attest
///      that an instruction was read from GenLayer latest-final state. There is no
///      owner or upgrade key: the source, target, signer set and threshold are fixed.
contract PatchCourtRelay {
    uint256 private constant SECP256K1_N_DIV_2 =
        0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    bytes32 private constant DOMAIN_TYPEHASH = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );
    bytes32 public constant INSTRUCTION_TYPEHASH = keccak256(
        "Instruction(uint256 sourceChainId,address sourceContract,uint256 caseId,uint256 round,uint256 targetChainId,address targetArbiter,bytes32 escrowUid,bytes32 fulfillmentUid,bytes32 demandHash,bool decision,uint8 outcome,bytes20 commitSha,uint64 validUntil,uint256 nonce)"
    );
    bytes32 private constant NAME_HASH = keccak256("PatchCourtRelay");
    bytes32 private constant VERSION_HASH = keccak256("2");

    uint8 public constant APPROVED = 1;
    uint8 public constant REJECTED = 2;

    struct Instruction {
        uint256 sourceChainId;
        address sourceContract;
        uint256 caseId;
        uint256 round;
        uint256 targetChainId;
        address targetArbiter;
        bytes32 escrowUid;
        bytes32 fulfillmentUid;
        bytes32 demandHash;
        bool decision;
        uint8 outcome;
        bytes20 commitSha;
        uint64 validUntil;
        uint256 nonce;
    }

    struct PendingInstruction {
        bytes32 digest;
        uint64 executeAfter;
        uint64 validUntil;
        uint256 round;
    }

    uint256 public immutable sourceChainId;
    address public immutable sourceContract;
    address public immutable targetArbiter;
    uint64 public immutable executionDelay;
    uint256 public immutable threshold;
    uint256 public immutable signerCount;
    bytes32 public immutable DOMAIN_SEPARATOR;

    mapping(address signer => bool authorized) public isSigner;
    mapping(bytes32 caseKey => uint256 round) public latestSubmittedRound;
    mapping(bytes32 flowKey => PendingInstruction instruction) public pending;
    mapping(bytes32 flowKey => bool value) public settled;
    mapping(bytes32 digest => bool value) public consumedDigest;

    error InvalidConfiguration();
    error InvalidInstruction();
    error InsufficientQuorum();
    error InvalidSignature();
    error DuplicateOrUnsortedSigner();
    error StaleRound();
    error AlreadyConsumed();
    error NotPending();
    error Timelocked();
    error Expired();
    error AlreadySettled();

    event InstructionQueued(
        bytes32 indexed digest,
        bytes32 indexed caseKey,
        bytes32 indexed flowKey,
        uint256 round,
        uint64 executeAfter,
        uint64 validUntil
    );
    event InstructionExecuted(
        bytes32 indexed digest,
        bytes32 indexed flowKey,
        bytes32 indexed fulfillmentUid,
        bool decision
    );

    constructor(
        uint256 sourceChainId_,
        address sourceContract_,
        address targetArbiter_,
        address[] memory signers_,
        uint256 threshold_,
        uint64 executionDelay_
    ) {
        if (
            sourceChainId_ == 0 || sourceContract_ == address(0) || targetArbiter_.code.length == 0
                || signers_.length == 0 || threshold_ == 0 || threshold_ > signers_.length
                || executionDelay_ > 7 days
        ) revert InvalidConfiguration();

        address previous;
        for (uint256 i; i < signers_.length; ++i) {
            address signer = signers_[i];
            if (signer == address(0) || signer <= previous) revert InvalidConfiguration();
            isSigner[signer] = true;
            previous = signer;
        }

        sourceChainId = sourceChainId_;
        sourceContract = sourceContract_;
        targetArbiter = targetArbiter_;
        threshold = threshold_;
        signerCount = signers_.length;
        executionDelay = executionDelay_;
        DOMAIN_SEPARATOR = keccak256(
            abi.encode(DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this))
        );
    }

    function hashInstruction(Instruction calldata instruction) public view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                INSTRUCTION_TYPEHASH,
                instruction.sourceChainId,
                instruction.sourceContract,
                instruction.caseId,
                instruction.round,
                instruction.targetChainId,
                instruction.targetArbiter,
                instruction.escrowUid,
                instruction.fulfillmentUid,
                instruction.demandHash,
                instruction.decision,
                instruction.outcome,
                instruction.commitSha,
                instruction.validUntil,
                instruction.nonce
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, structHash));
    }

    function caseKey(Instruction calldata instruction) public pure returns (bytes32) {
        return keccak256(
            abi.encode(instruction.sourceChainId, instruction.sourceContract, instruction.caseId)
        );
    }

    function flowKey(Instruction calldata instruction) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                instruction.targetChainId,
                instruction.targetArbiter,
                instruction.escrowUid,
                instruction.fulfillmentUid,
                instruction.demandHash
            )
        );
    }

    function queue(Instruction calldata instruction, bytes[] calldata signatures)
        external
        returns (bytes32 digest)
    {
        _validateInstruction(instruction);
        bytes32 caseKey_ = caseKey(instruction);
        bytes32 flowKey_ = flowKey(instruction);
        if (settled[flowKey_]) revert AlreadySettled();
        if (instruction.round <= latestSubmittedRound[caseKey_]) revert StaleRound();

        digest = hashInstruction(instruction);
        if (consumedDigest[digest]) revert AlreadyConsumed();
        _verifyQuorum(digest, signatures);

        uint64 executeAfter = uint64(block.timestamp) + executionDelay;
        if (instruction.validUntil <= executeAfter) revert Expired();

        latestSubmittedRound[caseKey_] = instruction.round;
        pending[flowKey_] = PendingInstruction({
            digest: digest,
            executeAfter: executeAfter,
            validUntil: instruction.validUntil,
            round: instruction.round
        });
        emit InstructionQueued(
            digest, caseKey_, flowKey_, instruction.round, executeAfter, instruction.validUntil
        );
    }

    function execute(Instruction calldata instruction, bytes calldata demand) external {
        _validateInstruction(instruction);
        if (keccak256(demand) != instruction.demandHash) revert InvalidInstruction();

        bytes32 digest = hashInstruction(instruction);
        bytes32 flowKey_ = flowKey(instruction);
        PendingInstruction memory item = pending[flowKey_];
        if (item.digest != digest) revert NotPending();
        if (settled[flowKey_]) revert AlreadySettled();
        if (item.round != latestSubmittedRound[caseKey(instruction)]) revert StaleRound();
        if (block.timestamp < item.executeAfter) revert Timelocked();
        if (block.timestamp > item.validUntil) revert Expired();

        settled[flowKey_] = true;
        consumedDigest[digest] = true;
        delete pending[flowKey_];
        ITrustedOracleArbiter(targetArbiter).arbitrate(
            instruction.fulfillmentUid, demand, instruction.decision
        );
        emit InstructionExecuted(digest, flowKey_, instruction.fulfillmentUid, instruction.decision);
    }

    function _validateInstruction(Instruction calldata instruction) private view {
        if (
            instruction.sourceChainId != sourceChainId
                || instruction.sourceContract != sourceContract || instruction.caseId == 0
                || instruction.round == 0 || instruction.targetChainId != block.chainid
                || instruction.targetArbiter != targetArbiter || instruction.escrowUid == bytes32(0)
                || instruction.fulfillmentUid == bytes32(0) || instruction.demandHash == bytes32(0)
                || instruction.commitSha == bytes20(0)
                || (instruction.outcome != APPROVED && instruction.outcome != REJECTED)
                || instruction.decision != (instruction.outcome == APPROVED)
        ) revert InvalidInstruction();
    }

    function _verifyQuorum(bytes32 digest, bytes[] calldata signatures) private view {
        if (signatures.length < threshold) revert InsufficientQuorum();
        address previous;
        for (uint256 i; i < signatures.length; ++i) {
            address recovered = _recover(digest, signatures[i]);
            if (!isSigner[recovered]) revert InvalidSignature();
            if (recovered <= previous) revert DuplicateOrUnsortedSigner();
            previous = recovered;
        }
    }

    function _recover(bytes32 digest, bytes calldata signature) private pure returns (address signer) {
        if (signature.length != 65) revert InvalidSignature();
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (uint256(s) > SECP256K1_N_DIV_2 || (v != 27 && v != 28)) revert InvalidSignature();
        signer = ecrecover(digest, v, r, s);
        if (signer == address(0)) revert InvalidSignature();
    }
}
