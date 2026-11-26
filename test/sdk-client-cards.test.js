import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

function client() {
  let loaded
  const React = { createElement: (type, props, ...children) => ({ type, props, children }), useState: v => [v, () => {}], useEffect() {}, useRef: () => ({}) }
  vm.runInNewContext(readFileSync(new URL('../client/client.js', import.meta.url), 'utf8'), { window: { __ModuleLoader__: { load: x => { loaded = x } } } })
  const plugin = loaded.factory(name => { assert.equal(name, 'react'); return React })
  const registrations = new Map()
  const slots = { inject: (_name, fn) => fn(), register: (options, component) => { registrations.set(options.key, component); return () => {} } }
  plugin.apply({ slots, inject() {}, effect() {} })
  return registrations
}
function text(node) {
  if (node == null) return ''
  if (Array.isArray(node)) return node.map(text).join(' ')
  if (typeof node !== 'object') return String(node)
  if (typeof node.type === 'function') return text(node.type(node.props))
  return text(node.children)
}
test('current DSH phase/block metadata renders curated instance cards without stringifying owner callbacks', () => {
  const view = client().get('lighthouse_list_instances')
  const owner = { phase: 'result', block: { meta: { instances: [{ instanceId:'lhins-test',instanceName:'card-fixture',publicIp:'192.0.2.1',state:'RUNNING',cpu:2,memory:2,zone:'ap-guangzhou-1' }], note:'ap-guangzhou only' }, content:[] } }
  owner.circular = owner
  const rendered = text(view(owner))
  assert.ok(rendered.includes('card-fixture'))
  assert.ok(rendered.includes('192.0.2.1'))
  assert.ok(rendered.includes('ap-guangzhou only'))
})
test('SDK describe_instances uses the correct key and maps InstanceSet to cards', () => {
  const view = client().get('lighthouse_describe_instances')
  assert.equal(typeof view,'function')
  const rendered = text(view({ phase:'result',block:{meta:{data:{TotalCount:123,InstanceSet:[{InstanceId:'lhins-test',InstanceName:'sdk-card',PublicAddresses:['192.0.2.2'],InstanceState:'RUNNING',CPU:2,Memory:4,Zone:'ap-guangzhou-1'}]},tool:'describe_instances'},content:[]} }))
  assert.ok(rendered.includes('sdk-card'))
  assert.ok(rendered.includes('192.0.2.2'))
  assert.ok(rendered.includes('123'))
})
test('running and failed tool phases render useful summaries without a fake empty result', () => {
  const view = client().get('lighthouse_list_instances')
  assert.ok(text(view({phase:'start',block:{name:'lighthouse_list_instances'}})).includes('查询中'))
  assert.ok(text(view({phase:'result',block:{isError:true,content:[{type:'text',text:'request failed'}]}})).includes('request failed'))
})
test('long instance lists are collapsed behind an expand control and describe_instances uses the same card', () => {
  const list = Array.from({ length: 124 }, (_, i) => ({ instanceId: `lhins-${i}`, instanceName: `node-${i}`, publicIp: `192.0.2.${i}`, state: i % 2 ? 'RUNNING' : 'STOPPED', cpu: 2, memory: 2, zone: 'ap-guangzhou-1' }))
  const meta = { data: { InstanceSet: list.map((x, i) => ({ InstanceId: x.instanceId, InstanceName: x.instanceName, PublicAddresses: [x.publicIp], InstanceState: x.state, CPU: 2, Memory: 2, Zone: x.zone })), TotalCount: 124 } }
  const view = client().get('lighthouse_describe_instances')
  assert.ok(view)
  const rendered = text(view({ phase: 'result', block: { meta } }))
  const shown = (rendered.match(/node-\d+/g) || [])
  assert.equal(new Set(shown).size, 8)
  assert.ok(rendered.includes('展开全部 124 台'))
  assert.ok(rendered.includes('另有 116 台未显示'))
  assert.ok(rendered.includes('搜索'))
})
