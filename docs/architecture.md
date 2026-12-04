# Architecture

```text
GitHub commit-pinned evidence
             |
             v
PatchCourt on GenLayer StudioNet
  - binds Arkhai escrow + fulfillment UIDs
  - fetches evidence through GitHub Contents API at the submitted SHA
  - leader produces criterion-level judgments
  - validators independently re-evaluate and compare semantic decisions
  - stores APPROVED / REJECTED / INCONCLUSIVE
             |
             v final APPROVED or REJECTED only
get_arbitration_instruction(case_id)
             |
             v
Browser / PatchCourt bridge
  - reads GenLayer latest-final state
  - matches network + escrow + fulfillment + demand context
             |
             v Relay v2
M-of-N EIP-712 authorization
  - immutable source, target, signer set and threshold
  - timelock, expiry, round monotonicity and replay protection
             |
             v permissionless execute
Arkhai NLA trusted-oracle contract -> EAS arbitration decision
             |
             v
Arkhai escrow collect / refund path
```

## Why GenLayer is necessary

Tests can prove deterministic behavior, but they cannot reliably decide whether
a patch satisfies a natural-language requirement such as “the migration is
backward compatible and documented.” PatchCourt places that semantic judgment
inside GenLayer consensus. The Arkhai escrow consumes only the finalized binary
instruction; it does not trust a single off-chain LLM.

## Integration boundary

PatchCourt never holds funds. Arkhai owns the escrow, fulfillment and settlement
attestations. PatchCourt owns the evidence policy and semantic verdict. Their
immutable UIDs are stored together before adjudication so the bridge cannot
silently substitute another escrow or fulfillment.

The shared relay builder re-runs those checks before producing EIP-712 typed
data. Its verdict is not a user input: it is the boolean in the matching
latest-final instruction. Relay v2 reduces the original single-key trust
boundary to a fixed M-of-N signer quorum and makes execution permissionless.
It does not provide an Ethereum-native proof of GenLayer finality; see
[`threat-model.md`](threat-model.md).
