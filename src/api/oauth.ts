/**
 * OAuth client: panel authorization, token storage and temporary cloud credential exchange.
 *
 * Authorization: POST /workbuddy/oauth/dsh/start → poll GET /workbuddy/oauth/dsh/status → tokens stored locally
 * Refresh:       POST /workbuddy/oauth/token (grant_type=refresh_token, RFC 6749 form encoding)
 * Credentials:   POST /cloud/credentials/exchange (Bearer access_token) → temporary Tencent Cloud credentials
 *
 * Tokens live in $DSH_HOME/lighthouse-expert/tokens.json (mode 0600). Cloud API calls are made by the local SDK;
 * this module never calls cloud APIs itself.
 */
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CloudCredentials } from '../cloud-core/credentials.js'
import type { AuthFlowPoll, AuthFlowStart, AuthStatus, PluginConfig } from './types.js'

interface StoredTokens {
  access_token: string
  refresh_token: string
  /** access_token expiry (ms epoch) */
  expires_at: number
  scope: string
}

export interface OAuthClient {
  getAuthStatus(): Promise<AuthStatus>
  startAuthFlow(): Promise<AuthFlowStart>
  pollAuthFlow(flowId: string): Promise<AuthFlowPoll>
  revokeAuth(): Promise<void>
  exchangeCredentials(): Promise<CloudCredentials>
}

function tokensFilePath(): string {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(dshHome, 'lighthouse-expert', 'tokens.json')
}

async function readTokens(): Promise<StoredTokens | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(tokensFilePath(), 'utf8')) as StoredTokens
    return parsed.access_token ? parsed : null
  } catch {
    return null
  }
}

async function writeTokens(tokens: StoredTokens): Promise<void> {
  const file = tokensFilePath()
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify(tokens, null, 2), { mode: 0o600 })
}

export function createOAuthClient(config: PluginConfig): OAuthClient {
  const base = config.apiBase.replace(/\/+$/, '')

  async function fetchJson(url: string, init: RequestInit): Promise<{ status: number; body: any }> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), config.timeoutMs)
    try {
      const res = await fetch(url, { ...init, signal: controller.signal })
      let body: any = null
      try { body = await res.json() } catch { body = null }
      return { status: res.status, body }
    } finally {
      clearTimeout(timer)
    }
  }

  async function tryRefresh(): Promise<boolean> {
    const tokens = await readTokens()
    if (!tokens?.refresh_token) return false
    const { status, body } = await fetchJson(`${base}/workbuddy/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token }).toString(),
    })
    if (status !== 200 || !body?.access_token) return false
    await writeTokens({
      access_token: body.access_token,
      // The refresh endpoint does not rotate refresh_token; keep the existing one.
      refresh_token: tokens.refresh_token,
      expires_at: Date.now() + Number(body.expires_in || 7200) * 1000,
      scope: body.scope || tokens.scope,
    })
    return true
  }

  // Concurrent callers share one refresh request.
  let refreshPending: Promise<boolean> | undefined
  function refreshOnce(): Promise<boolean> {
    if (!refreshPending) refreshPending = tryRefresh().finally(() => { refreshPending = undefined })
    return refreshPending
  }

  return {
    async exchangeCredentials() {
      let tokens = await readTokens()
      if (!tokens) throw new Error('need reauthorization')
      if (tokens.expires_at <= Date.now() + 60000) {
        if (!await refreshOnce()) throw new Error('need reauthorization')
        tokens = await readTokens()
      }
      const request = (accessToken: string) => fetchJson(`${base}/cloud/credentials/exchange`, {
        method: 'POST', headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' }, body: '{}',
      })
      // Exchanging credentials has no cloud side effect, so one retry after refreshing on 401 is safe.
      let response = await request(tokens!.access_token)
      if (response.status === 401 && await refreshOnce()) {
        tokens = await readTokens()
        response = await request(tokens!.access_token)
      }
      if (response.status !== 200) throw new Error(response.status === 401 ? 'need reauthorization' : 'CREDENTIAL_EXCHANGE_FAILED')
      return { secretId: response.body?.secretId, secretKey: response.body?.secretKey, token: response.body?.token, expiresAt: response.body?.expiresAt }
    },

    async getAuthStatus(): Promise<AuthStatus> {
      const tokens = await readTokens()
      if (!tokens) return 'unauthorized'
      // Treat the last 60s as expired and try to refresh.
      if (tokens.expires_at - Date.now() > 60_000) return 'authorized'
      return await refreshOnce() ? 'authorized' : 'expired'
    },

    async startAuthFlow(): Promise<AuthFlowStart> {
      const { status, body } = await fetchJson(`${base}/workbuddy/oauth/dsh/start`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
      })
      if (status !== 200 || !body?.flowId || !body?.authorizeUrl) {
        throw new Error(body?.error_description || `dsh/start failed: HTTP ${status}`)
      }
      return { flowId: String(body.flowId), authorizeUrl: String(body.authorizeUrl) }
    },

    async revokeAuth(): Promise<void> {
      await fs.rm(tokensFilePath(), { force: true })
    },

    async pollAuthFlow(flowId: string): Promise<AuthFlowPoll> {
      if (!flowId) return { status: 'error', message: 'missing flowId' }
      const { status, body } = await fetchJson(`${base}/workbuddy/oauth/dsh/status?flowId=${encodeURIComponent(flowId)}`, { method: 'GET' })
      if (status !== 200 || !body?.status) {
        return { status: 'error', message: body?.error_description || `dsh/status failed: HTTP ${status}` }
      }
      if (body.status === 'authorized' && body.access_token) {
        // Tokens are handed over once and stored locally; they never pass through the browser.
        await writeTokens({
          access_token: String(body.access_token),
          refresh_token: String(body.refresh_token || ''),
          expires_at: Date.now() + Number(body.expires_in || 7200) * 1000,
          scope: String(body.scope || 'connectors:mcp'),
        })
        return { status: 'authorized' }
      }
      return { status: body.status, ...(body.message ? { message: String(body.message) } : {}) }
    },
  }
}
