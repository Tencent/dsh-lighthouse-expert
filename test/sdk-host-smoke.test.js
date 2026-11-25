import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import ToolsService from '@deepseek-ai/dsh-tools'
import * as plugin from '../lib/index.js'
test('real Cordis and DSH ToolsService load SDK plugin and dispose registrations', async () => {
  const ctx = new Context()
  ctx.provide('systemPrompt')
  ctx.set('systemPrompt', { section() {}, register() {}, add() {}, tools() {} })
  ctx.plugin(ToolsService)
  const fork = ctx.plugin(plugin, { apiBase:'https://example.com',timeoutMs:20000,region:'ap-guangzhou',readonly:true })
  await new Promise(resolve=>setImmediate(resolve))
  assert.ok(ctx.tools.get('lighthouse_start_instances'))
  assert.ok(ctx.tools.get('lighthouse_get_monitor_data'))
  const list = ctx.tools.get('lighthouse_list_instances')
  const payload = { instances:[{instanceId:'lhins-test',instanceName:'fixture'}],note:'ap-guangzhou only' }
  const rendered = list.output.render({},payload).map(x => x.text).join('\n')
  assert.ok(!rendered.includes('卡片已展示'))
  assert.ok(!rendered.includes('禁止清单'))
  assert.ok(!list.description.includes('6 mainstream'))
  assert.ok(ctx.tools.get('lighthouse_describe_instances').output.presentationMeta)
  assert.deepEqual(ctx.tools.get('lighthouse_describe_instances').output.presentationMeta({}, {data:{InstanceSet:[]}}), {data:{InstanceSet:[]}})
  assert.equal(ctx.tools.get('lighthouse_delete_instances'),undefined)
  // self_test polls for up to 120s; the host timeout must not cut it off earlier.
  assert.ok(ctx.tools.get('lighthouse_self_test').timeoutMs > 120000)
  const denial = ctx.tools.checkGuards({name:'lighthouse_start_instances',arguments:{}})
  assert.ok(denial)
  await fork.dispose()
  assert.equal(ctx.tools.get('lighthouse_start_instances'),undefined)
  const writable = ctx.plugin(plugin, { apiBase:'https://example.com',timeoutMs:20000,region:'ap-guangzhou',readonly:false })
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(ctx.tools.checkGuards({name:'lighthouse_start_instances',arguments:{}}),undefined)
  await writable.dispose()
})
