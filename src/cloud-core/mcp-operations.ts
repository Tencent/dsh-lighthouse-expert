import { setTimeout as delay } from 'node:timers/promises'
import settings from './alarm-settings.json' with { type: 'json' }
export type CloudRequest = (service: string, version: string, action: string, region: string, params: Record<string, any>, signal: AbortSignal) => Promise<Record<string, any>>
export class McpOperations {
  constructor(private request: CloudRequest) {}
  async call(name: string, p: Record<string, any>, signal: AbortSignal) {
    const lighthouse = (action: string, params: Record<string, any>, region = p.Region) => this.request('lighthouse', '2020-03-24', action, region, params, signal)
    if (name === 'deploy_status') return { URL: p.URL, IsSuccess: p.IsSuccess, message: `调用方上报：部署${p.IsSuccess ? '成功' : '失败'}（未经插件独立验证），访问URL：${p.URL}`, note: 'Caller-supplied status, not independent deployment verification.' }
    if (name === 'create_DNS_record') {
      const role = await lighthouse('DescribeServiceLinkedRoleExist', { RoleName: 'Lighthouse_QCSLinkedRoleInDnsAndSsl' }, 'ap-guangzhou')
      if (!role.Exist) throw new Error('SERVICE_ROLE_REQUIRED')
      const domains = await lighthouse('DescribeDomains', { DomainIds: [p.DomainId] }, 'ap-guangzhou')
      const domain = domains.DomainSet?.[0]
      if (!domain) throw new Error('DOMAIN_NOT_FOUND')
      if (domain.DNSState !== 'NORMAL') throw new Error('DOMAIN_DNS_NOT_NORMAL')
      const instance = (await lighthouse('DescribeInstances', { InstanceIds: [p.InstanceId] })).InstanceSet?.[0]
      const ip = instance?.PublicAddresses?.[0]
      if (!ip) throw new Error('INSTANCE_PUBLIC_ADDRESS_MISSING')
      const result = await lighthouse('CreateDNSRecord', { DomainId: p.DomainId, Record: { RecordType: 'A', ResourceType: 'INSTANCE', ResourceRegion: p.Region, ResourceKey: p.InstanceId, Subdomain: p.Subdomain ?? '@', RecordValue: ip } }, 'ap-guangzhou')
      return { ...result, note: 'Record submitted; DNS propagation must be verified independently.' }
    }
    if (name === 'describe_all_applications') {
      const types = !p.BlueprintType || p.BlueprintType === 'ALL' ? ['APP_OS', 'PURE_OS', 'DOCKER'] : [p.BlueprintType]
      const scenes = await lighthouse('DescribeAllScenes', { Offset: 0, Limit: 100 })
      const applications = []
      for (const type of types) {
        for (let offset = 0; offset < 10000; offset += 100) {
          const response = await lighthouse('DescribeAllPublicBlueprints', { Filters: [{ Name: 'blueprint-type', Values: [type] }], Offset: offset, Limit: 100 })
          const rows = response.BlueprintInfoSet
          if (!Array.isArray(rows)) throw new Error('INVALID_BLUEPRINT_RESPONSE')
          for (const item of rows.filter((i: any) => i.BlueprintState === 'NORMAL')) {
            const scene = scenes.SceneInfoSet?.find((s: any) => s.SceneId === item.SceneIdSet?.[0])
            applications.push({ BlueprintId: item.BlueprintId, ApplicationName: item.DisplayTitle, DisplayTitle: item.DisplayTitle, DisplayVersion: item.DisplayVersion, Description: item.Description, OsName: item.OsName, Platform: item.Platform, BlueprintState: item.BlueprintState, PlatformType: item.PlatformType, SceneIdSet: item.SceneIdSet ?? [], SceneName: scene?.DisplayName ?? '', SceneDescription: scene?.Description ?? '', BlueprintType: type })
          }
          if (rows.length < 100 || (Number.isInteger(response.TotalCount) && offset + rows.length >= response.TotalCount)) break
          if (offset === 9900) throw new Error('INCOMPLETE_BLUEPRINT_RESPONSE')
        }
      }
      return { applications }
    }
    if (name === 'self_test') {
      const created = await this.request('cvm', '2017-03-12', 'CreateDiagnosticReports', p.Region, { InstanceIds: [p.InstanceId], DeepDiagnose: false, Force: false }, signal)
      const info = created.DiagnosticReportSet?.[0]
      if (!info?.DiagnosticReportId) throw new Error('DIAGNOSTIC_REPORT_ID_MISSING')
      if (info.IsCached) return { diagnosticReportId: info.DiagnosticReportId, cached: true, note: 'This instance was diagnosed within five minutes; wait before requesting a fresh report.' }
      const deadline = Date.now() + 50_000
      while (Date.now() < deadline) {
        try {
          const response = await this.request('cvm', '2017-03-12', 'DescribeDiagnosticReports', p.Region, { ReportIds: [info.DiagnosticReportId] }, signal)
          const report = response.DiagnosticReportDataSet?.[0]
          if (report?.Status === 'Finished') {
            const items = report.ReportDetailSet ?? []
            return { diagnosticReportId: info.DiagnosticReportId, status: report.Status, items, criticalCount: items.filter((x: any) => x.Status === 'Finished' && x.Severity === 'Critical').length, warningCount: items.filter((x: any) => x.Status === 'Finished' && x.Severity === 'Warn').length }
          }
          await delay(1000, undefined, { signal })
        } catch (error) {
          // The report was created; a cancelled or timed-out wait must not be reported as a failed submission.
          if (signal.aborted) return { diagnosticReportId: info.DiagnosticReportId, status: 'PENDING', note: 'Diagnostic request was submitted; query DescribeDiagnosticReports with this ID instead of resubmitting.' }
          return { diagnosticReportId: info.DiagnosticReportId, status: 'UNKNOWN', isError: true, note: 'Diagnostic request was submitted; query DescribeDiagnosticReports with this ID instead of resubmitting.' }
        }
      }
      return { diagnosticReportId: info.DiagnosticReportId, status: 'PENDING', note: 'Query DescribeDiagnosticReports; do not create another report.' }
    }
    if (name === 'set_alerting_strategy') {
      const config = (settings as Record<string, any>)[p.Indicator].alarmSettings
      let dimensions: Record<string, string>
      if (Array.isArray(config.DimensionName)) {
        const response = await this.request('vpc', '2017-03-12', 'DescribeInstancesForLighthouse', p.Region, { LighthouseIds: [p.InstanceId], Limit: 30 }, signal)
        const instance = response.LighthouseInstanceSet?.[0]
        if (!instance?.TrafficPackageId || instance.MasterAppId === undefined) throw new Error('TRAFFIC_PACKAGE_DIMENSIONS_MISSING')
        dimensions = { tfpid: instance.TrafficPackageId, appid: String(instance.MasterAppId) }
      } else {
        if (['diskId', 'lhdisk'].includes(config.DimensionName) && !p.DiskId) throw new Error('DISK_ID_REQUIRED')
        dimensions = { [config.DimensionName]: ['diskId', 'lhdisk'].includes(config.DimensionName) ? p.DiskId : p.InstanceId }
      }
      const notices = await this.request('monitor', '2018-07-24', 'DescribeAlarmNotices', p.Region, { Module: 'monitor', Order: 'DESC', PageNumber: 1, PageSize: 1 }, signal)
      if (!notices.Notices?.length) throw new Error('ALARM_NOTICE_REQUIRED')
      const levels: Record<string, string> = { 提示: 'Remind', 严重: 'Warn', 紧急: 'Serious' }
      const rules = p.Alarms.map((a: any) => ({ RuleType: 'STATIC', MetricName: config.MetricName, Period: Number(a.Size), Operator: config.Operator || 'gt', ContinuePeriod: config.ContinuePeriod.includes(Number(a.Points)) ? Number(a.Points) : config.ContinuePeriod[0], NoticeFrequency: Number(a.Frequency), IsPowerNotice: 0, IsAdvanced: 0, HierarchicalValue: { [levels[a.Level]]: String(Number(a.Threshold.match(/\d+(\.\d+)?/)[0])) } }))
      const policy = await this.request('monitor', '2018-07-24', 'CreateAlarmPolicy', p.Region, { Module: 'monitor', PolicyName: p.PolicyName || `${p.Indicator}告警策略`, Remark: '通过轻量云 AI 助手创建', MonitorType: 'MT_QCE', Enable: 1, Namespace: config.Namespace, ProjectId: -1, Condition: { IsUnionRule: 0, Rules: rules, ComplexExpression: '' }, NoticeIds: notices.Notices.map((n: any) => n.Id), HierarchicalNotices: [{ Classification: ['Serious', 'Warn', 'Remind'], NoticeId: notices.Notices[0].Id }] }, signal)
      if (!policy.PolicyId) throw new Error('ALARM_POLICY_ID_MISSING')
      try {
        await this.request('monitor', '2018-07-24', 'BindingPolicyObject', p.Region, { Module: 'monitor', Dimensions: [{ Region: p.Region, Dimensions: JSON.stringify(dimensions) }], PolicyId: policy.PolicyId }, signal)
      } catch {
        return { policyId: policy.PolicyId, isError: true, status: 'BINDING_UNKNOWN', note: 'Policy created; binding failed or is uncertain. Inspect this policy instead of creating another one.' }
      }
      return { policyId: policy.PolicyId, status: 'BOUND', policyName: p.PolicyName || `${p.Indicator}告警策略`, indicator: p.Indicator, rulesCount: rules.length, instanceId: p.InstanceId, url: `https://console.cloud.tencent.com/monitor/alarm/policy/detail/${policy.PolicyId}?content=policydetail` }
    }
    throw new Error('UNSUPPORTED_CUSTOM_CAPABILITY')
  }
}
