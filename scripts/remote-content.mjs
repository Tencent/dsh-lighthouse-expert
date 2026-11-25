import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

function git(cwd, args) {
  const result = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
  // Do not print subprocess stderr: remote URLs may contain credentials.
  if (result.error || result.status !== 0) throw new Error('远程内容获取失败；请检查网络、仓库权限及 ref（目标未同步）')
  return result.stdout.trim()
}
export function configuredRemote(target) {
  if (process.env.LIGHTHOUSE_CONTENT_REMOTE) return process.env.LIGHTHOUSE_CONTENT_REMOTE
  const r = spawnSync('git', ['-C', target, 'config', '--get', 'lighthouse.contentRemote'], { encoding: 'utf8' })
  if (r.status === 0 && r.stdout.trim()) return r.stdout.trim()
  throw new Error('请通过本地 git config lighthouse.contentRemote 或 LIGHTHOUSE_CONTENT_REMOTE 配置内容仓库；配置不进入公开源码')
}
export function withRemoteSnapshot(remote, ref = 'master', action) {
  if (!remote || remote.startsWith('-') || /[\r\n\0]/.test(remote)) throw new Error('非法 remote')
  const shaRef = /^[a-f0-9]{40}$/i.test(ref)
  if (!shaRef && !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(ref)) throw new Error('非法 ref')
  if (!shaRef) git(process.cwd(), ['check-ref-format', `refs/heads/${ref}`])
  const source = mkdtempSync(join(tmpdir(), 'dsh-remote-content-'))
  try {
    git(source, ['init', '--quiet'])
    git(source, ['fetch', '--quiet', '--depth=1', '--no-tags', '--', remote, shaRef ? ref : `refs/heads/${ref}`])
    const sourceCommit = git(source, ['rev-parse', '--verify', 'FETCH_HEAD^{commit}'])
    if (!/^[a-f0-9]{40}$/.test(sourceCommit)) throw new Error('无法锁定来源 SHA')
    if (shaRef && sourceCommit.toLowerCase() !== ref.toLowerCase()) throw new Error('来源 SHA 不匹配')
    // Only content paths are checked out; no source scripts or hooks are executed.
    git(source, ['checkout', '--quiet', sourceCommit, '--', 'skills', 'agents/lighthouse-ops.md'])
    return { ...action(source), sourceCommit, sourceRef: ref }
  } finally {
    rmSync(source, { recursive: true, force: true })
  }
}
