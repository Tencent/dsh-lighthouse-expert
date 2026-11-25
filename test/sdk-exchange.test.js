import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBridgeBackend } from '../lib/api/bridge.js'
test('OAuth exchange refreshes once on 401 and sends no cloud request through MCP', async () => {
  const home = await mkdtemp(join(tmpdir(),'pilot-oauth-'))
  await mkdir(join(home,'lighthouse-expert'))
  await writeFile(join(home,'lighthouse-expert','tokens.json'), JSON.stringify({access_token:'old',refresh_token:'refresh',expires_at:Date.now()+600000,scope:'connectors:mcp'}))
  const oldHome = process.env.DSH_HOME, oldFetch = global.fetch
  process.env.DSH_HOME = home
  const paths = []
  global.fetch = async (url, init) => {
    paths.push([url,init.headers])
    if (url.endsWith('/oauth/token')) return {status:200,json:async()=>({access_token:'new',expires_in:600})}
    if (init.headers.authorization === 'Bearer old') return {status:401,json:async()=>({})}
    return {status:200,json:async()=>({secretId:'id',secretKey:'key',token:'session',expiresAt:Date.now()+600000})}
  }
  try {
    const value = await createBridgeBackend({apiBase:'https://example.com',timeoutMs:1000,region:'ap-guangzhou'}).exchangeCredentials()
    assert.equal(value.secretId,'id')
    assert.equal(paths.length,3)
    assert.ok(paths[0][0].endsWith('/cloud/credentials/exchange'))
    assert.ok(!paths.some(([url])=>url.includes('/mcp')))
  } finally {
    global.fetch=oldFetch
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME=oldHome
  }
})
