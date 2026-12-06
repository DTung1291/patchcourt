# PatchCourt

Public source: https://github.com/DTung1291/patchcourt

Live demo: https://patchcourt.vercel.app

Final 44-second video: https://patchcourt.vercel.app/patchcourt-demo-44s.mp4

**AI-adjudicated Git escrow for Internet Court.** PatchCourt connects Arkhai
Natural Language Agreement escrows to GenLayer consensus over immutable GitHub
evidence.

An Arkhai escrow defines the obligation and locks the reward. A worker submits a
fulfillment attestation plus a commit-pinned GitHub evidence file. GenLayer
validators independently decide whether every natural-language acceptance
criterion is satisfied. Only a finalized APPROVED or REJECTED verdict can be
relayed to the Arkhai oracle.

## Why this is not a thin LLM wrapper

- Arkhai escrow and fulfillment UIDs are bound on-chain before review.
- Evidence is fetched from GitHub's Contents API using the submitted full SHA.
- Mutable URLs, SHA mismatches, HTTP failures and canonical-ref mismatches fail closed.
- Leader and validators independently evaluate the evidence and compare ordered criterion decisions.
- Deterministic state separates revision, terminal verdict and settlement-instruction states.
- The bridge refuses malformed, contradictory or inconclusive instructions.

## Local verification

```bash
chmod +x scripts/check.sh
./scripts/check.sh
python3 scripts/arkhai_bridge.py examples/approved-instruction.json
bun install
bun test
```

### OKX browser-wallet flow

The reproducible Sepolia interface signs exclusively through the OKX injected
provider. It never accepts, reads or stores a seed phrase or private key.

```bash
bun install
bun run okx
# Open http://127.0.0.1:4188 and enable OKX site access.
```

The numbered interface deploys an Alkahest test ERC-20, creates the NLA escrow,
runs commit/reveal fulfillment and requests arbitration. For settlement, enter
the matching PatchCourt case ID. The browser reads StudioNet latest-final state,
re-fetches the Sepolia attestations, and verifies the network, both UIDs,
fulfillment `refUID`, demand context and oracle wallet before it exposes the
wallet confirmation. There is no manual verdict selector. Flow identifiers and
the random reveal salt stay in browser local storage so a wallet reload can
resume safely.

The bridge is dry-run by default. Live relay requires the official Arkhai `nla`
CLI and an oracle wallet:

```bash
npm install -g nla
nla network
bun run bridge -- --contract 0x6504cd96933D2C5E5d2cEFb9D6bcB4aAef2B2583 --case-id 1
# Review the latest-final instruction, then explicitly add --execute.
```

## Relay v2 milestone

The repository now includes a deployable Solidity threshold gateway for new
escrows. It replaces individual-wallet settlement authority with immutable
M-of-N EIP-712 authorization, a timelocked queue, signed expiry, monotonic case
rounds and one-time flow/digest consumption. Every authorization binds the
GenLayer source, target chain and Arkhai arbiter, both attestation UIDs, exact
demand hash, verdict and evidence SHA. There is no owner or upgrade key.

```bash
bun install --frozen-lockfile
bun run build:relay
bun run test:relay
```

The end-to-end suite deploys the relay and a mock Arkhai oracle on an isolated
local EVM. See [`docs/relay-v2.md`](docs/relay-v2.md) for its state machine,
deployment inputs and remaining quorum assumption. The existing public demo
escrow predates Relay v2 and remains evidence of the accepted v0 integration;
it is not represented as a quorum-secured settlement.

### Case 2 immutable evidence manifest

This section is intentionally self-contained because PatchCourt validators judge
the single commit-pinned evidence file, not unlisted repository content. The
implementation references below are part of the same immutable Git commit as
this README.

**1. Complete EIP-712 authorization binding.**
`contracts/PatchCourtRelay.sol` defines the exact signed `Instruction` as:
`sourceChainId`, `sourceContract`, `caseId`, `round`, `targetChainId`,
`targetArbiter`, `escrowUid`, `fulfillmentUid`, `demandHash`, `decision`,
`outcome`, `commitSha`, `validUntil`, and `nonce`. The EIP-712 domain additionally
binds the target chain ID and verifying relay address. `decision` must correspond
to `APPROVED` or `REJECTED`; zero UIDs, an invalid commit SHA, the wrong source,
target, arbiter, chain, or an expired authorization revert. The constructor fixes
the supplied GenLayer source, target Arkhai arbiter, sorted signer set, threshold,
and delay as immutable configuration. The browser deployment path supplies two
distinct signers and threshold `2`, producing the claimed immutable 2-of-2
gateway. There is no owner, proxy, upgrade key, or signer-rotation function. The
pinned deployable output is
`artifacts/PatchCourtRelay.json`; `bun run build:relay` regenerates it from source.

**2. Quorum, queue, rounds, and replay controls.**
`queue` recovers every signature from the context-bound digest, requires each
recovered address to be an authorized signer, and requires recovered signers to
be unique and strictly ordered, so duplicates cannot inflate the 2-of-2 quorum.
It rejects insufficient quorum, stale rounds, settled flows, and consumed
digests. A higher round updates `latestSubmittedRound` for the source
chain/source contract/case tuple and thereby supersedes any older pending round.
`execute` is permissionless only after `executeAfter`, before signed
`validUntil`, and only with the exact demand bytes whose hash was signed. It
rechecks the latest round, marks both the digest and target flow consumed before
calling Arkhai, and transaction rollback preserves those guards if the external
call fails. A digest or flow therefore cannot execute twice.

**3. Latest-final browser settlement checks.**
`src/settlement.ts` reads `get_arbitration_instruction(caseId)` with GenLayer's
`LATEST_FINAL` transaction variant and rejects a returned case ID mismatch,
non-final outcome, contradictory decision, malformed UID, or malformed SHA.
Before arbitration or settlement, `web/app.ts` and `assertSettlementContext`
re-fetch live Sepolia attestations and require all of the following to match:
network, escrow UID, fulfillment UID, fulfillment `refUID`, unrevoked escrow and
fulfillment, exact live encoded demand, exact inner demand context, and the
oracle named by that demand. The UI has no manual verdict override: the boolean
sent to Arkhai comes only from the matching latest-final PatchCourt instruction.
For Relay v2, the demand oracle is the deployed relay and the connected account
must be an authorized relay signer before it may add a signature. For the older
v0 demo only, the named oracle wallet retains unilateral Sepolia arbitration
authority; that legacy trust is not described as Relay v2 security.

**4. Focused executable checks.**

- `tests/relay.test.ts` proves exact latest-final/live-context construction,
  deterministic typed-data binding, authorized unique quorum, and fail-closed
  contradictory or malformed finality fields.
- `tests/bridge.test.ts` proves non-final instructions, mismatched network,
  escrow/fulfillment/refUID, changed demand context, revoked attestations, and a
  different oracle cannot settle.
- `tests/relay.e2e.test.ts` deploys the pinned relay and mock arbiter, then proves
  insufficient and unauthorized quorum rejection, the timelock, exact demand,
  stale round rejection, signed context mismatch, superseded pending rounds,
  signed expiry, replay rejection, and double-settlement rejection.
- `tests/contract/test_patchcourt.py` proves immutable GitHub SHA/ref handling,
  criterion-level consensus, validator disagreement preserving pending state,
  and the absence of a settlement instruction for an inconclusive round.

Run `bun run build:relay && bun run test:relay` plus
`python3 -m unittest discover -s tests/contract` from a fresh checkout. The
security boundary and the remaining signer-quorum authority are documented in
`docs/threat-model.md`; the complete state machine is in `docs/relay-v2.md`.

## Repository map

- `contracts/patchcourt.py` — deployable GenLayer Intelligent Contract.
- `contracts/PatchCourtRelay.sol` — immutable M-of-N Arkhai settlement gateway.
- `artifacts/PatchCourtRelay.json` — pinned compiler ABI and deployable bytecode.
- `src/settlement.ts` — shared latest-final instruction and live-flow guards.
- `src/bridge.ts` — latest-final PatchCourt-to-Arkhai CLI relay.
- `scripts/arkhai_bridge.py` — offline schema validator for saved test fixtures.
- `skills/patchcourt/SKILL.md` — reproducible agent interface.
- `tests/` — state, consensus, evidence and bridge guard tests.
- `docs/architecture.md` — trust and data-flow boundaries.
- `docs/threat-model.md` — attacks and fail-closed behavior.
- `docs/relay-v2.md` — threshold protocol, state transitions and deployment guide.
- `docs/milestone-v1.md` — ready-to-paste milestone delta and evidence checklist.
- `docs/demo-script.md` — polished 45-second video storyboard.
- `docs/project-submission.md` — ready-to-paste Project Explorer application fields.
- `assets/patchcourt-logo-512.png` — Project Explorer upload logo.
- `video/patchcourt-demo-44s.mp4` — final 44-second mission video with
  Internet Court, GenLayer, and Arkhai branding.
- `deployments/studionet/release-manifest.json` — immutable source and finalized deployment evidence.

## Status

The contract is finalized on StudioNet at
[`0x6504…2583`](https://explorer-studio.genlayer.com/address/0x6504cd96933D2C5E5d2cEFb9D6bcB4aAef2B2583),
deployed by `0xea8704…7AA1` in
[`0xfda252…590e`](https://explorer-studio.genlayer.com/tx/0xfda25293d7dac8e7cc6cfea12109db477e53c4ad1c3c9b4696c922dd5cbf590e).
The deployed schema exposes five read methods and three consensus-backed write
methods. A live Arkhai Sepolia escrow and commit/reveal fulfillment are recorded
in [`deployments/sepolia/arkhai-demo.json`](deployments/sepolia/arkhai-demo.json).
Case 1 reached a finalized 4/4 `APPROVED` verdict in round 2. The corrected
oracle decision was recorded in Sepolia transaction `0xcec3da…b0ddf`, and the
approved 1 PCT escrow was collected in `0x43f09f…82487`. The complete immutable
execution record is in [`evidence/final-settlement.json`](evidence/final-settlement.json).
The final 44-second demo is available both in
[`video/patchcourt-demo-44s.mp4`](video/patchcourt-demo-44s.mp4) and on the
[live PatchCourt website](https://patchcourt.vercel.app). It shows the three
required partner logos, the immutable evidence gate, GenLayer criterion-level
consensus, the finalized 4/4 verdict, and the successful Sepolia settlement.

## Mission evidence

- Live interface: https://patchcourt.vercel.app
- Final video: https://patchcourt.vercel.app/patchcourt-demo-44s.mp4
- GenLayer contract: https://explorer-studio.genlayer.com/address/0x6504cd96933D2C5E5d2cEFb9D6bcB4aAef2B2583
- GenLayer adjudication: https://explorer-studio.genlayer.com/tx/0x3a1e8a216cf728389508774039269538c1c2b8a3a704e6ecaf42cbd966e30ba1
- Arkhai settlement: https://sepolia.etherscan.io/tx/0x43f09f4ca015b0f1625358967a83086fcb60e84cd6990a78e2d129b608082487

## Partner sources

- Internet Court: https://internetcourt.org/
- Arkhai NLA: https://github.com/arkhai-io/natural-language-agreements
- GenLayer docs: https://docs.genlayer.com/
