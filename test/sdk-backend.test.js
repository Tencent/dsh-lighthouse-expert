import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync } from 'node:fs'
const url = new URL('../lib/adapters/dsh/sdk-backend.js', import.meta.url)
const api = existsSync(url) ? await import(url.href) : {}
test('instance query paginates structured results and reports region failures', async () => {
  assert.equal(typeof api.createSdkBackend, 'function')
  const calls = []
  const backend = api.createSdkBackend({ apiBase: 'https://example.com', timeoutMs: 20000, region: 'ap-guangzhou' }, {
    runtime: { async call(name, args) { calls.push(args); if (args.Region === 'ap-beijing') throw new Error('CLOUD_API_FAILED'); return { TotalCount: 2, InstanceSet: [{ InstanceId: 'lhins-' + args.Offset, InstanceName: 'example', InstanceState: 'RUNNING' }] } } },
    auth: { getAuthStatus: async () => 'authorized' }
  })
  const r = await backend.listInstances('ap-guangzhou')
  assert.equal(r.instances.length, 2)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].Offset, 1)
  const failed = await backend.listInstances('ap-beijing')
  assert.ok(failed.note.includes('failed'))
  assert.equal(failed.regionsQueried.length, 0)
})
test('SDK tool catalog is fixed without fetching remote MCP definitions', async () => {
  const backend = api.createSdkBackend({ apiBase: 'https://example.com', timeoutMs: 20000, region: 'ap-guangzhou' }, { runtime: {}, auth: {} })
  const tools = await backend.listCloudTools()
  assert.ok(tools.some(t => t.name === 'start_instances' && t.interactionType === 'accept'))
  assert.ok(!tools.some(t => t.name === 'delete_instances'))
})
