import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync } from 'node:fs'
const file = new URL('../lib/cloud-core/credentials.js', import.meta.url)
const api = existsSync(file) ? await import(file.href) : {}
test('OAuth temporary credentials are cached and concurrent exchanges deduplicated', async () => {
  assert.equal(typeof api.OAuthCredentialProvider, 'function')
  let count = 0
  const provider = new api.OAuthCredentialProvider(async () => {
    count++
    return { secretId: 'id', secretKey: 'key', token: 'token', expiresAt: Date.now() + 600000 }
  })
  const all = await Promise.all(Array.from({ length: 10 }, () => provider.resolve()))
  assert.equal(count, 1)
  assert.equal(all[0].secretId, 'id')
  await provider.resolve()
  assert.equal(count, 1)
  provider.clear()
  await provider.resolve()
  assert.equal(count, 2)
})
test('invalid temporary credentials fail without returning secrets in error', async () => {
  const provider = new api.OAuthCredentialProvider(async () => ({ secretId: 'id', secretKey: 'private-key', token: 'token', expiresAt: 1 }))
  await assert.rejects(() => provider.resolve(), error => error.message === 'TEMPORARY_CREDENTIALS_INVALID')
})
test('clearing credentials during exchange prevents stale credentials from being reused', async () => {
  let finish
  const provider = new api.OAuthCredentialProvider(() => new Promise(resolve => { finish = resolve }))
  const pending = provider.resolve()
  provider.clear()
  finish({ secretId: 'id', secretKey: 'key', token: 'token', expiresAt: Date.now() + 600000 })
  await assert.rejects(() => pending, /CREDENTIALS_CHANGED/)
})
