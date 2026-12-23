import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publisher-once-'))
const files = ['stream-000000.webm', 'stream-000001.webm']

function run(script, flags, expected, verb) {
  const result = spawnSync(process.execPath, [
    script, '--dir', dir, '--stream-id', 'stream', '--poll-ms', '1', '--dry-run', ...flags,
  ], {
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      PATH: process.env.PATH || '',
      SystemRoot: process.env.SystemRoot || '',
      TEMP: os.tmpdir(),
      TMP: os.tmpdir(),
      ETH_RPC_URL: '',
      ETH_SEND_RPC_URLS: '',
      PRIVATE_KEY: '',
      STATION_ADDRESS: '',
      CHAIN: 'sepolia',
    },
  })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  const sequences = [...result.stdout.matchAll(new RegExp(`would ${verb} seq (\\d+):`, 'g'))].map((match) => Number(match[1]))
  assert.deepEqual(sequences, expected, `${script} ${flags.join(' ')}`)
  assert.match(result.stdout, /dry run complete: no state written/)
  assert.deepEqual(fs.readdirSync(dir).sort(), files)
}

try {
  for (const [index, file] of files.entries()) fs.writeFileSync(path.join(dir, file), `synthetic segment ${index}`)
  run('scripts/publish-live-segments.mjs', ['--once'], [0], 'publish')
  run('scripts/publish-live-segments-pipelined.mjs', ['--exit-when-caught-up'], [0, 1], 'submit')
  run('scripts/publish-live-segments-pipelined.mjs', ['--once'], [0], 'submit')
  run('scripts/publish-live-segments-pipelined.mjs', ['--once', '--exit-when-caught-up'], [0], 'submit')
  console.log('publisher once and catch-up tests ok')
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
