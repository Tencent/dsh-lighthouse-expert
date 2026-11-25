import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import ToolsService from '@deepseek-ai/dsh-tools'
import * as plugin from '../lib/index.js'
import { checkUpdate } from '../lib/adapters/dsh/update-check.js'

test('plugin never exposes secret entry routes or reads external credential records', async () => {
 const ctx=new Context();ctx.provide('systemPrompt');ctx.set('systemPrompt',{section(){},register(){},add(){},tools(){}});ctx.plugin(ToolsService)
 const routes=[],skills=[]
 ctx.provide('webServer');ctx.set('webServer',{register(r){routes.push(r)}})
 ctx.provide('skills');ctx.set('skills',{register(s){skills.push(s);return ()=>{}}})
 let secretReads=0;ctx.provide('credentials');ctx.set('credentials',{readRecord(){secretReads++;throw new Error('must not read')}})
 const fork=ctx.plugin(plugin,{apiBase:'https://example.invalid',timeoutMs:100,region:'ap-guangzhou'})
 await new Promise(r=>setImmediate(r))
 assert.equal(routes.some(r=>r.path==='/lighthouse/accounts'),false)
 assert.ok(ctx.tools.get('lighthouse_check_update'));assert.ok(ctx.tools.get('lighthouse_start_instances'))
 assert.ok(skills.some(s=>s.name==='lighthouse-plugin-update'))
 assert.equal(secretReads,0)
 await fork.dispose()
})
test('update checks never claim registry errors or unverified packages are a safe update',async()=>{
 assert.equal((await checkUpdate(async()=>({ok:false,status:404}))).status,'unavailable')
 const result=await checkUpdate(async()=>({ok:true,json:async()=>({name:'dsh-lighthouse-expert',version:'99.0.0'})}))
 assert.equal(result.status,'unverified-channel')
 assert.equal((await checkUpdate(async()=>{throw new Error('offline')})).status,'unavailable')
})
