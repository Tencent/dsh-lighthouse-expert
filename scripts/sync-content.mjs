import { existsSync, lstatSync, readFileSync, mkdirSync, writeFileSync, unlinkSync, realpathSync } from 'node:fs'
import { resolve, dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { generateContent, digest } from './generate-content.mjs'
import { configuredRemote, withRemoteSnapshot } from './remote-content.mjs'

const managed = path => /^skills\/[a-z][a-z0-9-]*\/(?:SKILL\.md|references\/[\w./-]+\.md)$/.test(path) && !path.split('/').includes('..') || path === 'generated/expert-prompt.txt'
export function syncContent(source, targetArg, { write = false, allowRemove = false } = {}) {
  const target = realpathSync(targetArg), content = generateContent(source)
  if (target === content.source || target.startsWith(content.source + sep) || content.source.startsWith(target + sep)) throw new Error('同步目标与来源不能重叠')
  for (const path of Object.keys(content.files)) if (!managed(path) && path !== 'content-manifest.json') throw new Error(`生成路径不受管理: ${path}`)
  const manifestPath = join(target, 'content-manifest.json')
  function safe(path) {
    let current = target
    for (const part of path.split('/')) {
      current = join(current, part)
      if (existsSync(current) && lstatSync(current).isSymbolicLink()) throw new Error(`目标不允许软链接: ${path}`)
    }
  }
  safe('content-manifest.json')
  const previous = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : { files: {} }
  const removed = Object.keys(previous.files).filter(path => !Object.hasOwn(content.files, path))
  for (const path of Object.keys(previous.files)) {
    if (!managed(path)) throw new Error(`旧 manifest 路径不受管理: ${path}`)
    safe(path)
    if (existsSync(join(target, path)) && digest(readFileSync(join(target, path))) !== previous.files[path]) throw new Error(`生成文件被手工改动，拒绝覆盖: ${path}`)
  }
  const changed = []
  for (const [path, text] of Object.entries(content.files)) {
    safe(path)
    if (!existsSync(join(target, path)) || readFileSync(join(target, path), 'utf8') !== text) changed.push(path)
  }
  if (write) {
    if (removed.length && !allowRemove) throw new Error('同步包含删除；先审阅计划并批准，再使用 --allow-remove')
    for (const path of changed.filter(path => path !== 'content-manifest.json')) {
      mkdirSync(dirname(join(target, path)), { recursive: true })
      writeFileSync(join(target, path), content.files[path])
    }
    for (const path of removed) if (existsSync(join(target, path))) unlinkSync(join(target, path))
    writeFileSync(manifestPath, content.files['content-manifest.json'])
  }
  return { changed, removed, contentVersion: content.manifest.contentVersion, applied: write }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2), options = {}
    const values = new Set(['--source', '--target', '--remote', '--ref'])
    const flags = new Set(['--write', '--allow-remove', '--check'])
    for (let i = 0; i < args.length; i++) {
      const key = args[i]
      if (Object.hasOwn(options, key)) throw new Error(`重复参数: ${key}`)
      if (values.has(key)) {
        const value = args[++i]
        if (!value || value.startsWith('--')) throw new Error(`参数缺少值: ${key}`)
        options[key] = value
      } else if (flags.has(key)) options[key] = true
      else throw new Error(`未知参数: ${key}`)
    }
    if (options['--source'] && (options['--remote'] || options['--ref'])) throw new Error('--source 不能与 --remote/--ref 同时使用')
    if (options['--check'] && options['--write']) throw new Error('--check 不能与 --write 同时使用')
    const target = options['--target'] || fileURLToPath(new URL('../', import.meta.url))
    const apply = source => syncContent(source, target, { write: !!options['--write'], allowRemove: !!options['--allow-remove'] })
    const result = options['--source'] ? apply(options['--source']) : withRemoteSnapshot(
      options['--remote'] || configuredRemote(target), options['--ref'] || 'master', apply,
    )
    console.log(JSON.stringify(result, null, 2))
    if (args.includes('--check') && (result.changed.length || result.removed.length)) process.exitCode = 1
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
