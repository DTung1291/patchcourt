# Threat model

| Threat | Control |
| --- | --- |
| Branch or tag changes after submission | Only full 40-character SHA file URLs are accepted. |
| URL SHA differs from submitted SHA | Submission reverts before state is written. |
| GitHub returns an error or different canonical ref | Verdict becomes INCONCLUSIVE; no Arkhai instruction exists. |
| Evidence contains prompt injection | Evidence is bounded and explicitly treated as untrusted data. |
| One LLM approves incorrectly | Validators independently evaluate; only criterion decisions are compared. |
| Malformed LLM JSON | Strict shape normalization fails closed to INCONCLUSIVE. |
| Reuse of one escrow in multiple cases | `escrow_cases` enforces a unique escrow UID. |
| Bridge flips APPROVE to REJECT | Schema requires `decision` to match the final `outcome`. |
| Bridge settles an unclear case | INCONCLUSIVE and revision states cannot produce an instruction. |
| Browser reads pending or stale GenLayer state | Settlement reads `get_arbitration_instruction` with `LATEST_FINAL`; a non-final case produces no instruction and fails closed. |
| Instruction belongs to another flow | Before relay and collection, the browser re-fetches both attestations and requires the instruction network, escrow UID, fulfillment UID, fulfillment `refUID`, and unrevoked status to match. |
| Escrow demand or signer changes | The live encoded demand and its inner decision context must equal the context saved when arbitration was requested, and the connected wallet must be the oracle named in that demand. |
| Claiming settlement without an Arkhai tx | PatchCourt never records or claims cross-chain settlement. Evidence must include the Arkhai attestation transaction. |
| One relay key is compromised | Relay v2 requires a fixed M-of-N signer quorum over EIP-712 typed data. |
| A signature is reused for another case, chain or escrow | The domain and instruction bind the relay, both chains, source and target contracts, case, round, both UIDs, demand hash, verdict, commit SHA, expiry and nonce. |
| Duplicate signatures inflate quorum | Recovered signers must be authorized, unique and strictly ordered. |
| A signed round is replayed | Digests and flows are consumed once; source-case rounds are monotonic. |
| An older pending round executes after a revision | Execution rechecks the source case's latest queued round and rejects superseded instructions. |
| A valid instruction is held indefinitely | Queue-to-execute timelock and signed expiry bound its execution window. Anyone may execute after the delay. |

## Remaining authority

Relay v2 removes the original individual oracle wallet from newly created
escrows that name the relay contract. It does not verify a GenLayer finality
proof on Ethereum: the configured M-of-N signers still attest that the typed
instruction matches `LATEST_FINAL`. A quorum can collude to authorize a false
instruction or withhold signatures. Once quorum authorization is queued,
execution itself is permissionless and cannot be blocked by one executor.

The signer set, threshold, source, target and delay are immutable, eliminating
an administrator override but also preventing key rotation. A production
deployment should use operationally independent signers and a threshold that
tolerates loss without allowing one party to decide. Replacing this assumption
requires an Arkhai arbiter that verifies GenLayer finalized-state proofs on-chain.

Existing escrows that name the first-release wallet retain that wallet's
authority. Only new escrows whose encoded oracle is the deployed Relay v2
contract receive quorum enforcement.
