import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handleLighthouseApi } from '../lib/local-api.js'
test('status exposes effective readonly without secrets', async () => {
  const response = await new Promise(resolve => {
    handleLighthouseApi({method:'GET',url:'/lighthouse?action=status'}, {setHeader(){},end(body){resolve(JSON.parse(body))}}, {getAuthStatus:async()=> 'authorized'}, undefined, {backend:'sdk',readonly:false})
  })
  assert.equal(response.connection.readonly,false)
  assert.deepEqual(Object.keys(response.connection).sort(),['backend','readonly'])
})
