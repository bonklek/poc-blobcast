// Optional slower integration test: actual local signing/KZG, only a modeled
// loopback RPC, no funded key or real chain. Delayed receipts exercise the
// confirmation-only phase after --once has submitted a segment.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { encodeEventTopics, encodeAbiParameters, keccak256, stringToBytes } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { signedTransactionHash } from './lib/publisher-safety.mjs'

const root = process.cwd()
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publisher-once-loopback-'))
const segments = path.join(dir, 'segments')
const statePath = path.join(dir, 'state.json')
const testKey = `0x${randomBytes(32).toString('hex')}`
const account = privateKeyToAccount(testKey)
const station = `0x${'22'.repeat(20)}`
const event = {
  type: 'event',
  name: 'SegmentPublished',
  inputs: [
    { name: 'publisher', type: 'address', indexed: true },
    { name: 'streamIdHash', type: 'bytes32', indexed: true },
    { name: 'sequence', type: 'uint256', indexed: true },
    { name: 'streamId', type: 'string' },
    { name: 'durationMs', type: 'uint64' },
    { name: 'payloadBytes', type: 'uint32' },
    { name: 'payloadSha256', type: 'bytes32' },
    { name: 'codec', type: 'string' },
    { name: 'previousSegmentHash', type: 'bytes32' },
    { name: 'blobVersionedHashes', type: 'bytes32[]' },
  ],
}
const blockHash = `0x${'44'.repeat(32)}`
const hashes = new Set()
const receiptPolls = new Map()

function receipt(hash) {
  if (!hashes.has(hash)) return null
  const count = (receiptPolls.get(hash) || 0) + 1
  receiptPolls.set(hash, count)
  if (count <= 2) return null
  const item = JSON.parse(fs.readFileSync(statePath, 'utf8')).submitted.find((row) => row.txHash === hash)
  assert.ok(item, 'receipt must correspond to a durably submitted item')
  const topics = encodeEventTopics({
    abi: [event], eventName: 'SegmentPublished',
    args: { publisher: account.address, streamIdHash: keccak256(stringToBytes('stream')), sequence: BigInt(item.sequence) },
  })
  const data = encodeAbiParameters(event.inputs.filter((row) => !row.indexed), [
    'stream', 24000n, item.payloadBytes, `0x${item.payloadSha256}`, 'av1-opus/webm',
    item.previousSegmentHash, item.blobVersionedHashes,
  ])
  return {
    transactionHash: hash, transactionIndex: '0x0', blockHash, blockNumber: '0x1',
    from: account.address, to: station, contractAddress: null,
    cumulativeGasUsed: '0x5208', gasUsed: '0x5208', effectiveGasPrice: '0x1',
    blobGasUsed: '0x20000', blobGasPrice: '0x1', status: '0x1', type: '0x3',
    logsBloom: `0x${'00'.repeat(256)}`,
    logs: [{
      address: station, blockHash, blockNumber: '0x1', transactionHash: hash,
      transactionIndex: '0x0', logIndex: '0x0', removed: false, topics, data,
    }],
  }
}

const server = http.createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > 4_000_000) { res.destroy(); return }
  }
  const { method, params, id } = JSON.parse(body)
  let result
  try {
    switch (method) {
      case 'eth_chainId': result = '0xaa36a7'; break
      case 'eth_getTransactionCount': result = '0x0'; break
      case 'eth_getBlockByNumber':
        result = { number: '0x1', hash: blockHash, baseFeePerGas: '0x1', transactions: [] }
        break
      case 'eth_sendRawTransaction':
        result = signedTransactionHash(params[0])
        hashes.add(result)
        break
      case 'eth_getTransactionReceipt': result = receipt(params[0]); break
      case 'eth_getTransactionByHash': result = null; break
      default: throw new Error(`Unexpected modeled RPC method: ${method}`)
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result }))
  } catch (error) {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: error.message } }))
  }
})

try {
  fs.mkdirSync(segments)
  for (let i = 0; i < 2; i++) {
    fs.writeFileSync(path.join(segments, `stream-00000${i}.webm`), `synthetic loopback segment ${i}`)
  }
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}`
  const child = spawn(process.execPath, [
    path.join(root, 'scripts/publish-live-segments-pipelined.mjs'),
    '--dir', segments, '--stream-id', 'stream', '--state', statePath, '--once',
    '--poll-ms', '10', '--send-retries', '1', '--retry-ms', '0',
  ], {
    cwd: dir,
    env: {
      PATH: process.env.PATH || '', SystemRoot: process.env.SystemRoot || '',
      HOME: dir, USERPROFILE: dir, TEMP: dir, TMP: dir,
      CHAIN: 'sepolia', PRIVATE_KEY: testKey, STATION_ADDRESS: station,
      ETH_RPC_URL: url, ETH_SEND_RPC_URLS: url, GAS_LIMIT: '180000',
      MAX_FEE_PER_GAS_GWEI: '1', MAX_PRIORITY_FEE_PER_GAS_GWEI: '0.1', MAX_FEE_PER_BLOB_GAS_GWEI: '1',
    },
  })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk })
  const timer = setTimeout(() => child.kill('SIGKILL'), 240_000)
  try {
    const [code, signal] = await once(child, 'exit')
    assert.equal(code, 0, `Publisher loopback child exited (${signal || code}):\n${output}`)
  } finally {
    clearTimeout(timer)
  }
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
  assert.equal(hashes.size, 1, 'only the same signed transaction may be rebroadcast')
  assert.equal(state.nextSequence, 1)
  assert.equal(state.published.length, 1)
  assert.equal(state.submitted.length, 0, 'wait for the delayed receipt')
  assert.ok([...receiptPolls.values()][0] >= 3, 'receipt delay actually exercised')
  console.log('publisher once loopback: one unique signed transaction, delayed receipt drained')
} finally {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  fs.rmSync(dir, { recursive: true, force: true })
}
