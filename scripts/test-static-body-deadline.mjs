import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { readBoundedResponseBytes } from '../public/decentralized/static-client-io.js'

let cancelCalled = false
const stalled = new Response(new ReadableStream({
  pull() { return new Promise(() => {}) },
  cancel() {
    cancelCalled = true
    return new Promise(() => {})
  },
}))
const outcome = await Promise.race([
  readBoundedResponseBytes(stalled, 64, 'Stalled', { timeoutMs: 10 }).then(
    () => 'success', (error) => error.name,
  ),
  delay(250, 'pending'),
])
assert.equal(cancelCalled, true, 'must request cancellation')
assert.equal(outcome, 'TimeoutError', 'deadline must not wait for an unresponsive cancel')

let headerCancelled = false
const oversized = new Response(new ReadableStream({
  cancel() { headerCancelled = true },
}), { headers: { 'content-length': '1000' } })
await assert.rejects(readBoundedResponseBytes(oversized, 64, 'Oversized'), /exceeds 64 bytes/)
assert.equal(headerCancelled, true, 'header rejection must cancel the body')

const valid = new Response(new Uint8Array([1, 2, 3]))
assert.deepEqual(await readBoundedResponseBytes(valid, 3, 'Valid'), new Uint8Array([1, 2, 3]))
console.log('Static body cancellation and deadline tests passed')
