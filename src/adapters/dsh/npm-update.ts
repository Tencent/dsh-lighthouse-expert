import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const PACKAGE = 'dsh-lighthouse-expert'
const REGISTRY = `https://registry.npmjs.org/${PACKAGE}`
export const CURRENT_VERSION: string = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).version
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*))?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/

function parse(version: string) {
  const match = version.length <= 128 && VERSION.exec(version)
  if (!match || match[0] !== version) return undefined
  const pre = match[4]?.split('.') ?? []
  if (pre.some(id => /^0\d+$/.test(id))) return undefined
  return { core: match.slice(1, 4).map(BigInt), pre }
}

/** SemVer 优先级；兼容旧调用方的 v 前缀。registry 版本本身必须是精确、无前缀的版本。 */
export function compareVersions(a: string, b: string): number {
  const left = parse(a.replace(/^v/, '')), right = parse(b.replace(/^v/, ''))
  if (!left || !right) return NaN
  for (let i = 0; i < 3; i++) if (left.core[i] !== right.core[i]) return left.core[i] > right.core[i] ? 1 : -1
  if (!left.pre.length || !right.pre.length) return Number(!left.pre.length) - Number(!right.pre.length)
  for (let i = 0; i < Math.min(left.pre.length, right.pre.length); i++) {
    const x = left.pre[i], y = right.pre[i]
    if (x === y) continue
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y)
    if (nx && ny) return BigInt(x) > BigInt(y) ? 1 : -1
    return nx !== ny ? (nx ? -1 : 1) : (x > y ? 1 : -1)
  }
  return left.pre.length - right.pre.length
}

function validIntegrity(value: unknown): value is string {
  return typeof value === 'string' && value.length === 95 && /^sha512-[A-Za-z0-9+/]{86}==$/.test(value) &&
    Buffer.from(value.slice(7), 'base64').toString('base64') === value.slice(7)
}

export function validUpdateTarget(version: unknown, integrity: unknown) {
  return typeof version === 'string' && !!parse(version) && compareVersions(version, CURRENT_VERSION) > 0 && validIntegrity(integrity)
}

/** Both Content-Length and the actual streamed body are bounded, including for chunked responses. */
async function* chunks(response: Response, limit: number) {
  if (!response.body || !response.ok || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new Error('Invalid npm response or size limit exceeded.')
  }
  const reader = response.body.getReader()
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw new Error('npm response size limit exceeded.')
      yield value
    }
  } finally {
    try { await reader.cancel() } finally { reader.releaseLock() }
  }
}

async function metadata(selector: string, fetcher: typeof fetch, signal: AbortSignal) {
  const response = await fetcher(`${REGISTRY}/${selector}`, { signal, redirect: 'error', headers: { accept: 'application/json' } })
  const parts: Uint8Array[] = []
  for await (const part of chunks(response, 1024 * 1024)) parts.push(part)
  const { name, version, dist } = JSON.parse(Buffer.concat(parts).toString('utf8'))
  if (name !== PACKAGE || typeof version !== 'string' || !parse(version) || (selector !== 'latest' && selector !== version) ||
    dist?.tarball !== `${REGISTRY}/-/${PACKAGE}-${version}.tgz` || !validIntegrity(dist.integrity)) throw new Error('Invalid npm package metadata.')
  return { version, integrity: dist.integrity as string, tarball: dist.tarball as string }
}

/** Check metadata only; no archive, credentials or user-supplied URLs are used. */
export async function checkUpdate(fetcher: typeof fetch = fetch, signal?: AbortSignal) {
  const current = CURRENT_VERSION
  try {
    const timeout = AbortSignal.timeout(5000)
    const { version: candidate, integrity } = await metadata('latest', fetcher, signal ? AbortSignal.any([signal, timeout]) : timeout)
    if (compareVersions(candidate, current) > 0) return { current, candidate, integrity, status: 'update-available', reason: 'A newer npm version is available. Checking never installs it.' }
    return { current, candidate, status: 'up-to-date', reason: 'Installed version is not older than npm latest.' }
  } catch { return { current, status: 'unavailable', reason: 'Cannot verify npm latest; this does not mean the installed version is latest.' } }
}

/** Stage only the approved version and digest; never extract, install, restart or alter profile configuration. */
export async function prepareNpmUpdate(directory: string, version: string, integrity: string, fetcher: typeof fetch = fetch, signal?: AbortSignal) {
  if (!validUpdateTarget(version, integrity)) throw new Error('Invalid npm upgrade target.')
  const timeout = AbortSignal.timeout(60_000)
  const budget = signal ? AbortSignal.any([signal, timeout]) : timeout
  for (const selector of ['latest', version]) {
    const release = await metadata(selector, fetcher, budget)
    if (release.version !== version || release.integrity !== integrity) throw new Error('npm target changed; check again and request new approval.')
  }
  const response = await fetcher(`${REGISTRY}/-/${PACKAGE}-${version}.tgz`, { redirect: 'error', signal: budget })
  const hash = createHash('sha512')
  async function* archive() {
    for await (const part of chunks(response, 64 * 1024 * 1024)) { hash.update(part); yield part }
  }
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = join(directory, `${randomUUID()}.part`)
  try {
    await writeFile(temporary, archive(), { flag: 'wx', mode: 0o600, signal: budget })
    const digest = hash.digest()
    if (`sha512-${digest.toString('base64')}` !== integrity) throw new Error('npm archive SHA-512 mismatch; package not staged.')
    const path = join(directory, `${PACKAGE}-${version}-${digest.toString('hex')}.tgz`)
    await rename(temporary, path)
    return { version, integrity, path }
  } finally {
    await rm(temporary, { force: true })
  }
}
