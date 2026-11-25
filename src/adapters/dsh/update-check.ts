import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { readFileSync } from 'node:fs'
const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'))

export async function checkUpdate(fetcher: typeof fetch = fetch) {
  const current = String(pkg.version)
  try {
    const response = await fetcher('https://registry.npmjs.org/dsh-lighthouse-expert/latest', { signal: AbortSignal.timeout(5000), redirect: 'error' })
    if (!response.ok) return { current, status: 'unavailable', reason: `Registry HTTP ${response.status}; no verified update release.` }
    const data = await response.json() as { name?: string; version?: string }
    // This internal pilot has not established a trusted public npm release channel.
    return { current, status: 'unverified-channel', candidate: typeof data.version === 'string' ? data.version : '', reason: 'The npm package name is not yet verified as this pilot repository release channel. Do not install it automatically.' }
  } catch { return { current, status: 'unavailable', reason: 'Update source unreachable; this does not mean the installed version is latest.' } }
}
export function registerUpdateCheck(ctx: Context) {
  ctx.tools.register(defineTool({ name: 'lighthouse_check_update', description: 'Check installed Lighthouse plugin version and public registry availability. Read-only; never downloads, installs or changes profile. An unverified channel or unavailable response is not an up-to-date result.', parameters: {}, output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] }, async execute() { return JSON.parse(JSON.stringify(await checkUpdate())) } }))
  ctx.inject(['skills'], c => {
    ;(c as any).skills.register({ name: 'lighthouse-plugin-update', description: '检测轻量云插件版本和更新来源；不自动安装。', invocation: { modelInvocable: true, userInvocable: true }, source: 'bundled', content: '用户询问插件版本或更新时，调用 lighthouse_check_update。不可用不等于最新版；unverified-channel 不代表可信升级。当前试点通过用户提供的固定安装包升级，不自动安装公共同名 npm 包。先核对宿主版本和 profile，升级保留 OAuth 配置、审批策略与旧包以便回退。此 Skill 不采集或上报用户 query。' })
  })
}
