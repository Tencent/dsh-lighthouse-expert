import { createOAuthClient, type OAuthClient } from '../../api/oauth.js'
import type { PluginConfig, LighthouseApi, InstanceSummary } from '../../api/types.js'
import { OAuthCredentialProvider, type CredentialProvider } from '../../cloud-core/credentials.js'
import { capabilities, CloudRuntime } from '../../cloud-core/runtime.js'

export function createSdkBackend(config: PluginConfig, dependencies?: {
  runtime?: Pick<CloudRuntime, 'call'>
  auth?: Pick<OAuthClient, 'getAuthStatus' | 'startAuthFlow' | 'pollAuthFlow' | 'revokeAuth'>
  credentials?: CredentialProvider
  readonly?: boolean
}): LighthouseApi {
  const oauth = createOAuthClient(config)
  const auth = dependencies?.auth ?? oauth
  const credentials = new OAuthCredentialProvider(() => oauth.exchangeCredentials())
  const runtime = dependencies?.runtime ?? new CloudRuntime({ credentials: dependencies?.credentials ?? credentials,
    region: config.region, timeoutMs: config.timeoutMs, readonly: dependencies?.readonly ?? false })
  return {
    getAuthStatus: () => dependencies?.credentials && !dependencies.auth ? dependencies.credentials.resolve().then(() => 'authorized' as const, () => 'unauthorized' as const) : auth.getAuthStatus(),
    startAuthFlow: () => auth.startAuthFlow(),
    pollAuthFlow: async id => { const value = await auth.pollAuthFlow(id); if (value.status === 'authorized') credentials.clear(); if (dependencies?.credentials instanceof OAuthCredentialProvider) dependencies.credentials.clear(); return value },
    revokeAuth: async () => { credentials.clear(); if (dependencies?.credentials instanceof OAuthCredentialProvider) dependencies.credentials.clear(); await auth.revokeAuth() },
    async listCloudTools() {
      return capabilities.map(c => ({ name: c.name, displayName: c.description, description: c.description,
        interactionType: c.risk === 'read' ? 'auto' : 'accept', requiredParams: c.inputSchema.required ?? [], inputSchema: c.inputSchema }))
    },
    async callCloudTool(name, args, signal) {
      return JSON.stringify(await runtime.call(name, args, signal))
    },
    async listInstances(region, signal) {
      const regions = region ? [region] : [config.region]
      const instances: InstanceSummary[] = []
      const regionsQueried: string[] = []
      const failed: string[] = []
      for (const current of regions) {
        try {
          let offset = 0
          for (let page = 0; page < 100; page++) {
            const data = await runtime.call('describe_instances', { Region: current, Offset: offset, Limit: 100 }, signal)
            if (!Array.isArray(data.InstanceSet) || !Number.isInteger(data.TotalCount) || data.TotalCount < 0) throw new Error('INVALID_INSTANCE_RESPONSE')
            const rows = data.InstanceSet as Record<string, any>[]
            instances.push(...rows.map(row => ({ instanceId: row.InstanceId, instanceName: row.InstanceName,
              publicIp: (row.PublicAddresses ?? []).join(', '), privateIp: (row.PrivateAddresses ?? []).join(', '),
              zone: row.Zone ?? '', state: row.InstanceState, cpu: row.CPU ?? 0, memory: row.Memory ?? 0, createdAt: row.CreatedTime ?? '' })))
            offset += rows.length
            if (offset >= data.TotalCount) { regionsQueried.push(current); break }
            if (!rows.length || page === 99) throw new Error('INCOMPLETE_INSTANCE_RESPONSE')
          }
        } catch { failed.push(current) }
      }
      return { markdown: '', instances: [...new Map(instances.map(row => [row.instanceId, row])).values()], regionsQueried,
        note: `Query scope: ${regions.join(', ')} only. ${failed.length ? `Regions failed or incomplete: ${failed.join(', ')}; do not infer an empty account.` : 'Other regions have not been queried.'}` }
    },
  }
}
