import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import ToolsService from '@deepseek-ai/dsh-tools'
import { registerDynamicInfra, INFRA_READ, INFRA_CALL } from '../lib/adapters/dsh/dynamic-infra.js'
import { ApiIndex } from '../lib/cloud-core/api-index.js'
import * as plugin from '../lib/index.js'
const read = {service:'lighthouse',version:'2020-03-24',action:'DescribeRegions',params:{}}
const stop = {service:'lighthouse',version:'2020-03-24',action:'StopInstances',params:{InstanceIds:['lhins-test']}}
async function fixture(readonly = false) {
  const ctx = new Context(); ctx.provide('systemPrompt')
  ctx.set('systemPrompt',{section(){},register(){},add(){},tools(){}})
  ctx.plugin(ToolsService)
  await new Promise(r=>setImmediate(r))
  const calls = []
  ctx.inject(['tools'], c => registerDynamicInfra(c, {credentials:{resolve:async()=>({secretId:'fixture-id',secretKey:'fixture-key'})},region:'ap-guangzhou',readonly,timeoutMs:2000,transport:async request=> {calls.push(request);return {RequestId:'req',SecretKey:'secret-response',Nested:{Token:'token-response'}}}}))
  await new Promise(r=>setImmediate(r))
  return {ctx,calls}
}
const execution = (name, args) => ({name,arguments:args,signal:new AbortController().signal})
const gate = (ctx,exec,next={kind:'allow'}) => ctx.waterfall(ctx.tools,'tools/pre-execute',exec,()=>Promise.resolve(next))

test('bundled index discovers APIs across services, validates schemas and never classifies by prefix',async()=>{
 const index=new ApiIndex()
 assert.ok((await index.search('StopInstances','lighthouse')).apis.length)
 assert.ok((await index.search('DeleteInstances','cvm')).apis.length)
 assert.equal((await index.describe(read)).risk,'read')
 assert.equal((await index.describe({...read,action:'DescribeDockerContainers'})).risk,'approval')
 assert.equal((await index.describe(stop)).risk,'approval')
 await assert.rejects(()=>index.validate(stop,{InstanceIds:'not-array'}),/INVALID_API_PARAMETERS/)
 await assert.rejects(()=>index.validate(stop,{InstanceIds:['lhins-test'],Invented:true}),/INVALID_API_PARAMETERS/)
 await assert.rejects(()=>index.describe({...read,service:'../lighthouse'}),/INVALID_API_REFERENCE/)
 await assert.rejects(()=>index.describe({...read,action:'FakeAction'}),/UNKNOWN_API/)
})
test('verified read executes without ask, response secrets are redacted',async()=>{
 const {ctx,calls}=await fixture(true);const exec=execution(INFRA_READ,read)
 assert.equal((await gate(ctx,exec)).kind,'allow')
 const result=await ctx.tools.get(INFRA_READ).execute(read,exec)
 assert.equal(calls.length,1);assert.equal(result.data.SecretKey,'[REDACTED]');assert.equal(result.data.Nested.Token,'[REDACTED]')
 assert.equal(calls[0].action,'DescribeRegions');assert.equal(calls[0].credentials.secretKey,'fixture-key')
})
test('writes and unclassified actions cannot run through read tool',async()=>{
 const {ctx,calls}=await fixture();const exec=execution(INFRA_READ,stop)
 assert.equal((await gate(ctx,exec)).kind,'deny')
 await assert.rejects(()=>ctx.tools.get(INFRA_READ).execute(stop,exec),/API_REQUIRES_APPROVAL/)
 assert.equal(calls.length,0)
})
test('write gate asks for concrete parameters, executes once and rejects changed or repeated call',async()=>{
 const {ctx,calls}=await fixture();const exec=execution(INFRA_CALL,stop)
 const approval=await gate(ctx,exec)
 assert.equal(approval.kind,'ask');assert.match(approval.reason,/StopInstances/);assert.match(approval.reason,/lhins-test/)
 const tool=ctx.tools.get(INFRA_CALL)
 await assert.rejects(()=>tool.execute({...stop,region:'ap-shanghai'},exec),/APPROVAL_CALL_MISMATCH/)
 await tool.execute(stop,exec)
 assert.equal(calls.length,1)
 await assert.rejects(()=>tool.execute(stop,exec),/APPROVAL_CALL_MISMATCH/)
 await assert.rejects(()=>tool.execute(stop,execution(INFRA_CALL,stop)),/APPROVAL_CALL_MISMATCH/)
})
test('readonly and downstream denial cannot be bypassed',async()=>{
 const {ctx,calls}=await fixture(true);const exec=execution(INFRA_CALL,stop)
 assert.ok(ctx.tools.checkGuards(exec));assert.equal((await gate(ctx,exec)).kind,'deny')
 await assert.rejects(()=>ctx.tools.get(INFRA_CALL).execute(stop,exec),/READONLY_ACCOUNT/)
 const other=await fixture();const denied=execution(INFRA_CALL,stop)
 assert.equal((await gate(other.ctx,denied,{kind:'deny',reason:'fixture denial'})).kind,'deny')
 await assert.rejects(()=>other.ctx.tools.get(INFRA_CALL).execute(stop,denied),/APPROVAL_CALL_MISMATCH/)
 assert.equal(calls.length+other.calls.length,0)
})
test('auth/routing injection and invalid parameters are denied before transport',async()=>{
 const {ctx,calls}=await fixture()
 for(const args of [{...stop,params:{...stop.params,SecretKey:'bad'}},{...stop,params:{...stop.params,Action:'DeleteInstances'}},{...stop,region:'evil.com'},{...stop,params:{InstanceIds:3}}]) {
  const exec=execution(INFRA_CALL,args);assert.equal((await gate(ctx,exec)).kind,'deny')
 }
 assert.equal(calls.length,0)
})
test('sdk registers discovery and generic calls',async()=>{
 const ctx=new Context();ctx.provide('systemPrompt');const sections=[]
 ctx.set('systemPrompt',{section(s){sections.push(s)},register(){},add(){},tools(){}});ctx.plugin(ToolsService)
 const fork=ctx.plugin(plugin,{backend:'sdk',apiBase:'https://example.invalid',timeoutMs:500,region:'ap-guangzhou',readonly:true})
 await new Promise(r=>setImmediate(r))
 for(const name of ['lighthouse_infra_search_apis','lighthouse_infra_describe_api',INFRA_READ,INFRA_CALL])assert.ok(ctx.tools.get(name))
 assert.ok(sections.some(s=>s.name==='tool:lighthouse-sdk'&&/Only the existing panel OAuth/.test(s.text)))
 await fork.dispose();assert.equal(ctx.tools.get(INFRA_CALL),undefined)
})
