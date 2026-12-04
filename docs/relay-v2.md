# PatchCourt Relay v2

Relay v2 replaces the first release's single-wallet settlement authority with a
deployable, immutable threshold gateway. Arkhai escrows name the deployed
`PatchCourtRelay` as their trusted oracle; no individual relayer can settle them.

## Trust model

The relay does not prove GenLayer finality on Ethereum. Instead, an explicitly
configured quorum attests that it read the matching PatchCourt instruction from
GenLayer `LATEST_FINAL`. This reduces one-key authority to an M-of-N assumption
and makes every authorization independently inspectable, but the quorum can
still collude or refuse to sign. The constructor fixes all security-critical
configuration. There is no owner, upgrade key or signer-rotation method.

Each EIP-712 signature covers:

- GenLayer source chain, PatchCourt contract, case ID and round;
- Ethereum target chain and Arkhai arbiter contract;
- escrow UID, fulfillment UID and `keccak256` of the exact demand context;
- APPROVED/REJECTED decision, evidence commit SHA, expiry and nonce.

The shared `buildRelayInstruction` helper first applies the original live-flow
guards: network, escrow and fulfillment UIDs, fulfillment `refUID`, revocation
status, encoded demand, demand context and configured relay address must match.

## State transitions

```text
GenLayer LATEST_FINAL instruction + live Arkhai context
                         |
                         v
                 M-of-N EIP-712 signatures
                         |
                         v
     queue -> timelocked pending -> permissionless execute
                    |                         |
          newer round supersedes      one Arkhai decision
```

`queue` verifies every signature and records the highest round for the source
case. `execute` is permissionless after the observation delay, but only before
expiry. It recomputes every binding, requires the exact demand bytes, rejects a
superseded round, marks the flow and digest consumed, then calls Arkhai. A revert
from Arkhai reverts the state change as well.

## Build and test

```bash
bun install --frozen-lockfile
bun run build:relay
bun run test:relay
bun run typecheck
```

The build uses pinned Solidity `0.8.30` with optimizer and IR enabled. Generated
ABI and bytecode are committed under `artifacts/` so reviewers can inspect the
deployable output. The end-to-end suite deploys both the relay and a mock Arkhai
oracle to an isolated Ganache EVM.

Focused checks cover insufficient quorum, an unauthorized signer, duplicate
signatures, contradictory outcomes, exact EIP-712 context binding, timelock,
mismatched demand bytes, stale rounds, superseded pending rounds, replay and
one-time execution.

## Deployment inputs

For Ethereum Sepolia, deploy with:

1. GenLayer source chain ID `61999`.
2. Finalized PatchCourt source contract
   `0x6504cd96933D2C5E5d2cEFb9D6bcB4aAef2B2583`.
3. Arkhai Sepolia TrustedOracleArbiter from the pinned Alkahest release.
4. Strictly ascending relayer addresses, a threshold, and an observation delay.

Do not publish a deployment manifest until its receipt is finalized. New escrows
must encode the deployed relay address as their oracle; existing escrows that
name a wallet cannot be retrofitted.
