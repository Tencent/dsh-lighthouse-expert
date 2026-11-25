import { Ajv } from 'ajv'
import { CommonClient } from 'tencentcloud-sdk-nodejs-common'
import { setTimeout as delay } from 'node:timers/promises'
import catalog from './capabilities.json' with { type: 'json' }
import baseline from './mcp-baseline.json' with { type: 'json' }
export const mcpBaseline = baseline
import { monitorPeriod, analyzeMetric } from './monitor-analysis.js'
import { McpOperations } from './mcp-operations.js'
import type { CloudCredentials, CredentialProvider } from './credentials.js'

export interface Invocation {
  service: string
  version: string
  action: string
  region: string
  params: Record<string, unknown>
  credentials: CloudCredentials
  signal: AbortSignal
  timeoutMs: number
}
export type Transport = (request: Invocation) => Promise<Record<string, any>>
export interface Capability {
  name: string
  description: string
  service: string
  version: string
  action: string
  risk: string
  inputSchema: Record<string, any>
}
export const capabilities: readonly Capability[] = catalog
const ajv = new Ajv({ strict: false, allErrors: true })
const validators = new Map(catalog.map(c => [c.name, ajv.compile(c.inputSchema)]))

export const sdkTransport: Transport = async request => {
  const client = new CommonClient(`${request.service}.tencentcloudapi.com`, request.version, {
    credential: { secretId: request.credentials.secretId, secretKey: request.credentials.secretKey, token: request.credentials.token },
    region: request.region,
    profile: { httpProfile: { reqTimeout: Math.max(1, Math.ceil(request.timeoutMs / 1000)) } },
  })
  return await client.request(request.action, request.params, { signal: request.signal }) as Record<string, any>
}

export class CloudRuntime {
  constructor(private readonly options: { credentials: CredentialProvider; transport?: Transport; region: string; readonly: boolean; timeoutMs: number; catalog?: readonly Capability[] }) {}

  async call(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, any>> {
    const capability = (this.options.catalog ?? catalog).find(c => c.name === name)
    if (!capability) throw new Error('UNSUPPORTED_CAPABILITY')
    if (this.options.readonly && capability.risk !== 'read') throw new Error('READONLY_ACCOUNT')
    const params: Record<string, any> = Object.hasOwn(capability.inputSchema.properties, 'Region')
      ? { Region: this.options.region, ...args } : { ...args }
    if (!validators.get(name)!(params)) throw new Error('INVALID_PARAMETER')
    // Report polling (self-test) legitimately takes longer than a single API call; the timeout still bounds each request.
    const budget = name === 'self_test' ? Math.max(this.options.timeoutMs, 120_000) : this.options.timeoutMs
    const effectiveSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(budget)]) : AbortSignal.timeout(budget)
    if (name === 'describe_instance_login_url') return { url: `https://orcaterm.cloud.tencent.com/terminal?type=lighthouse&instanceId=${encodeURIComponent(String((params as any).InstanceId))}&region=${encodeURIComponent(String(params.Region))}&protocol=auto&from=lh_ai_console` }
    if (['self_test', 'describe_all_applications', 'set_alerting_strategy', 'create_DNS_record', 'deploy_status'].includes(name)) return new McpOperations(this.request.bind(this)).call(name, params, effectiveSignal)
    if (name === 'execute_command') return this.executeCommand(params, effectiveSignal)
    if (name === 'get_monitor_data') return this.monitor(params, effectiveSignal)
    const { Region = this.options.region, ...rawPayload } = params
    let payload: Record<string, any> = rawPayload
    if (name === 'describe_command_tasks') payload = payload.InvocationIds
      ? { Filters: [{ Name: 'invocation-id', Values: payload.InvocationIds }], HideOutput: false }
      : { InvocationTaskIds: payload.InvocationTaskId ? [payload.InvocationTaskId] : payload.InvocationTaskIds, HideOutput: false }
    const domainNames = ['add_domain', 'describe_domains', 'describe_DNS_records', 'delete_DNS_record', 'modify_DNS_record', 'remove_domain']
    if (domainNames.includes(name)) {
      const role = await this.request('lighthouse', '2020-03-24', 'DescribeServiceLinkedRoleExist', 'ap-guangzhou', { RoleName: 'Lighthouse_QCSLinkedRoleInDnsAndSsl' }, effectiveSignal)
      if (!role.Exist) throw new Error('SERVICE_ROLE_REQUIRED')
      if (name === 'modify_DNS_record') {
        const instances = await this.request('lighthouse', '2020-03-24', 'DescribeInstances', String(Region), { InstanceIds: [payload.InstanceId] }, effectiveSignal)
        const ip = instances.InstanceSet?.[0]?.PublicAddresses?.[0]
        if (!ip) throw new Error('INSTANCE_PUBLIC_ADDRESS_MISSING')
        payload = { RecordId: payload.RecordId, RecordType: 'A', ResourceType: 'INSTANCE', ResourceRegion: Region, ResourceKey: payload.InstanceId, Subdomain: payload.Subdomain, RecordValue: ip }
      }
    }
    if (['create_firewall_rules', 'modify_firewall_rules', 'modify_firewall_rule_description', 'delete_firewall_rules'].includes(name)) {
      const current = await this.request('lighthouse', '2020-03-24', 'DescribeFirewallRules', String(Region), { InstanceId: payload.InstanceId }, effectiveSignal)
      if (!Number.isInteger(current.FirewallVersion)) throw new Error('FIREWALL_VERSION_MISSING')
      payload = { ...payload, FirewallVersion: current.FirewallVersion }
      if (name === 'create_firewall_rules') payload.FirewallRules = payload.FirewallRules.flatMap((rule: any) => rule.Protocol === 'ALL'
        ? [{ ...rule, Protocol: 'TCP' }, { ...rule, Protocol: 'UDP' }, ...(rule.Ipv6CidrBlock ? [{ Protocol: 'ICMPv6', Port: 'ALL', Ipv6CidrBlock: rule.Ipv6CidrBlock, Action: rule.Action, FirewallRuleDescription: rule.FirewallRuleDescription }] : [])] : [rule])
    }
    const region = domainNames.includes(name) ? 'ap-guangzhou' : String(Region)
    const data = await this.request(capability.service, capability.version, capability.action, region, payload, effectiveSignal)
    if (name === 'describe_command_tasks') return decodeTasks(data)
    return data
  }

  private async request(service: string, version: string, action: string, region: string, params: Record<string, unknown>, signal: AbortSignal) {
    signal.throwIfAborted()
    const credentials = await this.options.credentials.resolve()
    signal.throwIfAborted()
    try {
      return await (this.options.transport ?? sdkTransport)({ service, version, action, region, params, credentials, signal, timeoutMs: this.options.timeoutMs })
    } catch (error) {
      const code = (error as { code?: string })?.code
      throw new Error(typeof code === 'string' && /^[A-Za-z0-9._-]{1,100}$/.test(code) ? `CLOUD_API_${code}` : 'CLOUD_API_FAILED')
    }
  }

  private async monitor(params: Record<string, any>, signal: AbortSignal) {
    const names: Record<string, string> = { CPU利用率: 'CPUUsage', 内存利用率: 'MemUsage', 公网出带宽: 'WanOuttraffic', 公网入带宽: 'WanIntraffic', 系统盘读IO: 'DiskReadTraffic', 系统盘写IO: 'DiskWriteTraffic', 公网流量包: 'AccOuttraffic' }
    params.Indicators = params.Indicators.map((i: string) => i === '内存使用量' ? '内存利用率' : i)
    const end = params.EndTime !== undefined ? parseMonitorTime(params.EndTime) : new Date()
    const start = params.StartTime !== undefined ? parseMonitorTime(params.StartTime) : new Date(end.getTime() - 6 * 3600000)
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start || end.getTime() - start.getTime() > 30 * 86400000) throw new Error('INVALID_TIME_RANGE')
    let diskId: string | undefined
    if (params.Indicators.some((i: string) => i.startsWith('系统盘'))) {
      const instance = await this.request('lighthouse', '2020-03-24', 'DescribeInstances', params.Region, { InstanceIds: [params.InstanceId] }, signal)
      diskId = instance.InstanceSet?.[0]?.SystemDisk?.DiskId
      if (!diskId) throw new Error('SYSTEM_DISK_ID_MISSING')
    }
    const period = monitorPeriod(start, end)
    const metrics = []
    for (const indicator of params.Indicators) {
      const disk = indicator.startsWith('系统盘')
      const capability = catalog.find(c => c.name === 'get_monitor_data')!
      const data = await this.request(capability.service, capability.version, capability.action, params.Region, {
        Namespace: disk ? 'QCE/BLOCK_STORAGE' : 'QCE/CVM', MetricName: names[indicator], Period: period,
        StartTime: start.toISOString(), EndTime: end.toISOString(),
        Instances: [{ Dimensions: [{ Name: disk ? 'diskId' : 'InstanceId', Value: disk ? diskId : params.InstanceId }] }],
      }, signal)
      metrics.push({ indicator, data, ...analyzeMetric(indicator, data, start, end, period) })
    }
    return { metrics, period, startTime: start.toISOString(), endTime: end.toISOString(), note: 'Structured monitoring with MCP units and sampling periods. Missing points are reported, not filled or interpreted as a cause.' }
  }

  private async executeCommand(params: Record<string, any>, signal: AbortSignal) {
    const submitted = await this.request('tat', '2020-10-28', 'RunCommand', params.Region, {
      InstanceIds: [params.InstanceId], Content: Buffer.from(params.Command).toString('base64'),
      CommandType: String(params.SystemType).toLowerCase() === 'windows' ? 'POWERSHELL' : 'SHELL', Timeout: 1800,
    }, signal)
    const invocationId = submitted.InvocationId
    if (typeof invocationId !== 'string') throw new Error('COMMAND_SUBMISSION_INVALID')
    try {
      for (let attempt = 0; attempt < 10; attempt++) {
        const data = await this.request('tat', '2020-10-28', 'DescribeInvocationTasks', params.Region, { Filters: [{ Name: 'invocation-id', Values: [invocationId] }], HideOutput: false }, signal)
        const task = data.InvocationTaskSet?.[0]
        if (task && !['PENDING', 'RUNNING', 'DELIVERING'].includes(String(task.TaskStatus).toUpperCase())) {
          return { ...decodeTasks(data), invocationId, invocationTaskId: task.InvocationTaskId,
            output: decodeOutput(task.TaskResult?.Output), isError: task.TaskStatus !== 'SUCCESS' || Number(task.TaskResult?.ExitCode ?? 0) !== 0 }
        }
        await delay(1000, undefined, { signal })
      }
    } catch {
      return { invocationId, status: 'UNKNOWN', note: 'Command was submitted. Query describe_command_tasks with InvocationIds (or InvocationTaskId from the returned tasks); do not resubmit.', isError: true }
    }
    return { invocationId, status: 'PENDING', note: 'Query describe_command_tasks with InvocationIds (or InvocationTaskId from the returned tasks); do not resubmit.' }
  }
}
function parseMonitorTime(value: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})?$/.exec(value)
  if (!match) throw new Error('INVALID_TIME_FORMAT')
  const [, year, month, day, hour, minute, second, fraction, zone] = match
  const normalized = `${year}-${month}-${day}T${hour}:${minute}:${second}.${(fraction ?? '').padEnd(3, '0')}`
  const wallClock = new Date(`${normalized}Z`)
  if (!Number.isFinite(wallClock.getTime()) || wallClock.toISOString().slice(0, -1) !== normalized) throw new Error('INVALID_TIME_FORMAT')
  if (zone && zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59)) throw new Error('INVALID_TIME_FORMAT')
  // Legacy timezone-free timestamps use UTC, independent of the host timezone.
  const date = new Date(`${normalized}${zone ?? 'Z'}`)
  if (!Number.isFinite(date.getTime())) throw new Error('INVALID_TIME_FORMAT')
  return date
}
function decodeOutput(value: unknown): string {
  return typeof value === 'string' ? Buffer.from(value, 'base64').toString('utf8').slice(0, 16000) : ''
}
function decodeTasks(data: Record<string, any>) {
  return { ...data, InvocationTaskSet: (data.InvocationTaskSet ?? []).map((task: any) => ({ ...task,
    TaskResult: task.TaskResult ? { ...task.TaskResult, Output: decodeOutput(task.TaskResult.Output) } : undefined })) }
}
