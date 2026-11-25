import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as plugin from '../lib/index.js'
test('first install defaults to the OAuth SDK backend with writes allowed to the approval path', () => {
  const config = plugin.Config({})
  assert.equal(config.backend,'sdk')
  assert.equal(config.readonly,false)
  assert.equal(config.region,'ap-guangzhou')
})
test('explicit bridge and readonly remain honored overrides', () => {
  const config = plugin.Config({ backend:'bridge',readonly:true })
  assert.equal(config.backend,'bridge')
  assert.equal(config.readonly,true)
})
test('removed hybrid backend is rejected and legacy keys are dropped', () => {
  assert.throws(() => plugin.Config({ backend:'hybrid' }), /backend/)
  const legacy = plugin.Config({ credentialSource:'store',tccliProfile:'x',accountId:'x' })
  assert.equal(legacy.backend,'sdk')
})
