import {
  hashTypedData, keccak256, recoverTypedDataAddress, type Address, type Hex,
  type TypedDataDomain,
} from 'viem'
import { assertSettlementContext, type Instruction, type SettlementContext } from './settlement'

export const relayInstructionTypes = {
  Instruction: [
    { name: 'sourceChainId', type: 'uint256' },
    { name: 'sourceContract', type: 'address' },
    { name: 'caseId', type: 'uint256' },
    { name: 'round', type: 'uint256' },
    { name: 'targetChainId', type: 'uint256' },
    { name: 'targetArbiter', type: 'address' },
    { name: 'escrowUid', type: 'bytes32' },
    { name: 'fulfillmentUid', type: 'bytes32' },
    { name: 'demandHash', type: 'bytes32' },
    { name: 'decision', type: 'bool' },
    { name: 'outcome', type: 'uint8' },
    { name: 'commitSha', type: 'bytes20' },
    { name: 'validUntil', type: 'uint64' },
    { name: 'nonce', type: 'uint256' },
  ],
} as const

export type RelayInstruction = {
  sourceChainId: bigint
  sourceContract: Address
  caseId: bigint
  round: bigint
  targetChainId: bigint
  targetArbiter: Address
  escrowUid: Hex
  fulfillmentUid: Hex
  demandHash: Hex
  decision: boolean
  outcome: 1 | 2
  commitSha: Hex
  validUntil: bigint
  nonce: bigint
}

export function buildRelayInstruction(args: {
  instruction: Instruction
  context: SettlementContext
  sourceChainId: bigint
  sourceContract: Address
  targetChainId: bigint
  targetArbiter: Address
  validUntil: bigint
  nonce: bigint
}): RelayInstruction {
  const final = assertSettlementContext(args.instruction, args.context)
  return validateRelayInstruction({
    sourceChainId: args.sourceChainId,
    sourceContract: args.sourceContract,
    caseId: BigInt(final.case_id),
    round: BigInt(final.round),
    targetChainId: args.targetChainId,
    targetArbiter: args.targetArbiter,
    escrowUid: final.escrow_uid,
    fulfillmentUid: final.fulfillment_uid,
    demandHash: keccak256(args.context.liveDemandContext),
    decision: final.decision,
    outcome: final.outcome === 'APPROVED' ? 1 : 2,
    commitSha: `0x${final.commit_sha}`,
    validUntil: args.validUntil,
    nonce: args.nonce,
  })
}

export function relayDomain(chainId: number, relay: Address): TypedDataDomain {
  return { name: 'PatchCourtRelay', version: '2', chainId, verifyingContract: relay }
}

export function hashRelayInstruction(
  chainId: number,
  relay: Address,
  instruction: RelayInstruction,
): Hex {
  validateRelayInstruction(instruction)
  return hashTypedData({
    domain: relayDomain(chainId, relay),
    types: relayInstructionTypes,
    primaryType: 'Instruction',
    message: instruction,
  })
}

export function validateRelayInstruction(value: RelayInstruction): RelayInstruction {
  if (value.caseId < 1n || value.round < 1n) throw new Error('Case and round must be positive.')
  if (value.sourceChainId < 1n || value.targetChainId < 1n) throw new Error('Chain IDs must be positive.')
  if (value.outcome !== 1 && value.outcome !== 2) throw new Error('Outcome must be APPROVED or REJECTED.')
  if (value.decision !== (value.outcome === 1)) throw new Error('Decision does not match outcome.')
  if (!/^0x[0-9a-fA-F]{40}$/.test(value.commitSha)) throw new Error('Commit SHA must be bytes20.')
  for (const [name, field] of [
    ['escrowUid', value.escrowUid],
    ['fulfillmentUid', value.fulfillmentUid],
    ['demandHash', value.demandHash],
  ] as const) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(field) || /^0x0{64}$/i.test(field)) {
      throw new Error(`${name} must be a non-zero bytes32.`)
    }
  }
  return value
}

export async function verifyRelayQuorum(args: {
  chainId: number
  relay: Address
  instruction: RelayInstruction
  signatures: Hex[]
  signers: Address[]
  threshold: number
}): Promise<Address[]> {
  const { chainId, relay, instruction, signatures, threshold } = args
  if (!Number.isSafeInteger(threshold) || threshold < 1 || threshold > args.signers.length) {
    throw new Error('Invalid threshold.')
  }
  if (signatures.length < threshold) throw new Error('Insufficient quorum.')
  const allowed = new Set(args.signers.map(value => value.toLowerCase()))
  const recovered: Address[] = []
  for (const signature of signatures) {
    const signer = await recoverTypedDataAddress({
      domain: relayDomain(chainId, relay),
      types: relayInstructionTypes,
      primaryType: 'Instruction',
      message: validateRelayInstruction(instruction),
      signature,
    })
    if (!allowed.has(signer.toLowerCase())) throw new Error('Signature is not from an authorized relay signer.')
    recovered.push(signer)
  }
  const normalized = recovered.map(value => value.toLowerCase())
  if (new Set(normalized).size !== normalized.length) throw new Error('Duplicate relay signature.')
  return recovered
}
