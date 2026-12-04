import { contractAddresses } from '../node_modules/alkahest-ts/sdks/ts/src/config'
import { makeErc20DefaultEscrowClient } from '../node_modules/alkahest-ts/sdks/ts/src/clients/obligations/erc20/escrow/default'
import { pickErc20Addresses } from '../node_modules/alkahest-ts/sdks/ts/src/clients/obligations/erc20'
import { makeCommitRevealObligationClient, pickCommitRevealAddresses } from '../node_modules/alkahest-ts/sdks/ts/src/clients/obligations/commitReveal'
import { decodeDemand as decodeOracleDemand, makeTrustedOracleArbiterClient } from '../node_modules/alkahest-ts/sdks/ts/src/clients/arbiters/general/trustedOracle'
import { getAttestation } from '../node_modules/alkahest-ts/sdks/ts/src/utils'
import MockERC20Permit from '../node_modules/alkahest-ts/sdks/ts/tests/fixtures/MockERC20Permit.json'
import { oracleDecisionContext } from '../src/arkhai-demand'
import { assertSettlementContext, readLatestFinalInstruction, type Instruction } from '../src/settlement'
import {
  buildRelayInstruction, hashRelayInstruction, relayDomain, relayInstructionTypes,
  verifyRelayQuorum, type RelayInstruction,
} from '../src/relay'
import {
  createWalletClient, custom, encodeAbiParameters, formatEther, getAddress, keccak256,
  parseAbi, parseAbiParameters, publicActions, toHex, type Address, type Hex,
} from 'viem'
import { sepolia } from 'viem/chains'

type Provider = {
  request(args: { method: string; params?: unknown[] | object }): Promise<unknown>;
  isOkxWallet?: boolean; isMetaMask?: boolean;
}
type FlowState = {
  token?: Address; escrowUid?: Hex; fulfillmentUid?: Hex; commitment?: Hex;
  salt?: Hex; schema?: Hex; payload?: Hex; commitTx?: Hex; demand?: Hex;
  demandContext?: Hex; arbitrationRequested?: boolean;
  relay?: Address; relayDeployTx?: Hex;
  relayAuth?: {
    caseId: number; validUntil: string; nonce: string; digest?: Hex;
    signatures: { signer: Address; signature: Hex }[];
  };
}

declare global { interface Window { okxwallet?: Provider; ethereum?: Provider & { providers?: Provider[] } } }

const STORAGE = 'patchcourt-okx-sepolia-v1'
const PATCHCOURT_CONTRACT = '0x6504cd96933D2C5E5d2cEFb9D6bcB4aAef2B2583'
const PATCHCOURT_CHAIN_ID = 61999n
const RELAY_ABI = parseAbi([
  'function isSigner(address) view returns (bool)',
  'function queue((uint256 sourceChainId,address sourceContract,uint256 caseId,uint256 round,uint256 targetChainId,address targetArbiter,bytes32 escrowUid,bytes32 fulfillmentUid,bytes32 demandHash,bool decision,uint8 outcome,bytes20 commitSha,uint64 validUntil,uint256 nonce) instruction,bytes[] signatures) returns (bytes32)',
  'function execute((uint256 sourceChainId,address sourceContract,uint256 caseId,uint256 round,uint256 targetChainId,address targetArbiter,bytes32 escrowUid,bytes32 fulfillmentUid,bytes32 demandHash,bool decision,uint8 outcome,bytes20 commitSha,uint64 validUntil,uint256 nonce) instruction,bytes demand)',
  'function flowKey((uint256 sourceChainId,address sourceContract,uint256 caseId,uint256 round,uint256 targetChainId,address targetArbiter,bytes32 escrowUid,bytes32 fulfillmentUid,bytes32 demandHash,bool decision,uint8 outcome,bytes20 commitSha,uint64 validUntil,uint256 nonce) instruction) pure returns (bytes32)',
  'function pending(bytes32) view returns (bytes32 digest,uint64 executeAfter,uint64 validUntil,uint256 round)',
])
const state: FlowState = JSON.parse(localStorage.getItem(STORAGE) ?? '{}')
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const logEl = $<HTMLPreElement>('log')
let wallet: any
let escrowClient: any
let commitClient: any
let oracleClient: any
let account: Address | undefined

function save() { localStorage.setItem(STORAGE, JSON.stringify(state)); hydrate() }
function hydrate() {
  if (state.token) $<HTMLInputElement>('token').value = state.token
  if (state.escrowUid) {
    $<HTMLElement>('escrowUid').textContent = state.escrowUid
    $<HTMLInputElement>('fulfillEscrow').value = state.escrowUid
  }
  if (state.fulfillmentUid) $<HTMLElement>('fulfillmentUid').textContent = state.fulfillmentUid
  if (state.relay) {
    $<HTMLElement>('relayAddress').textContent = state.relay
    $<HTMLInputElement>('oracle').value = state.relay
  }
  $<HTMLElement>('relayProgress').textContent = `${state.relayAuth?.signatures.length ?? 0}/2 relay signatures collected`
}
function log(message: string, value?: unknown) {
  const stamp = new Date().toLocaleTimeString()
  const detail = value === undefined ? '' : `\n${typeof value === 'string' ? value : JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v, 2)}`
  logEl.textContent = `[${stamp}] ${message}${detail}\n\n${logEl.textContent}`
}
function provider(): Provider {
  const found = window.okxwallet
    ?? window.ethereum?.providers?.find(item => item.isOkxWallet)
    ?? window.ethereum?.providers?.find(item => item.isMetaMask)
    ?? window.ethereum
  if (!found) throw new Error('No injected EVM wallet was detected. Enable OKX or MetaMask site access and reload.')
  return found
}
async function connect() {
  const injected = provider()
  await injected.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0xaa36a7' }] })
  const accounts = await injected.request({ method: 'eth_requestAccounts' }) as Address[]
  if (!accounts[0]) throw new Error('OKX returned no account.')
  account = accounts[0]
  wallet = createWalletClient({ account, chain: sepolia, transport: custom(injected) }).extend(publicActions)
  const addresses = contractAddresses.Sepolia
  escrowClient = makeErc20DefaultEscrowClient(wallet, pickErc20Addresses(addresses))
  commitClient = makeCommitRevealObligationClient(wallet, pickCommitRevealAddresses(addresses))
  oracleClient = makeTrustedOracleArbiterClient(wallet, addresses)
  const balance = await wallet.getBalance({ address: account })
  $('account').textContent = account
  $('balance').textContent = `${Number(formatEther(balance)).toFixed(6)} ETH`
  const oracle = $<HTMLInputElement>('oracle')
  if (!oracle.value) oracle.value = account
  log('Connected injected wallet on Ethereum Sepolia.', { account })
}
function ready() {
  if (!wallet || !escrowClient || !commitClient || !oracleClient || !account) throw new Error('Connect OKX first.')
  return { wallet, escrowClient, commitClient, oracleClient, account }
}
async function busy(button: HTMLButtonElement, task: () => Promise<void>) {
  button.disabled = true
  try { await task() } catch (error) { log('ERROR', error instanceof Error ? error.message : String(error)) }
  finally { button.disabled = false }
}
function value(id: string) {
  const result = ($<HTMLInputElement | HTMLTextAreaElement>(id).value ?? '').trim()
  if (!result) throw new Error(`${id} is required.`)
  return result
}
function escrowUid(): Hex { return value('fulfillEscrow') as Hex }
function caseId(): number {
  const parsed = Number(value('caseId'))
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error('caseId must be a positive integer.')
  return parsed
}
function buttonEvent(task: () => Promise<void>) {
  return (event: MouseEvent) => busy(event.currentTarget as HTMLButtonElement, task)
}

async function matchingLatestFinalInstruction(): Promise<{ instruction: Instruction; demandContext: Hex }> {
  const { wallet, account } = ready()
  if (!state.fulfillmentUid || !state.demand || !state.demandContext || !state.arbitrationRequested) {
    throw new Error('Request arbitration for this fulfillment before settlement.')
  }
  if (await wallet.getChainId() !== sepolia.id) throw new Error('OKX must remain on Ethereum Sepolia.')

  const instruction = await readLatestFinalInstruction(PATCHCOURT_CONTRACT, caseId())
  const currentEscrowUid = escrowUid()
  const [escrow, fulfillment] = await Promise.all([
    getAttestation(wallet, currentEscrowUid, contractAddresses.Sepolia),
    getAttestation(wallet, state.fulfillmentUid, contractAddresses.Sepolia),
  ])
  const decodedEscrow = escrowClient.decodeObligation(escrow.data)
  const liveDemand = decodedEscrow.demand as Hex
  const liveDemandContext = oracleDecisionContext(liveDemand)
  const demand = decodeOracleDemand(liveDemand)

  assertSettlementContext(instruction, {
    network: 'sepolia',
    escrowUid: currentEscrowUid,
    escrowAttestationUid: escrow.uid,
    fulfillmentUid: state.fulfillmentUid,
    fulfillmentAttestationUid: fulfillment.uid,
    fulfillmentRefUid: fulfillment.refUID,
    escrowRevocationTime: escrow.revocationTime,
    fulfillmentRevocationTime: fulfillment.revocationTime,
    liveDemand,
    requestedDemand: state.demand,
    liveDemandContext,
    requestedDemandContext: state.demandContext,
    demandOracle: demand.oracle,
    connectedOracle: account,
  })
  $<HTMLElement>('instruction').textContent = `Case ${instruction.case_id} · round ${instruction.round} · ${instruction.outcome}`
  return { instruction, demandContext: liveDemandContext }
}

async function relayArtifact(): Promise<{ abi: any; bytecode: Hex }> {
  const response = await fetch('/assets/PatchCourtRelay.json', { cache: 'no-store' })
  if (!response.ok) throw new Error(`Relay artifact unavailable (${response.status}).`)
  return response.json()
}

async function matchingRelayInstruction(): Promise<{ instruction: RelayInstruction; demandContext: Hex }> {
  const { wallet } = ready()
  if (!state.relay) throw new Error('Deploy Relay v2 first.')
  if (!state.fulfillmentUid || !state.demand || !state.demandContext || !state.arbitrationRequested) {
    throw new Error('Request arbitration for this fulfillment before relay signing.')
  }
  const currentCaseId = caseId()
  if (!state.relayAuth || state.relayAuth.caseId !== currentCaseId) {
    state.relayAuth = {
      caseId: currentCaseId,
      validUntil: String(Math.floor(Date.now() / 1000) + 86_400),
      nonce: String(Date.now()),
      signatures: [],
    }
  }
  const currentEscrowUid = escrowUid()
  const [final, escrow, fulfillment] = await Promise.all([
    readLatestFinalInstruction(PATCHCOURT_CONTRACT, currentCaseId),
    getAttestation(wallet, currentEscrowUid, contractAddresses.Sepolia),
    getAttestation(wallet, state.fulfillmentUid, contractAddresses.Sepolia),
  ])
  const decodedEscrow = escrowClient.decodeObligation(escrow.data)
  const liveDemand = decodedEscrow.demand as Hex
  const liveDemandContext = oracleDecisionContext(liveDemand)
  const demand = decodeOracleDemand(liveDemand)
  const context = {
    network: 'sepolia' as const,
    escrowUid: currentEscrowUid,
    escrowAttestationUid: escrow.uid,
    fulfillmentUid: state.fulfillmentUid,
    fulfillmentAttestationUid: fulfillment.uid,
    fulfillmentRefUid: fulfillment.refUID,
    escrowRevocationTime: escrow.revocationTime,
    fulfillmentRevocationTime: fulfillment.revocationTime,
    liveDemand,
    requestedDemand: state.demand,
    liveDemandContext,
    requestedDemandContext: state.demandContext,
    demandOracle: demand.oracle,
    connectedOracle: state.relay,
  }
  const instruction = buildRelayInstruction({
    instruction: final, context,
    sourceChainId: PATCHCOURT_CHAIN_ID,
    sourceContract: PATCHCOURT_CONTRACT,
    targetChainId: BigInt(sepolia.id),
    targetArbiter: contractAddresses.Sepolia.trustedOracleArbiter,
    validUntil: BigInt(state.relayAuth.validUntil),
    nonce: BigInt(state.relayAuth.nonce),
  })
  const digest = hashRelayInstruction(sepolia.id, state.relay, instruction)
  if (state.relayAuth.digest && state.relayAuth.digest !== digest) state.relayAuth.signatures = []
  state.relayAuth.digest = digest
  save()
  return { instruction, demandContext: liveDemandContext }
}

$<HTMLButtonElement>('connect').onclick = buttonEvent(connect)
$<HTMLButtonElement>('deployRelay').onclick = buttonEvent(async () => {
  const { wallet, account } = ready()
  const signers = [getAddress(value('relaySignerA')), getAddress(value('relaySignerB'))]
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
  if (signers[0] === signers[1]) throw new Error('Relay signers must be different addresses.')
  const delay = Number(value('relayDelay'))
  if (!Number.isSafeInteger(delay) || delay < 30 || delay > 604_800) {
    throw new Error('Relay delay must be between 30 and 604800 seconds.')
  }
  const artifact = await relayArtifact()
  log('Confirm Relay v2 deployment in OKX.', { signers, threshold: 2, delay })
  const hash = await wallet.deployContract({
    account, abi: artifact.abi, bytecode: artifact.bytecode,
    args: [PATCHCOURT_CHAIN_ID, PATCHCOURT_CONTRACT,
      contractAddresses.Sepolia.trustedOracleArbiter, signers, 2n, delay],
  })
  const receipt = await wallet.waitForTransactionReceipt({ hash })
  if (!receipt.contractAddress) throw new Error('Relay deployment receipt has no contract address.')
  state.relay = receipt.contractAddress
  state.relayDeployTx = hash
  delete state.relayAuth
  save()
  log('Relay v2 deployed on Sepolia.', { relay: state.relay, tx: hash, signers, threshold: 2, delay })
})
$<HTMLButtonElement>('deployToken').onclick = buttonEvent(async () => {
  const { wallet, account } = ready()
  log('Confirm the PCT test-token deployment in OKX.')
  const hash = await wallet.deployContract({
    abi: MockERC20Permit.abi,
    bytecode: MockERC20Permit.bytecode.object as Hex,
    args: ['PatchCourt Test Token', 'PCT'], account,
    // OKX Sepolia occasionally fails its own estimate for contract creation.
    // Public-RPC simulation is ~5.50M gas; this explicit ceiling remains fail-safe.
    gas: 6_000_000n,
  })
  log('Token deployment submitted.', hash)
  const receipt = await wallet.waitForTransactionReceipt({ hash })
  if (!receipt.contractAddress) throw new Error('Deployment receipt has no contract address.')
  state.token = receipt.contractAddress
  save()
  log('PCT token deployed and test supply minted.', { token: state.token, tx: hash })
})
$<HTMLButtonElement>('createEscrow').onclick = buttonEvent(async () => {
  const { escrowClient, oracleClient, account } = ready()
  const token = value('token') as Address
  const oracle = (value('oracle') || account) as Address
  const arbitrationPrompt = 'PatchCourt GenLayer validators evaluate immutable GitHub evidence against every acceptance criterion. Demand: {{demand}} Fulfillment: {{obligation}}'
  const inner = encodeAbiParameters(
    parseAbiParameters('(string arbitrationProvider, string arbitrationModel, string arbitrationPrompt, string demand)'),
    [{ arbitrationProvider: 'GenLayer', arbitrationModel: 'PatchCourt consensus', arbitrationPrompt, demand: value('demand') }],
  )
  const outer = oracleClient.encodeDemand({ oracle, data: inner })
  state.demand = outer
  state.demandContext = inner
  state.arbitrationRequested = false
  delete state.escrowUid
  delete state.fulfillmentUid
  const amount = 10n ** 18n
  const spender = contractAddresses.Sepolia.erc20EscrowObligation
  const erc20 = parseAbi([
    'function allowance(address owner,address spender) view returns (uint256)',
    'function approve(address spender,uint256 amount) returns (bool)',
  ])
  const allowance = await wallet.readContract({
    address: token, abi: erc20, functionName: 'allowance', args: [account, spender],
  })
  if (allowance < amount) {
    log('Confirm approval of exactly 1 PCT in OKX.')
    const approvalHash = await wallet.writeContract({
      address: token, abi: erc20, functionName: 'approve', args: [spender, amount], account,
    })
    await wallet.waitForTransactionReceipt({ hash: approvalHash })
    log('1 PCT approval finalized before escrow creation.', { tx: approvalHash })
  } else {
    log('Existing 1 PCT allowance verified; no additional approval requested.')
  }
  log('Confirm Arkhai escrow creation in OKX.')
  const result = await escrowClient.create(
    { address: token, value: 10n ** 18n },
    { arbiter: contractAddresses.Sepolia.trustedOracleArbiter, demand: outer },
    0n,
  )
  state.token = token
  state.escrowUid = result.attested.uid
  save()
  log('Arkhai NLA escrow created.', { escrowUid: state.escrowUid, tx: result.hash })
})
$<HTMLButtonElement>('commit').onclick = buttonEvent(async () => {
  const { commitClient, account } = ready()
  state.schema = keccak256(toHex('{item:string}'))
  state.salt = keccak256(toHex(crypto.randomUUID()))
  state.payload = toHex(value('fulfillment'))
  state.commitment = await commitClient.computeCommitment(escrowUid(), account, {
    payload: state.payload, salt: state.salt, schema: state.schema,
  })
  log('Confirm the 1-wei commit/reveal bond in OKX.')
  const { hash } = await commitClient.commit(state.commitment, 1n, 3600n)
  state.commitTx = hash
  save()
  await wallet.waitForTransactionReceipt({ hash })
  log('Fulfillment commitment finalized.', { commitment: state.commitment, tx: hash })
})
$<HTMLButtonElement>('reveal').onclick = buttonEvent(async () => {
  const { commitClient } = ready()
  if (!state.payload || !state.salt || !state.schema || !state.commitTx) throw new Error('Commit step is incomplete.')
  log('Confirm the fulfillment reveal in OKX.')
  const result = await commitClient.doObligation(
    { payload: state.payload, salt: state.salt, schema: state.schema }, escrowUid(),
  )
  state.fulfillmentUid = result.attested.uid
  state.arbitrationRequested = false
  save()
  log('Arkhai fulfillment attestation created.', { fulfillmentUid: state.fulfillmentUid, tx: result.hash })
})
$<HTMLButtonElement>('request').onclick = buttonEvent(async () => {
  const { oracleClient, account } = ready()
  if (!state.fulfillmentUid) throw new Error('Reveal step is incomplete.')
  const escrow = await getAttestation(wallet, escrowUid(), contractAddresses.Sepolia)
  const decoded = escrowClient.decodeObligation(escrow.data)
  const oracle = (value('oracle') || account) as Address
  log('Confirm the arbitration request in OKX.')
  const hash = await oracleClient.requestArbitration(state.fulfillmentUid, oracle, decoded.demand)
  await wallet.waitForTransactionReceipt({ hash })
  state.demand = decoded.demand
  state.demandContext = oracleDecisionContext(decoded.demand)
  state.arbitrationRequested = true
  save()
  log('Arbitration requested from PatchCourt relay oracle.', { tx: hash })
})
$<HTMLButtonElement>('loadInstruction').onclick = buttonEvent(async () => {
  const { instruction } = await matchingLatestFinalInstruction()
  log('Matching latest-final PatchCourt instruction verified.', instruction)
})
$<HTMLButtonElement>('arbitrate').onclick = buttonEvent(async () => {
  const { oracleClient } = ready()
  const { instruction, demandContext } = await matchingLatestFinalInstruction()
  log(`Confirm the latest-final ${instruction.outcome} instruction in OKX.`)
  const hash = await oracleClient.arbitrate(instruction.fulfillment_uid, demandContext, instruction.decision)
  await wallet.waitForTransactionReceipt({ hash })
  log('PatchCourt instruction recorded on Arkhai.', { instruction, tx: hash })
})
$<HTMLButtonElement>('signRelay').onclick = buttonEvent(async () => {
  const { wallet, account } = ready()
  if (!state.relay) throw new Error('Deploy Relay v2 first.')
  const authorized = await wallet.readContract({
    address: state.relay, abi: RELAY_ABI, functionName: 'isSigner', args: [account],
  })
  if (!authorized) throw new Error('Connected account is not an authorized Relay v2 signer.')
  const { instruction } = await matchingRelayInstruction()
  log('Confirm the context-bound Relay v2 EIP-712 signature in OKX.', {
    caseId: instruction.caseId, round: instruction.round, escrowUid: instruction.escrowUid,
    fulfillmentUid: instruction.fulfillmentUid, demandHash: instruction.demandHash,
  })
  const signature = await wallet.signTypedData({
    account,
    domain: relayDomain(sepolia.id, state.relay),
    types: relayInstructionTypes,
    primaryType: 'Instruction',
    message: instruction,
  })
  const signatures = state.relayAuth!.signatures.filter(
    item => item.signer.toLowerCase() !== account.toLowerCase(),
  )
  signatures.push({ signer: account, signature })
  state.relayAuth!.signatures = signatures
  save()
  log('Relay signature stored locally. Switch OKX account to collect the other signer.', {
    signer: account, signatures: signatures.length,
  })
})
$<HTMLButtonElement>('queueRelay').onclick = buttonEvent(async () => {
  const { wallet, account } = ready()
  if (!state.relay || !state.relayAuth) throw new Error('Relay signing is incomplete.')
  const { instruction } = await matchingRelayInstruction()
  const collected = [...state.relayAuth.signatures].sort(
    (a, b) => a.signer.toLowerCase().localeCompare(b.signer.toLowerCase()),
  )
  const configuredSigners = [getAddress(value('relaySignerA')), getAddress(value('relaySignerB'))]
  await verifyRelayQuorum({
    chainId: sepolia.id, relay: state.relay, instruction,
    signatures: collected.map(item => item.signature),
    signers: configuredSigners, threshold: 2,
  })
  log('Confirm queueing the 2-of-2 instruction in OKX.')
  const hash = await wallet.writeContract({
    account, address: state.relay, abi: RELAY_ABI, functionName: 'queue',
    args: [instruction, collected.map(item => item.signature)],
  })
  await wallet.waitForTransactionReceipt({ hash })
  const key = await wallet.readContract({
    address: state.relay, abi: RELAY_ABI, functionName: 'flowKey', args: [instruction],
  })
  const pending = await wallet.readContract({
    address: state.relay, abi: RELAY_ABI, functionName: 'pending', args: [key],
  }) as readonly [Hex, bigint, bigint, bigint]
  log('Relay instruction queued. Execute after the timelock.', {
    tx: hash, executeAfter: new Date(Number(pending[1]) * 1000).toISOString(),
  })
})
$<HTMLButtonElement>('executeRelay').onclick = buttonEvent(async () => {
  const { wallet, account } = ready()
  if (!state.relay) throw new Error('Deploy Relay v2 first.')
  const { instruction, demandContext } = await matchingRelayInstruction()
  log('Confirm permissionless Relay v2 execution in OKX.')
  const hash = await wallet.writeContract({
    account, address: state.relay, abi: RELAY_ABI, functionName: 'execute',
    args: [instruction, demandContext],
  })
  await wallet.waitForTransactionReceipt({ hash })
  log('Relay v2 executed the finalized PatchCourt instruction on Arkhai.', { tx: hash })
})
$<HTMLButtonElement>('collect').onclick = buttonEvent(async () => {
  const { escrowClient } = ready()
  const { instruction } = await matchingLatestFinalInstruction()
  if (!instruction.decision) throw new Error('A REJECTED instruction cannot collect escrow.')
  log('Confirm escrow collection in OKX.')
  const hash = await escrowClient.collect(instruction.escrow_uid, instruction.fulfillment_uid)
  await wallet.waitForTransactionReceipt({ hash })
  log('Approved escrow collected.', { tx: hash })
})
$<HTMLButtonElement>('clear').onclick = () => { logEl.textContent = 'Audit view cleared. Persistent flow IDs were kept.' }

hydrate()

function initLanding() {
  const reveal = document.querySelectorAll<HTMLElement>('[data-reveal]')
  if ('IntersectionObserver' in window) {
    const revealObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        entry.target.classList.add('is-in')
        revealObserver.unobserve(entry.target)
      }
    }, { rootMargin: '0px 0px -12% 0px', threshold: 0.1 })
    reveal.forEach(item => revealObserver.observe(item))

    const storyItems = [...document.querySelectorAll<HTMLElement>('.story-item')]
    const storyPictures = [...document.querySelectorAll<HTMLElement>('.story-pictures img')]
    const storyCount = document.querySelector<HTMLElement>('.story-count')
    const showStory = (index: number) => {
      storyItems.forEach((item, itemIndex) => item.classList.toggle('is-active', itemIndex === index))
      storyPictures.forEach((picture, pictureIndex) => picture.classList.toggle('is-on', pictureIndex === index))
      if (storyCount) storyCount.textContent = `${index + 1} of ${storyItems.length} · ${storyItems[index]?.dataset.state ?? ''}`
    }
    const storyObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) if (entry.isIntersecting) showStory(storyItems.indexOf(entry.target as HTMLElement))
    }, { rootMargin: '-45% 0px -45% 0px' })
    storyItems.forEach(item => storyObserver.observe(item))
    showStory(0)
  } else {
    reveal.forEach(item => item.classList.add('is-in'))
  }

  const evidenceForm = document.querySelector<HTMLFormElement>('#evidenceCheck')
  const evidenceInput = document.querySelector<HTMLInputElement>('#evidenceInput')
  const evidenceResult = document.querySelector<HTMLOutputElement>('#evidenceResult')
  const checkEvidence = () => {
    if (!evidenceInput || !evidenceResult) return
    const submitted = evidenceInput.value.trim()
    const fullSha = /(?:^|\/)([a-f0-9]{40})(?:\/|$)/i.exec(submitted)?.[1] ?? (/^[a-f0-9]{40}$/i.test(submitted) ? submitted : '')
    const mutable = /(?:\/|^)(main|master|head)(?:\/|$)/i.test(submitted)
    const httpError = /(?:^|\b)(404|403|500)(?:\b|$)/.test(submitted)
    if (fullSha && !mutable && !httpError) {
      evidenceResult.dataset.status = 'pass'
      evidenceResult.innerHTML = '<strong>SHA MATCH</strong><span>Immutable ref is eligible for validator review.</span>'
    } else {
      evidenceResult.dataset.status = 'fail'
      const reason = mutable ? 'Mutable GitHub refs cannot produce approval.' : httpError ? 'A non-success response fails closed.' : 'A full 40-character commit SHA is required.'
      evidenceResult.innerHTML = `<strong>FAIL CLOSED</strong><span>${reason}</span>`
    }
  }
  evidenceForm?.addEventListener('submit', (event) => { event.preventDefault(); checkEvidence() })
  document.querySelectorAll<HTMLButtonElement>('[data-evidence]').forEach(button => {
    button.addEventListener('click', () => {
      if (!evidenceInput) return
      evidenceInput.value = button.dataset.evidence ?? ''
      checkEvidence()
    })
  })
}

initLanding()
