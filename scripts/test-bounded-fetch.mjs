import assert from 'node:assert/strict'
import http from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { fetchBoundedJson } from './lib/bounded-fetch.mjs'

const server = http.createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'application/json', 'content-length': '100000' })
  response.write('{"data":"')
  const interval = setInterval(() => response.write('x'.repeat(100)), 20)
  response.on('close', () => clearInterval(interval))
})
let resolveClosed
const closed = new Promise((resolve) => { resolveClosed = resolve })
server.on('request', (_request, response) => {
  response.once('close', () => resolveClosed(true))
})
await new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(0, '127.0.0.1', resolve)
})
try {
  await assert.rejects(
    fetchBoundedJson(`http://127.0.0.1:${server.address().port}/oversized`, {
      maxBytes: 64,
      timeoutMs: 1_000,
    }),
    /HTTP response exceeds 64 bytes/,
  )
  assert.equal(await Promise.race([closed, delay(1_000, false)]), true,
    'rejecting the oversized body must close the response stream')
} finally {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
}

assert.deepEqual(await fetchBoundedJson('https://bounded.invalid/data', {
  maxBytes: 64,
  fetchImpl: async () => new Response('{"ok":true}', { headers: { 'content-length': '11' } }),
}), { ok: true })
console.log('Bounded fetch response cancellation passed')
