/**
 * 体验轻量云插件 —— host 侧入口。
 *
 * 结构：Config Schema + ctx.tools.register x3 + webServer 路由 + settings 命名空间
 *
 * 安全设计：所有工具 execute 前检查授权状态，未授权返回引导文案，绝不发起云 API 调用。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import { createBridgeBackend } from './api/bridge.js'
import { createMockBackend } from './api/mock.js'
import { createSdkBackend } from './adapters/dsh/sdk-backend.js'
import { registerDynamicInfra } from './adapters/dsh/dynamic-infra.js'
import { OAuthCredentialProvider } from './cloud-core/credentials.js'
import { capabilities } from './cloud-core/runtime.js'
import { registerUpdateCheck } from './adapters/dsh/update-check.js'
import type { AuthStatus, CloudToolSummary, InstanceSummary, LighthouseApi } from './api/types.js'
import { EXPERT_SYSTEM_PROMPT, registerExpertSkills } from './expert.js'
import { handleLighthouseApi } from './local-api.js'

export { loadSkills, parseSkillFile, EXPERT_SYSTEM_PROMPT, TOOL_NAME_NOTE } from './expert.js'

export const name = 'lighthouse-expert'
export const inject = ['tools']

export interface Config {
  backend: 'mock' | 'bridge' | 'sdk'
  readonly?: boolean
  apiBase: string
  timeoutMs: number
  region: string
}

export const Config: Schema<Config> = Schema.object({
  readonly: Schema.boolean().default(false),
  backend: Schema.union(['mock', 'bridge', 'sdk'] as const)
    .default('sdk')
    .description('后端实现：sdk=现有 OAuth 授权、本地 SDK 执行（默认）；bridge=显式 MCP 回退；mock=内置演示数据（开发调试用）'),
  apiBase: Schema.string()
    .default('https://lightai.cloud.tencent.com')
    .description('bridge 模式的后端地址（Lighthouse Agent 云端服务）'),
  timeoutMs: Schema.number().default(20000).description('请求超时（毫秒）'),
  region: Schema.string()
    .default('ap-guangzhou')
    .description('腾讯云地域（云端 MCP 工具必填参数），如 ap-guangzhou / ap-beijing / ap-shanghai'),
})

/** Names the approval card must not echo back (API callers already redact their own tool output). */
function redactArgs(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[nested]'
  if (Array.isArray(value)) return value.map(v => redactArgs(v, depth + 1))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .map(([k, v]) => [k, /secret|token|password|private.?key|credential|authorization/i.test(k) ? '[REDACTED]' : redactArgs(v, depth + 1)]))
  return value
}

/**
 * Cloud write policy shared by every backend: read-only profiles deny writes locally,
 * and other profiles ask the host for approval with the real target (region, instances, arguments).
 */
function installWritePolicy(ctx: Context, config: Config, writes: Set<string>): void {
  const reason = 'This account is read-only; cloud writes are refused.'
  const tools = ctx.tools as unknown as { guard: (fn: (exec: { name: string }) => { reason: string } | undefined) => void }
  tools.guard(exec => config.readonly && writes.has(exec.name) ? { reason } : undefined)
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!writes.has(exec.name)) return next()
    if (config.readonly) return { kind: 'deny', reason } as any
    const downstream = await next()
    if (downstream.kind !== 'allow' && downstream.kind !== 'ask') return downstream
    const a = ((exec as { arguments?: Record<string, unknown> }).arguments ?? {}) as Record<string, unknown>
    const region = typeof a.Region === 'string' && a.Region ? a.Region : config.region
    const target = [a.InstanceId, ...(Array.isArray(a.InstanceIds) ? a.InstanceIds : [])]
      .filter((v): v is string => typeof v === 'string' && v !== '').join(', ')
    return { kind: 'ask', reason: `Cloud write ${exec.name}; region ${region}; target ${target || '(none)'}\nParameters: ${JSON.stringify(redactArgs(a))}` } as any
  })
}

/**
 * Bridge tools are classified by the cloud tool list (fetched once tools are authorized). A read-only profile
 * refuses every cloud tool until that list has loaded, so an unclassified write can never slip through.
 */
function watchCloudTools(ctx: Context, api: LighthouseApi, config: Config, writes: Set<string>): void {
  let classified = false
  const load = () => { void api.listCloudTools().then(tools => {
    for (const t of tools) if (t.interactionType === 'accept') writes.add(`lighthouse_${t.name}`)
    classified = true
  }, () => undefined) }
  if (config.readonly) ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name.startsWith('lighthouse_') && !classified) { load(); return { kind: 'deny', reason: 'This account is read-only; cloud tools are refused until their write classification has loaded.' } as any }
    return next()
  })
  load()
}

export function apply(ctx: Context, config: Config): void {
  const auth = createBridgeBackend(config)
  const credentials = new OAuthCredentialProvider(() => auth.exchangeCredentials())
  const api: LighthouseApi = config.backend === 'sdk' ? createSdkBackend(config, { auth, credentials, readonly: config.readonly })
    : config.backend === 'bridge' ? auth : createMockBackend()
  if (config.backend === 'sdk') registerDynamicInfra(ctx, { credentials, region: config.region,
    readonly: config.readonly ?? false, timeoutMs: config.timeoutMs, authStatus: () => auth.getAuthStatus() })
  registerUpdateCheck(ctx)
  if (config.backend !== 'mock') {
    const writes = new Set(config.backend === 'sdk' ? capabilities.filter(c => c.risk !== 'read').map(c => `lighthouse_${c.name}`) : [])
    if (config.backend === 'bridge') watchCloudTools(ctx, api, config, writes)
    installWritePolicy(ctx, config, writes)
  }
  if (config.backend === 'sdk') {
    ctx.inject(['systemPrompt'], c => {
      const prompt = (c as any).systemPrompt
      prompt.section({ name: 'tool:lighthouse-sdk', order: 220, text: 'SDK mode: use only registered lighthouse_* tools and their actual schemas. Do not use cloud CLIs or bash to bypass approval. Tool results are structured JSON; paginate using TotalCount, Offset and Limit, not Markdown row counts. lighthouse_list_instances covers only the configured or explicit region, not the whole account. Enumerate describe_regions before claiming account-wide coverage. Missing tools are unsupported; never invent a tool. Monitoring returns raw datapoints without unit conversion. After a command is submitted, follow InvocationId with describe_command_tasks instead of resubmitting. Only the existing panel OAuth supplies credentials. Dynamic API tools use the same OAuth; cloud permission denial is final and is reported as-is. Use lighthouse_check_update when asked to check plugin updates; checking never installs.' })
    })
  }
  /** 动态注册云端全部工具（幂等）；启动时试一次（已有 token 场景），授权成功后回调再触发 */
  const ensureCloudTools = ensureCloudToolsRegistered(ctx, api, config)
  void ensureCloudTools()

  // ---- 精修工具 A：实例列表（多地域并行，内置 Region 处理）----
  ctx.tools.register(defineTool({
    name: 'lighthouse_list_instances',
    description:
      config.backend === 'sdk' ? "List Tencent Cloud Lighthouse instances in the configured or explicitly specified region. Pass region when the user names one. This does not cover the whole account; preserve the returned coverage note. Query data does not prove that a browser card rendered; provide a readable list or pagination when requested. If unauthorized, direct the user to the Lighthouse plugin panel." : "List the user's Tencent Cloud Lighthouse (轻量应用服务器) instances: name, public IP, state, zone and specs. ALWAYS call this when the user asks about their cloud servers (我的服务器 / 实例列表 / 哪些在跑 / 机器状态). By default it queries 6 mainstream regions in parallel (北京/上海/广州/成都/南京/香港); if the user names a specific region (东京/新加坡/硅谷...), pass it as the region parameter. If the result says not authorized, tell the user to open the 🚀体验轻量云插件 panel in the left sidebar.",
    parameters: {
      region: {
        type: 'string',
        description: config.backend === 'sdk' ? 'Optional region code. Omit to query only the configured region.' : 'Optional region code (e.g. ap-tokyo / ap-singapore / na-siliconvalley). Omit to query 6 mainstream regions in parallel.',
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [
        { type: 'text', text: renderInstances(value as unknown as InstancesPayload) },
      ],
      presentationMeta: (_args, value) => ({ kind: 'lighthouse-instances', ...(value as object) }),
    },
    presentCall: () => ({ card: 'generic', title: '轻量云 · 查询实例', kind: 'read', content: [] }),
    presentResult: (_args, { isError }) => ({
      card: 'generic',
      title: isError ? '轻量云 · 未授权' : '轻量云 · 实例列表',
      content: [],
    }),
    timeoutMs: config.timeoutMs,
    async execute(args, exec) {
      const auth = await api.getAuthStatus()
      if (auth !== 'authorized') return unauthorized(auth)
      const r = await api.listInstances(String(args.region || ''), exec.signal)
      return cloneJson(r)
    },
  }))

  // ---- 精修工具 B：云端能力清单（云侧 MCP tools/list 透出，不触云资源）----
  // 注：实例重启/停止等具体操作随云端工具动态注册（accept 标记自动走 DSH 审批）；
  //     当前云端 60 工具中无 reboot_instances（只有 start_instances），已反馈云端补齐。
  ctx.tools.register(defineTool({
    name: 'lighthouse_list_cloud_tools',
    description:
      "List the cloud capabilities (MCP tools) available to the user after Tencent Cloud authorization, e.g. describe_instances / create_firewall_rules / describe_regions. ALWAYS call this when the user asks what cloud operations they can use (云端有哪些能力 / 能做什么 / 支持哪些操作 / 有哪些API). Returns tool names, Chinese display names, descriptions and required params. This only reads the capability list and does NOT touch any cloud resources.",
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [
        { type: 'text', text: renderCloudTools(value as unknown as CloudToolsPayload) },
      ],
      presentationMeta: (_args, value) => ({ kind: 'lighthouse-cloud-tools', ...(value as object) }),
    },
    presentCall: () => ({ card: 'generic', title: '轻量云 · 云端能力清单', kind: 'read', content: [] }),
    presentResult: (_args, { isError }) => ({
      card: 'generic',
      title: isError ? '轻量云 · 查询失败' : '轻量云 · 云端能力清单',
      content: [],
    }),
    timeoutMs: config.timeoutMs,
    async execute() {
      const auth = await api.getAuthStatus()
      if (auth !== 'authorized') return unauthorized(auth)
      return cloneJson({ tools: await api.listCloudTools() })
    },
  }))

  // ---- 给面板的本地 HTTP 路由（client fetch 同源调用）----
  ctx.inject(['webServer'], (c) => {
    const server = (c as unknown as {
      webServer: {
        register: (route: {
          kind: string
          path: string
          handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
        }) => void
      }
    }).webServer
    server.register({
      kind: 'exact',
      path: '/lighthouse',
      handler: (req, res) => handleLighthouseApi(req, res, api, ensureCloudTools, async () => ({ backend: config.backend, readonly: config.readonly ?? false })),
    })
  })

  // ---- 设置命名空间（client 的 settings.plugin.item 卡片依赖此注册才会 dispatch）----
  ctx.inject(['settings'], (c) => {
    const settings = (c as unknown as {
      settings: {
        register: (ns: string, schema: typeof Config, options?: { base?: Config }) => void
      }
    }).settings
    settings.register('lighthouse', Config, { base: config })
  })

  // ---- 专家 skill：随插件注册业务 skill（实例/防火墙/快照/监控/部署/远程命令/域名/证书）----
  registerExpertSkills(ctx)

  // ---- 系统提示：专家人设 + 安全规则 + 工具使用约定 ----
  ctx.inject(['systemPrompt'], (c) => {
    const prompt = (c as unknown as {
      systemPrompt: {
        section: (section: { name: string; order: number; text: string | (() => string) }) => void
      }
    }).systemPrompt
    prompt.section({
      name: 'tool:lighthouse',
      order: 210,
      text: EXPERT_SYSTEM_PROMPT,
    })
  })
}

// ---- 渲染辅助（对话里的纯文本形态；卡片形态由 client 的 toolview 负责）----

interface InstancesPayload {
  /** 云端返回的 Markdown 表格原文（远端 Agent 为 LLM 优化的格式，直接给对话模型读） */
  markdown?: string
  instances?: InstanceSummary[]
  regionsQueried?: string[]
  note?: string
  isError?: boolean
  message?: string
}

function renderInstances(value: InstancesPayload): string {
  if (value.isError) return value.message ?? '请求失败'
  const coverage = value.note ? `\n（查询范围说明，回答用户时可自然带出）：${value.note}` : ''
  // 远端 Agent 返回 Markdown 表格（为 LLM 优化）——原文直接给对话模型读，最鲁棒
  if (value.markdown) {
    const n = value.instances?.length ?? 0
    return [
      n > 0
        ? `查询返回 ${n} 台实例（内部数据，禁止复述序号给用户）：`
        : '云端返回了实例表格但未解析出结构化数据：',
      value.markdown,
      '按用户要求提供可读清单或分页；未确认前端渲染时，不要声称卡片已显示。',
      coverage,
    ].join('\n')
  }
  const items = value.instances ?? []
  if (!items.length) {
    return [
      '没有查到实例。',
      coverage,
    ].filter(Boolean).join('\n')
  }
  const lines = items.map(
    (it, i) => `${i + 1}. ${it.instanceName || it.instanceId}（instanceId: ${it.instanceId}） · ${it.publicIp} · ${it.state} · ${it.cpu}C${it.memory}G · ${it.zone}`,
  )
  return [
    `查询返回 ${items.length} 台实例（内部序号，禁止复述给用户）：`,
    lines.join('\n'),
    '按用户要求提供可读清单或分页；未确认前端渲染时，不要声称卡片已显示。',
    coverage,
  ].join('\n')
}

interface CloudToolsPayload {
  tools?: CloudToolSummary[]
  isError?: boolean
  message?: string
}

function renderCloudTools(value: CloudToolsPayload): string {
  if (value.isError) return value.message ?? '请求失败'
  const items = value.tools ?? []
  if (!items.length) return '云端未放行任何工具。'
  const lines = items.map(
    (t, i) => `${i + 1}. ${t.displayName || t.name}（${t.name}）${t.requiredParams.length ? ` · 必填参数: ${t.requiredParams.join(', ')}` : ''} —— ${t.description}`,
  )
  return [
    `查询返回 ${items.length} 项云端能力（内部清单，禁止原文复述给用户）：`,
    lines.join('\n'),
    '向用户概括这些能力按类分组即可（如实例/防火墙/快照/域名等），不要逐条罗列全部 60 项。',
  ].join('\n')
}

function cloneJson(value: unknown) {
  return JSON.parse(JSON.stringify(value))
}

/** 未授权统一返回引导文案，不执行任何云 API 调用（curated 与动态注册工具共用） */
const unauthorized = (status: AuthStatus) => ({
  isError: true,
  authStatus: status,
  message:
    status === 'expired'
      ? '腾讯云授权已过期。请点击左侧「🚀体验轻量云插件」入口，按面板引导重新授权后再试。'
      : '尚未完成腾讯云授权。请点击左侧「🚀体验轻量云插件」入口，按面板引导完成授权后再试。',
})

// ---- 动态注册：把云端 MCP 工具全量注册为 lighthouse_{name} ----
// 风险映射：云端 interactionType=accept → DSH execute 类（用户审批硬拦截），auto → read 类（直调）。

/**
 * JSON Schema draft-07（子集）→ dsh-tools value-schema DSL（递归）。
 * 支持嵌套：object 的 properties/required/additionalProperties、array 的 items。
 * 注意：dsh-tools 只接受受限关键词（type/oneOf/properties/required/additionalProperties/
 * items/enum/const + description/title/default/examples），maxLength 等必须丢弃；
 * object 节点的 additionalProperties 必须显式 boolean（云端通常为 false）。
 */
export function translateSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const props = (schema.properties ?? {}) as Record<string, any>
  const required = new Set(((schema.required ?? []) as unknown[]).map(String))
  const params: Record<string, any> = {}
  for (const [key, def] of Object.entries(props)) {
    params[key] = translateSchemaNode(def, required.has(key))
  }
  return params
}

/** 单节点翻译（递归）：类型映射 + 注释保留 + items/properties 递归；isRequired 由父级附加 */
function translateSchemaNode(def: any, isRequired: boolean): Record<string, any> {
  const rawType = String(def?.type ?? 'string')
  const type = rawType === 'integer' || rawType === 'number' ? 'number'
    : rawType === 'boolean' ? 'boolean'
    : rawType === 'array' ? 'array'
    : rawType === 'object' ? 'object'
    : 'string'
  const node: Record<string, any> = { type }
  if (def?.description) node.description = String(def.description)
  if (Array.isArray(def?.enum)) node.enum = def.enum
  if (def?.default !== undefined) node.default = def.default
  if (type === 'array' && def?.items) {
    node.items = translateSchemaNode(def.items, false)
  }
  if (type === 'object' && def?.properties) {
    node.properties = translateSchema(def)
    node.additionalProperties = def.additionalProperties === false ? false : true
  }
  if (isRequired) node.required = true
  return node
}

/** 动态注册入口（幂等）：拉 tools/list → 逐个注册为 lighthouse_{name}。curated 已覆盖的工具跳过。 */
function ensureCloudToolsRegistered(
  ctx: Context,
  api: LighthouseApi,
  config: Config,
): () => Promise<void> {
  let registered = false
  return async () => {
    if (registered) return
    let tools
    try {
      tools = await api.listCloudTools()
    } catch {
      return // 未授权或云端不可达时静默跳过（已有 curated 工具兜底）
    }
    const curated = new Set(config.backend === 'sdk' ? [] : ['describe_instances']) // curated list/describe 已覆盖，避免重复
    const sensitiveNames = new Set<string>() // accept 类工具名（执行前拦截 → 弹审批卡）
    for (const t of tools) {
      if (curated.has(t.name)) continue
      const isSensitive = t.interactionType === 'accept'
      if (isSensitive) { sensitiveNames.add(`lighthouse_${t.name}`) }
      ctx.tools.register(defineTool({
        name: `lighthouse_${t.name}`,
        description: `[${t.displayName || t.name}] ${t.description}${isSensitive ? '（此操作需要用户审批确认后才会执行）' : ''}`,
        parameters: translateSchema(t.inputSchema) as any,
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [
            { type: 'text', text: String((value as any)?.markdown ?? '') },
          ],
          presentationMeta: (_args, value) => value,
        },
        presentCall: () => ({
          card: 'generic',
          title: `轻量云 · ${t.displayName || t.name}`,
          kind: isSensitive ? 'execute' : 'read',
          content: [],
        }),
        presentResult: (_args, { isError }) => ({
          card: 'generic',
          title: `轻量云 · ${t.displayName || t.name}${isError ? '（失败）' : ''}`,
          content: [],
        }),
        timeoutMs: config.timeoutMs + (isSensitive ? 15000 : 0),
        async execute(args, exec) {
          const auth = await api.getAuthStatus()
          if (auth !== 'authorized') return unauthorized(auth)
          const markdown = await api.callCloudTool(t.name, (args ?? {}) as Record<string, unknown>, exec.signal)
          return cloneJson(config.backend === 'sdk' ? { markdown, data: JSON.parse(markdown), tool: t.name } : { markdown, tool: t.name })
        },
      }))
    }
    // accept 类工具的执行前拦截：向 tools/pre-execute 瀑布返回 ask → DSH approval seam 弹审批卡，
    // 用户确认后才放行（硬审批，不依赖提示词约定）
    if (sensitiveNames.size && config.backend !== 'sdk') {
      ctx.on("tools/pre-execute", (exec, next) => {
        if (exec?.name && sensitiveNames.has(exec.name)) {
          return {
            kind: 'ask',
            reason: `「${exec.name.replace(/^lighthouse_/, '')}」属于需要确认的云端操作，请在审批卡中确认后执行`,
          } as any
        }
        return next()
      })
    }
    registered = true
  }
}
