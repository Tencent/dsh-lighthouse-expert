import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import ts from 'typescript'
import vm from 'node:vm'
import { resolve } from 'node:path'
const repo = resolve(process.argv[2] ?? '../lh-ai-mcp-server')
function literal(file, exportName) {
  const text = readFileSync(resolve(repo, file), 'utf8')
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  for (const statement of source.statements) if (ts.isVariableStatement(statement)) {
    for (const d of statement.declarationList.declarations) if (d.name.getText(source) === exportName) {
      return vm.runInNewContext(`(${d.initializer.getText(source).replace(/\s+as const$/, '')})`, {}, { timeout: 1000 })
    }
  }
  throw new Error(`Missing ${exportName}`)
}
const whitelist = literal('src/tools/lighthouse/whiteList.ts', 'WHITE_LIST')
const api = literal('src/tools/lighthouse/lighthouseMcpTools.ts', 'LIGHTHOUSE_APIS').filter(t => whitelist.includes(t.name))
const domains = literal('src/tools/lighthouse/domainAndSSLMcpTools.ts', 'LIGHTHOUSE_DOMAIN_SSL_APIS')
const loader = readFileSync(resolve(repo, 'src/tools/lighthouse/loader.ts'), 'utf8')
const customBlock = loader.match(/const customTools = \[([\s\S]*?)\];/)[1].replace(/\/\/[^\n]*/g, '')
const imports = [...loader.matchAll(/import (\w+) from '([^']+)'/g)]
const custom = imports.filter(m => new RegExp(`\\b${m[1]}\\b`).test(customBlock)).map(m => {
  const path = resolve(repo, 'src/tools/lighthouse', `${m[2].slice(0,-3)}.ts`)
  const text = readFileSync(path, 'utf8')
  return { name: [...text.matchAll(/\bname = '([^']+)'/g)].at(-1)[1], source: path.slice(repo.length+1) }
})
const baseline = { sourceCommit: execFileSync('git',['-C',repo,'rev-parse','HEAD'],{encoding:'utf8'}).trim(), scope:'Lighthouse ToolLoader (filtered Lighthouse APIs + domain APIs + explicitly registered custom tools)', tools:[...api.map(t=>({name:t.name,kind:'api'})),...domains.map(t=>({name:t.name,kind:'api'})),...custom.map(t=>({...t,kind:'custom'}))] }
const file = new URL('../src/cloud-core/capabilities.json', import.meta.url)
const catalog = JSON.parse(readFileSync(file,'utf8'))
for (const t of [...api,...domains]) if (!catalog.some(c=>c.name===t.name)) {
  catalog.push({name:t.name,description:t.description,service:'lighthouse',version:'2020-03-24',action:t.name.split('_').map(w=>w[0].toUpperCase()+w.slice(1)).join(''),risk:'write',inputSchema:{...t.inputSchema,additionalProperties:false}})
}
const mode = process.argv[3]
if(mode==='--generate') {
 writeFileSync(file,JSON.stringify(catalog,null,2)+'\n')
 writeFileSync(new URL('../src/cloud-core/mcp-baseline.json',import.meta.url),JSON.stringify(baseline,null,2)+'\n')
 const config=literal('src/tools/config.ts','ALARM_SETTINGS_CONFIG')
 writeFileSync(new URL('../src/cloud-core/alarm-settings.json',import.meta.url),JSON.stringify(config,null,2)+'\n')
} else {
 const missing=baseline.tools.filter(t=>!catalog.some(c=>c.name===t.name))
 console.log(JSON.stringify({sourceCommit:baseline.sourceCommit,total:baseline.tools.length,missing},null,2))
 if(missing.length)process.exitCode=1
}
console.log(`MCP Lighthouse baseline: ${baseline.tools.length} tools`)
