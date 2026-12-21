import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { checkUpdate, compareVersions, CURRENT_VERSION, prepareNpmUpdate, validUpdateTarget } from './npm-update.js'
export { checkUpdate, compareVersions, prepareNpmUpdate } from './npm-update.js'

const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000
const PREPARE_UPDATE = 'lighthouse_prepare_update'

/** 仅消费已完成检查，不访问更新源；旧安装、过期或损坏的缓存不能触发提醒。 */
export async function readCachedUpdate(statePath: string, now = Date.now()) {
  try {
    const state = JSON.parse(await readFile(statePath, 'utf8'))
    const { result, checkedAt } = state ?? {}
    if (typeof checkedAt !== 'number' || !Number.isFinite(checkedAt) || checkedAt > now || now - checkedAt > 2 * CHECK_INTERVAL_MS ||
      result?.current !== CURRENT_VERSION || result?.status !== 'update-available' ||
      typeof result.candidate !== 'string' || !(compareVersions(result.candidate, CURRENT_VERSION) > 0)) return null
    return { current: CURRENT_VERSION, status: 'update-available', candidate: result.candidate,
      reason: typeof result.reason === 'string' ? result.reason : '', checkedAt }
  } catch {
    return null
  }
}

interface IUpdateSchedulerOptions<T> {
  statePath: string
  check: (signal: AbortSignal) => Promise<T>
  enabled?: boolean
  now?: () => number
  random?: () => number
  schedule?: (callback: () => Promise<void>, delay: number) => () => void
  warn?: (message: string) => void
}

/** 实例级单飞调度；先持久化尝试时间，再请求，失败和重启均受 24 小时间隔限制。 */
export function createUpdateScheduler<T>(options: IUpdateSchedulerOptions<T>) {
  const { statePath, check, enabled = true, now = Date.now, random = Math.random,
    warn = (message: string) => console.warn(`[lighthouse-update] ${message}`),
    schedule = (callback: () => Promise<void>, delay: number) => {
      const timer = setTimeout(() => { void callback() }, delay)
      timer.unref()
      return () => clearTimeout(timer)
    },
  } = options
  const controller = new AbortController()
  let started = false
  let disposed = false
  let lastAttemptAt: number | undefined
  let cancelTimer: (() => void) | undefined
  let inFlight: Promise<T | undefined> | undefined
  let lastResult: T | undefined
  let checkedAt: number | undefined

  async function persist(result?: T) {
    if (result !== undefined) {
      lastResult = result
      checkedAt = now()
    }
    await mkdir(dirname(statePath), { recursive: true, mode: 0o700 })
    const temporary = `${statePath}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, JSON.stringify({ lastAttemptAt, checkedAt, result: lastResult }), { mode: 0o600, flag: 'wx' })
      await rename(temporary, statePath)
    } finally {
      await rm(temporary, { force: true })
    }
  }

  async function loadAttempt(): Promise<boolean> {
    try {
      const data: unknown = JSON.parse(await readFile(statePath, 'utf8'))
      if (typeof data === 'object' && data !== null && 'lastAttemptAt' in data &&
        typeof data.lastAttemptAt === 'number' && Number.isFinite(data.lastAttemptAt) && data.lastAttemptAt >= 0) {
        lastAttemptAt = Math.max(lastAttemptAt ?? 0, data.lastAttemptAt)
        if ('checkedAt' in data && typeof data.checkedAt === 'number' && Number.isFinite(data.checkedAt) &&
          data.checkedAt <= now() && data.checkedAt >= (checkedAt ?? 0) && 'result' in data) {
          lastResult = data.result as T
          checkedAt = data.checkedAt
        }
      } else {
        warn('Invalid update state; starting a new check interval.')
      }
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
      if (error instanceof SyntaxError) {
        warn('Corrupted update state; starting a new check interval.')
        return true
      }
      warn('Cannot read update state; background check deferred.')
      return false
    }
  }

  function queue(delay: number) {
    cancelTimer?.()
    cancelTimer = undefined
    if (!started || !enabled || disposed) return
    cancelTimer = schedule(async () => {
      try { await run(false) } catch { warn('Background update check failed; waiting for the next interval.') }
    }, delay)
  }

  function run(manual: boolean): Promise<T | undefined> {
    if (disposed) return Promise.resolve(undefined)
    if (inFlight) {
      // 后台预检可能因频控或存储错误跳过；手动请求不能把跳过当成检测结果。
      return manual ? inFlight.then(result => result === undefined && !disposed ? run(true) : result) : inFlight
    }
    cancelTimer?.()
    cancelTimer = undefined
    inFlight = (async () => {
      const readable = await loadAttempt()
      if (!manual && !readable) {
        lastAttemptAt = now()
        return undefined
      }
      if (disposed) return undefined
      // 时钟回拨或异常未来时间只延后一天，并修正落盘值，避免永久停止检查。
      if (!manual && lastAttemptAt !== undefined && lastAttemptAt > now()) {
        lastAttemptAt = now()
        try { await persist() } catch { warn('Cannot normalize update state; background check deferred.') }
      }
      if (!manual && lastAttemptAt !== undefined && now() - lastAttemptAt < CHECK_INTERVAL_MS) return undefined
      lastAttemptAt = now()
      try {
        await persist()
      } catch {
        warn('Cannot persist update attempt; background requests are skipped.')
        if (!manual) return undefined
      }
      if (disposed) return undefined
      const result = await check(controller.signal)
      if (!disposed) {
        try { await persist(result) } catch { warn('Cannot cache update result.') }
      }
      return result
    })().finally(() => {
      inFlight = undefined
      queue(Math.max(0, (lastAttemptAt ?? now()) + CHECK_INTERVAL_MS - now()))
    })
    return inFlight
  }

  return {
    start() {
      if (started || disposed) return
      started = true
      queue(30_000 + Math.floor(random() * 30_000))
    },
    checkNow: () => run(true),
    async stop() {
      disposed = true
      cancelTimer?.()
      cancelTimer = undefined
      controller.abort()
      try { await inFlight } catch { warn('Pending update check stopped.') }
    },
  }
}

/** 注册 npm 版本检查和独立审批的安装包准备工具。旧 GitHub 缓存不能用作 npm 结果。 */
export function registerUpdateCheck(ctx: Context, options: { backgroundUpdateCheck?: boolean } = {}) {
  const home = resolve(process.env.DSH_HOME || join(homedir(), '.dsh'), 'lighthouse-expert')
  const statePath = join(home, 'npm-update-check.json')
  const scheduler = createUpdateScheduler({
    statePath,
    enabled: options.backgroundUpdateCheck ?? true,
    check: signal => checkUpdate(fetch, signal),
  })
  ctx.effect(() => {
    scheduler.start()
    return () => scheduler.stop()
  }, 'lighthouse-update-check')
  ctx.tools.register(defineTool({
    name: 'lighthouse_check_update',
    description: 'Check installed Lighthouse plugin version against the official release source. Read-only; never downloads, installs or changes profile. An unavailable response is not an up-to-date result; update-available never auto-installs.',
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ ...value, kind: 'lighthouse-update' }),
    },
    async execute() {
      const result = await scheduler.checkNow()
      return JSON.parse(JSON.stringify(result ?? { current: CURRENT_VERSION, status: 'unavailable', reason: 'Update checker has stopped.' }))
    },
  }))
  const pending = new WeakMap<object, string>()
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name !== PREPARE_UPDATE) return next()
    const args = exec.arguments
    if (!args || typeof args !== 'object' || !('version' in args) || !('integrity' in args)) {
      return { kind: 'deny', reason: 'Missing npm upgrade target.' }
    }
    const { version, integrity } = args
    if (!validUpdateTarget(version, integrity)) return { kind: 'deny', reason: 'Invalid npm upgrade target.' }
    const downstream = await next()
    if (downstream.kind !== 'allow' && downstream.kind !== 'ask') return downstream
    pending.set(exec, `${version}:${integrity}`)
    return { kind: 'ask', reason: `Download and verify dsh-lighthouse-expert@${version} from npm? SHA-512: ${integrity}. Staging only; installation needs separate host approval.` }
  })
  ctx.tools.register(defineTool({
    name: PREPARE_UPDATE,
    description: 'Stage an approved exact npm version and SHA-512 from a fresh lighthouse_check_update. Returns a verified local tarball path. Does not install or restart.',
    parameters: { version: { type: 'string', required: true }, integrity: { type: 'string', required: true } },
    timeoutMs: 65_000,
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute({ version, integrity }, exec) {
      const approved = pending.get(exec)
      pending.delete(exec)
      if (typeof version !== 'string' || typeof integrity !== 'string' || approved !== `${version}:${integrity}`) throw new Error('APPROVAL_CALL_MISMATCH')
      return prepareNpmUpdate(join(home, 'npm-updates'), version, integrity, fetch, exec.signal)
    },
  }))
  ctx.inject(['skills'], c => {
    ;(c as any).skills.register({ name: 'lighthouse-plugin-update', description: '检查 npm 版本，确认后暂存安装包，安装由宿主审批。', invocation: { modelInvocable: true, userInvocable: true }, source: 'bundled', content: `调用 lighthouse_check_update 重新查询官方 npm；unavailable 不代表已是最新版。仅当有新版时，告知当前和目标版本；历史候选不同必须重新确认，不得静默切换。用户确认后，用刚刚返回的 candidate 和 integrity 调用 lighthouse_prepare_update，等待宿主审批。若目标变化或校验失败，停止并重新检查，不重用旧审批。工具返回本地 path 只表示暂存成功。核对当前 profile、包内清单、宿主兼容性及旧包和配置可恢复后，只通过宿主支持并审批的安装接口传入同一份已校验本地包；不按裸包名、latest 或 URL 重新下载，不执行安装脚本绕过宿主。保留 OAuth 和审批策略；重启单独确认，验证实际加载版本后才能报告升级成功。缺少可信包、备份或宿主接口就说明阻塞，不先卸载，不声称自动回滚。` })
  })
  return { readCached: () => readCachedUpdate(statePath) }
}
