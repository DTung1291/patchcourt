import { describe, expect, test } from 'bun:test'
import { privateKeyToAccount } from 'viem/accounts'
import { keccak256, toHex, type Address, type Hex } from 'viem'
import {
  buildRelayInstruction, hashRelayInstruction, relayDomain, relayInstructionTypes,
  validateRelayInstruction, verifyRelayQuorum, type RelayInstruction,
} from '../src/relay'
import { type SettlementContext } from '../src/settlement'

const accounts = [
  privateKeyToAccount(`0x${'11'.repeat(32)}`),
  privateKeyToAccount(`0x${'22'.repeat(32)}`),
  privateKeyToAccount(`0x${'33'.repeat(32)}`),
]
const relay = '0x4444444444444444444444444444444444444444' as Address
const instruction: RelayInstruction = {
  sourceChainId: 61999n,
  sourceContract: '0x6504cd96933D2C5E5d2cEFb9D6bcB4aAef2B2583',
  caseId: 1n,
  round: 2n,
  targetChainId: 11155111n,
  targetArbiter: '0x504f496F696c41558070a933c90a98604c3f4475',
  escrowUid: `0x${'e'.repeat(64)}`,
  fulfillmentUid: `0x${'f'.repeat(64)}`,
  demandHash: keccak256(toHex('exact Arkhai demand context')),
  decision: true,
  outcome: 1,
  commitSha: `0x${'a'.repeat(40)}`,
  validUntil: 2_000_000_000n,
  nonce: 1n,
}

async function sign(value: RelayInstruction, index: number): Promise<Hex> {
  return accounts[index].signTypedData({
    domain: relayDomain(11155111, relay),
    types: relayInstructionTypes,
    primaryType: 'Instruction',
    message: value,
  })
}

describe('relay authorization protocol', () => {
  test('builds only from a matching final instruction and live settlement context', () => {
    const context: SettlementContext = {
      network: 'sepolia', escrowUid: instruction.escrowUid,
      escrowAttestationUid: instruction.escrowUid,
      fulfillmentUid: instruction.fulfillmentUid,
      fulfillmentAttestationUid: instruction.fulfillmentUid,
      fulfillmentRefUid: instruction.escrowUid,
      escrowRevocationTime: 0n, fulfillmentRevocationTime: 0n,
      liveDemand: '0x1234', requestedDemand: '0x1234',
      liveDemandContext: '0xabcd', requestedDemandContext: '0xabcd',
      demandOracle: relay, connectedOracle: relay,
    }
    const built = buildRelayInstruction({
      instruction: {
        protocol: 'arkhai-nla-v1', network: 'sepolia',
        escrow_uid: instruction.escrowUid, fulfillment_uid: instruction.fulfillmentUid,
        decision: true, outcome: 'APPROVED', case_id: 1, round: 2,
        commit_sha: 'a'.repeat(40),
      },
      context, sourceChainId: 61999n, sourceContract: instruction.sourceContract,
      targetChainId: 11155111n, targetArbiter: instruction.targetArbiter,
      validUntil: instruction.validUntil, nonce: 7n,
    })
    expect(built.demandHash).toBe(keccak256('0xabcd'))
    expect(() => buildRelayInstruction({
      instruction: {
        protocol: 'arkhai-nla-v1', network: 'sepolia',
        escrow_uid: instruction.escrowUid, fulfillment_uid: instruction.fulfillmentUid,
        decision: true, outcome: 'APPROVED', case_id: 1, round: 2,
        commit_sha: 'a'.repeat(40),
      },
      context: { ...context, fulfillmentRefUid: `0x${'9'.repeat(64)}` },
      sourceChainId: 61999n, sourceContract: instruction.sourceContract,
      targetChainId: 11155111n, targetArbiter: instruction.targetArbiter,
      validUntil: instruction.validUntil, nonce: 7n,
    })).toThrow('reference')
  })

  test('uses a context-bound deterministic EIP-712 digest', () => {
    const digest = hashRelayInstruction(11155111, relay, instruction)
    expect(digest).toMatch(/^0x[0-9a-f]{64}$/)
    expect(hashRelayInstruction(11155111, relay, { ...instruction, round: 3n })).not.toBe(digest)
    expect(hashRelayInstruction(11155111, relay, {
      ...instruction, demandHash: keccak256(toHex('different context')),
    })).not.toBe(digest)
  })

  test('accepts a signer quorum and rejects insufficient, duplicate or fake signatures', async () => {
    const signatures = [await sign(instruction, 0), await sign(instruction, 1)]
    const signers = accounts.map(value => value.address)
    expect(await verifyRelayQuorum({
      chainId: 11155111, relay, instruction, signatures, signers, threshold: 2,
    })).toHaveLength(2)
    await expect(verifyRelayQuorum({
      chainId: 11155111, relay, instruction, signatures: signatures.slice(0, 1), signers, threshold: 2,
    })).rejects.toThrow('Insufficient')
    await expect(verifyRelayQuorum({
      chainId: 11155111, relay, instruction, signatures: [signatures[0], signatures[0]], signers, threshold: 2,
    })).rejects.toThrow('Duplicate')
    await expect(verifyRelayQuorum({
      chainId: 11155111, relay, instruction, signatures: [signatures[0], await sign(instruction, 2)],
      signers: signers.slice(0, 2), threshold: 2,
    })).rejects.toThrow('authorized')
  })

  test('fails closed on contradictory or malformed finality fields', () => {
    expect(() => validateRelayInstruction({ ...instruction, decision: false })).toThrow('does not match')
    expect(() => validateRelayInstruction({ ...instruction, outcome: 3 as 1 })).toThrow('APPROVED or REJECTED')
    expect(() => validateRelayInstruction({ ...instruction, commitSha: '0x1234' })).toThrow('bytes20')
    expect(() => validateRelayInstruction({ ...instruction, escrowUid: `0x${'0'.repeat(64)}` })).toThrow('non-zero')
  })
})
