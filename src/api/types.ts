/**
 * LighthouseApi —— 后端能力抽象层。
 *
 * host 侧（tools / local-api）只依赖这个接口；实现为 adapters/dsh/sdk-backend.ts
 * （OAuth 授权见 api/oauth.ts，云 API 由本地 SDK 调用）。
 *
 * 授权采用轮询模式：面板发起后跳转腾讯云登录页，随后轮询结果；
 * authorized 时令牌由实现方落地本地存储，对外只返回状态（令牌不经过浏览器）。
 */

export type AuthStatus = 'authorized' | 'unauthorized' | 'expired'

/** 实例状态（云端可能返回 SHUTDOWN/FREEZING/RESCUE_MODE 等扩展态，此处不穷举） */
export type InstanceState = 'RUNNING' | 'STOPPED' | 'STARTING' | 'STOPPING' | 'REBOOTING' | (string & {})

export interface InstanceSummary {
  instanceId: string
  instanceName: string
  publicIp: string
  privateIp: string
  zone: string
  state: InstanceState
  cpu: number
  memory: number
  createdAt: string
}

/** 发起授权的结果。authorizeUrl 为 null 时面板跳过跳转直接轮询 */
export interface AuthFlowStart {
  flowId: string
  authorizeUrl: string | null
}

/** 轮询授权状态。authorized 时令牌已被实现方存储，面板只需刷新自身 */
export interface AuthFlowPoll {
  status: 'pending' | 'authorized' | 'error'
  message?: string
}

/** 插件运行配置（与 index.ts 的 Config 字段对齐，避免循环依赖） */
export interface PluginConfig {
  apiBase: string
  timeoutMs: number
  /** 默认腾讯云地域，如 ap-guangzhou / ap-beijing */
  region: string
}

/** 内置能力摘要 */
export interface CloudToolSummary {
  name: string
  displayName: string
  description: string
  requiredParams: string[]
  /** 云端风险标记：accept=需用户确认；auto=可自动执行 */
  interactionType: 'auto' | 'accept' | string
  /** JSON Schema draft-07 参数定义（动态注册时翻译为 DSH 参数格式） */
  inputSchema: Record<string, unknown>
}

/** 实例查询结果 */
export interface InstanceListResult {
  /** 可读文本（可为空） */
  markdown: string
  /** 结构化实例（供面板卡片渲染） */
  instances: InstanceSummary[]
  /** 本次实际查询的地域列表 */
  regionsQueried: string[]
  /** 给 LLM 的覆盖范围提示 */
  note?: string
}

export interface LighthouseApi {
  /** 查询授权状态（含过期时自动刷新尝试） */
  getAuthStatus(): Promise<AuthStatus>
  /** 发起授权流：调用授权服务换取跳转地址 */
  startAuthFlow(): Promise<AuthFlowStart>
  /** 轮询授权流；authorized 时实现方负责把令牌落地存储 */
  pollAuthFlow(flowId: string): Promise<AuthFlowPoll>
  /** 取消授权：删除本机令牌文件，回到未授权状态（云端零存储，无需通知远端） */
  revokeAuth(): Promise<void>
  /** 查询实例；不传地域时查配置地域，传入则查指定地域 */
  listInstances(region?: string, signal?: AbortSignal): Promise<InstanceListResult>
  /** 内置能力清单，给用户展示可用能力 */
  listCloudTools(): Promise<CloudToolSummary[]>
  /** 固定工具调用：返回结构化结果的 JSON 文本 */
  callCloudTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string>
}
