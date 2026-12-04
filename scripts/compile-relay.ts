import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import solc from 'solc'

const sources = {
  'PatchCourtRelay.sol': { content: readFileSync('contracts/PatchCourtRelay.sol', 'utf8') },
  'MockTrustedOracle.sol': { content: readFileSync('contracts/test/MockTrustedOracle.sol', 'utf8') },
}
const input = {
  language: 'Solidity', sources,
  settings: {
    viaIR: true,
    optimizer: { enabled: true, runs: 200 },
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } },
  },
}
const output = JSON.parse(solc.compile(JSON.stringify(input)))
const errors = (output.errors ?? []).filter((item: any) => item.severity === 'error')
if (errors.length) throw new Error(errors.map((item: any) => item.formattedMessage).join('\n'))
mkdirSync('artifacts', { recursive: true })
for (const [source, contracts] of Object.entries(output.contracts) as [string, Record<string, any>][]) {
  for (const [name, artifact] of Object.entries(contracts)) {
    writeFileSync(`artifacts/${name}.json`, JSON.stringify({
      contractName: name,
      sourceName: source,
      compiler: solc.version(),
      abi: artifact.abi,
      bytecode: `0x${artifact.evm.bytecode.object}`,
      deployedBytecode: `0x${artifact.evm.deployedBytecode.object}`,
    }, null, 2) + '\n')
  }
}
console.log(`Compiled PatchCourtRelay with ${solc.version()}.`)
