import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import ganache from 'ganache'
import { readFileSync } from 'node:fs'
import {
  createPublicClient, createWalletClient, custom, keccak256, toHex,
  type Abi, type Address, type Hex,
} from 'viem'
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts'
import { relayDomain, relayInstructionTypes, type RelayInstruction } from '../src/relay'

type Artifact = { abi: Abi; bytecode: Hex }
const relayArtifact = JSON.parse(readFileSync('artifacts/PatchCourtRelay.json', 'utf8')) as Artifact
const oracleArtifact = JSON.parse(readFileSync('artifacts/MockTrustedOracle.json', 'utf8')) as Artifact
const chainId = 11155111
const source = '0x6504cd96933D2C5E5d2cEFb9D6bcB4aAef2B2583' as Address

describe('PatchCourtRelay on a local EVM', () => {
  let provider: any
  let publicClient: any
  let wallet: any
  let accounts: PrivateKeyAccount[]
  let oracle: Address
  let relay: Address

  beforeAll(async () => {
    provider = ganache.provider({
      chain: { chainId }, logging: { quiet: true }, wallet: { deterministic: true, totalAccounts: 6 },
    } as any)
    const initial = provider.getInitialAccounts() as Record<string, { secretKey: Hex }>
    accounts = Object.values(initial).map(value => privateKeyToAccount(value.secretKey))
    const transport = custom(provider)
    publicClient = createPublicClient({ transport })
    wallet = createWalletClient({ account: accounts[0], transport })

    let hash = await wallet.deployContract({ abi: oracleArtifact.abi, bytecode: oracleArtifact.bytecode })
    oracle = (await publicClient.waitForTransactionReceipt({ hash })).contractAddress!
    const signers = accounts.slice(1, 4).map(value => value.address).sort((a, b) =>
      a.toLowerCase().localeCompare(b.toLowerCase()))
    hash = await wallet.deployContract({
      abi: relayArtifact.abi,
      bytecode: relayArtifact.bytecode,
      args: [61999n, source, oracle, signers, 2n, 60],
    })
    relay = (await publicClient.waitForTransactionReceipt({ hash })).contractAddress!
  })

  afterAll(() => provider?.disconnect())

  function instruction(overrides: Partial<RelayInstruction> = {}): RelayInstruction {
    return {
      sourceChainId: 61999n,
      sourceContract: source,
      caseId: 1n,
      round: 1n,
      targetChainId: BigInt(chainId),
      targetArbiter: oracle,
      escrowUid: `0x${'e'.repeat(64)}`,
      fulfillmentUid: `0x${'f'.repeat(64)}`,
      demandHash: keccak256(toHex('bound demand')),
      decision: true,
      outcome: 1,
      commitSha: `0x${'a'.repeat(40)}`,
      validUntil: BigInt(Math.floor(Date.now() / 1000) + 3600),
      nonce: 1n,
      ...overrides,
    }
  }

  async function signatures(value: RelayInstruction, selected = [1, 2]): Promise<Hex[]> {
    const signed = await Promise.all(selected.map(async index => ({
      address: accounts[index].address,
      signature: await accounts[index].signTypedData({
        domain: relayDomain(chainId, relay),
        types: relayInstructionTypes,
        primaryType: 'Instruction',
        message: value,
      }),
    })))
    return signed.sort((a, b) => a.address.toLowerCase().localeCompare(b.address.toLowerCase()))
      .map(value => value.signature)
  }

  async function send(functionName: string, args: unknown[]) {
    const hash = await wallet.writeContract({
      address: relay, abi: relayArtifact.abi, functionName, args,
      account: accounts[0], chain: null, gas: 5_000_000n,
    })
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    if (receipt.status !== 'success') throw new Error(`${functionName} transaction reverted.`)
    return receipt
  }

  async function mustRevert(functionName: string, args: unknown[]) {
    await expect(publicClient.simulateContract({
      address: relay, abi: relayArtifact.abi, functionName, args, account: accounts[0].address,
    })).rejects.toThrow()
  }

  test('enforces quorum, timelock, exact context, execution and replay protection', async () => {
    const value = instruction()
    await mustRevert('queue', [value, await signatures(value, [1])])
    await mustRevert('queue', [value, await signatures(value, [1, 4])])

    await send('queue', [value, await signatures(value)])
    await mustRevert('execute', [value, toHex('bound demand')])
    await provider.request({ method: 'evm_increaseTime', params: [61] })
    await provider.request({ method: 'evm_mine', params: [] })
    await mustRevert('execute', [value, toHex('wrong demand')])
    await send('execute', [value, toHex('bound demand')])

    expect(await publicClient.readContract({
      address: oracle, abi: oracleArtifact.abi, functionName: 'calls',
    })).toBe(1n)
    expect(await publicClient.readContract({
      address: oracle, abi: oracleArtifact.abi, functionName: 'lastOracle',
    }).then((value: Address) => value.toLowerCase())).toBe(relay.toLowerCase())
    await mustRevert('execute', [value, toHex('bound demand')])
    await mustRevert('queue', [value, await signatures(value)])
  })

  test('rejects stale rounds and every signed context mismatch', async () => {
    const stale = instruction({
      escrowUid: `0x${'1'.repeat(64)}`,
      fulfillmentUid: `0x${'2'.repeat(64)}`,
      nonce: 2n,
    })
    await mustRevert('queue', [stale, await signatures(stale)])

    const next = instruction({
      round: 2n,
      escrowUid: `0x${'1'.repeat(64)}`,
      fulfillmentUid: `0x${'2'.repeat(64)}`,
      demandHash: keccak256(toHex('round two context')),
      nonce: 3n,
    })
    await send('queue', [next, await signatures(next)])
    await provider.request({ method: 'evm_increaseTime', params: [61] })
    await provider.request({ method: 'evm_mine', params: [] })
    await mustRevert('execute', [{ ...next, escrowUid: `0x${'3'.repeat(64)}` }, toHex('round two context')])
    await mustRevert('execute', [{ ...next, fulfillmentUid: `0x${'4'.repeat(64)}` }, toHex('round two context')])
    await mustRevert('execute', [{ ...next, targetChainId: 84532n }, toHex('round two context')])
    await send('execute', [next, toHex('round two context')])
  })

  test('a newer round supersedes every pending instruction for that case', async () => {
    const old = instruction({
      caseId: 3n, round: 1n,
      escrowUid: `0x${'5'.repeat(64)}`,
      fulfillmentUid: `0x${'6'.repeat(64)}`,
      demandHash: keccak256(toHex('old context')), nonce: 30n,
    })
    const replacement = instruction({
      caseId: 3n, round: 2n,
      escrowUid: `0x${'7'.repeat(64)}`,
      fulfillmentUid: `0x${'8'.repeat(64)}`,
      demandHash: keccak256(toHex('replacement context')), nonce: 31n,
    })
    await send('queue', [old, await signatures(old)])
    await send('queue', [replacement, await signatures(replacement)])
    await provider.request({ method: 'evm_increaseTime', params: [61] })
    await provider.request({ method: 'evm_mine', params: [] })
    await mustRevert('execute', [old, toHex('old context')])
    await send('execute', [replacement, toHex('replacement context')])
  })

  test('a queued authorization cannot execute after its signed expiry', async () => {
    const block = await publicClient.getBlock()
    const expiring = instruction({
      caseId: 4n,
      escrowUid: `0x${'9'.repeat(64)}`,
      fulfillmentUid: `0x${'a'.repeat(64)}`,
      demandHash: keccak256(toHex('expiring context')),
      validUntil: block.timestamp + 70n,
      nonce: 40n,
    })
    await send('queue', [expiring, await signatures(expiring)])
    await provider.request({ method: 'evm_increaseTime', params: [71] })
    await provider.request({ method: 'evm_mine', params: [] })
    await mustRevert('execute', [expiring, toHex('expiring context')])
  })
})
