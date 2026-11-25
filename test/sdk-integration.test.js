import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply } from '../lib/index.js'
test('SDK host registers its fixed tools before OAuth and rejects writes via readonly guard', async () => {
  const tools = new Map(), events = new Map(), guards = []
  const ctx = { tools: { register(t) { tools.set(t.name,t) }, guard(fn) { guards.push(fn) } },
    on(name, fn) { events.set(name,fn) }, inject() {} }
  apply(ctx, { backend:'sdk', apiBase:'https://example.com', timeoutMs:20000, region:'ap-guangzhou', readonly:true })
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(tools.has('lighthouse_start_instances'))
  assert.ok(!tools.has('lighthouse_delete_instances'))
  assert.ok(tools.has('lighthouse_describe_instances'))
  assert.ok(guards.length)
  assert.ok(guards.some(guard => guard({name:'lighthouse_start_instances',arguments:{}})))
  const decision = await events.get('tools/pre-execute')({name:'lighthouse_start_instances',arguments:{}}, async () => ({kind:'allow'}))
  assert.equal(decision.kind,'deny')
})
