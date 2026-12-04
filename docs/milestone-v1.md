# Milestone v1 submission

## Title

PatchCourt Relay v2 — threshold-authorized, replay-safe settlement

## Changes & Improvements (under 1,000 characters)

PatchCourt now includes Relay v2, a deployable Solidity gateway replacing the
single-wallet relay with immutable M-of-N EIP-712 authorization. Signatures bind
the GenLayer source, case and round; target chain and Arkhai arbiter; escrow and
fulfillment UIDs; exact demand hash; verdict; evidence SHA; expiry and nonce. A
timelocked queue enables inspection before permissionless execution. The
contract rejects unauthorized or duplicate signers, insufficient quorum,
contradictory verdicts, stale or superseded rounds, expiry, context mismatch,
replay and double settlement. It has no owner, upgrade key or signer-rotation
backdoor. Shared TypeScript builders re-run live Arkhai context checks before
producing typed data. A pinned compiler emits reviewable ABI/bytecode; unit and
local-EVM tests deploy the relay and prove its fail-closed paths. Updated
architecture and threat-model docs state the remaining quorum trust explicitly.

## Evidence

- GitHub repository: `https://github.com/DTung1291/patchcourt`
- Primary diff: link the immutable commit or pull request containing Relay v2.
- Contract: add the finalized Sepolia explorer link only after deployment.
- Test run: link the passing GitHub Actions job for the immutable commit.

Do not submit this text until the implementation commit is pushed and CI is
green. If a Sepolia deployment is included in the claim, its finalized address
and transaction must also be committed in a deployment manifest.
