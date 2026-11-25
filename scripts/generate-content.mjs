import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const digest = value => createHash('sha256').update(value).digest('hex')
const inside = (root, path) => path === root || path.startsWith(root + sep)
function assertDirectory(path) {
  if (!lstatSync(path).isDirectory() || lstatSync(path).isSymbolicLink()) throw new Error(`非法来源目录: ${path}`)
}
function filesUnder(root) {
  assertDirectory(root)
  const files = []
  function visit(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const path = join(dir, entry.name)
      if (entry.isSymbolicLink()) throw new Error(`不允许软链接: ${path}`)
      if (entry.isDirectory()) visit(path)
      else if (entry.isFile() && entry.name.endsWith('.md')) files.push(path)
      else throw new Error(`来源文件不在公开白名单: ${path}`)
    }
  }
  visit(root)
  return files
}
function stripPlatform(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n'), result = []
  let excluded = false
  for (const line of lines) {
    if (line === '<!-- platform:non-dsh:start -->') {
      if (excluded) throw new Error('嵌套平台标记')
      excluded = true
    } else if (line === '<!-- platform:non-dsh:end -->') {
      if (!excluded) throw new Error('不闭合平台标记')
      excluded = false
    } else if (!excluded) result.push(line)
  }
  if (excluded) throw new Error('不闭合平台标记')
  return result.join('\n')
}
function checkPublic(text, path) {
  if (/git\.woa\.com|\.woa\.com|lighthouse-workbuddy-expert-plugin|WorkBuddy|mcp_oauth_client|连接卡|platform:non-dsh/i.test(text)) throw new Error(`公开内容包含内部或其他平台信息: ${path}`)
  if (/-----BEGIN [\w ]*PRIVATE KEY-----|(?:SecretId|SecretKey|access_token|refresh_token)\s*[:=]\s*["']?[A-Za-z0-9_+/=-]{20,}/i.test(text)) throw new Error(`公开内容疑似含凭据: ${path}`)
}
function adapt(text, names, profile) {
  text = stripPlatform(text)
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    text = text.replace(new RegExp('`' + escaped + '`', 'g'), '`' + profile.skillPrefix + name + '`')
  }
  return text
}
function selectSystem(text, profile) {
  const body = text.replace(/^---\n[\s\S]*?\n---\n/, '')
  const sections = body.split(/(?=^## )/m)
  return sections.filter((section, i) => profile.systemSections.includes(i === 0 ? 'intro' : section.match(/^## (.+)/)?.[1])).join('\n').trim()
}
export function generateContent(sourceArg, profilePath = new URL('../adapters/dsh/profile.json', import.meta.url)) {
  const source = realpathSync(sourceArg)
  const profile = JSON.parse(readFileSync(profilePath, 'utf8'))
  if (!/^[a-z][a-z0-9-]*-$/.test(profile.skillPrefix)) throw new Error('非法 skill 前缀')
  const skillsRoot = join(source, 'skills')
  const paths = filesUnder(skillsRoot)
  const names = readdirSync(skillsRoot).sort()
  if (!names.length || names.some(name => !/^[a-z][a-z0-9-]*$/.test(name))) throw new Error('非法或空 skill 目录')
  for (const name of names) if (!paths.includes(join(skillsRoot, name, 'SKILL.md'))) throw new Error(`缺少 SKILL.md: ${name}`)
  const files = {}
  const note = `> ${profile.authorization}\n> 本文工具名在 DSH 中按 ${profile.toolPrefix}<云端工具名> 注册；特殊映射：${Object.entries(profile.toolAliases).map(([a, b]) => `${a} → ${b}`).join('；')}。\n> ${profile.runtimeRules}\n\n`
  for (const path of paths) {
    const local = relative(skillsRoot, path).split(sep).join('/')
    let text = adapt(readFileSync(path, 'utf8'), names, profile)
    if (local.endsWith('/SKILL.md')) {
      const name = local.split('/')[0]
      if (!text.startsWith('---\n') || !/^description:\s*\S/m.test(text) || !new RegExp('^name: ' + name + '$', 'm').test(text)) throw new Error(`非法 skill frontmatter: ${local}`)
      text = text.replace(/^name: .+$/m, `name: ${profile.skillPrefix}${name}`)
      text = text.replace(/^(---\n[\s\S]*?\n---\n)/, `$1\n${note}`)
    }
    checkPublic(text, local)
    files['skills/' + local] = text
  }
  for (const [path, text] of Object.entries(files)) {
    const targets = [...text.matchAll(/\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g)].map(match => match[1])
    for (const target of targets) {
      if (/^https?:\/\//.test(target) || target.startsWith('#')) continue
      const decoded = decodeURIComponent(target.split('#')[0])
      if (isAbsolute(decoded) || decoded.includes('\\') || /^[\w+.-]+:/.test(decoded)) throw new Error(`非法引用: ${path}: ${target}`)
      const base = resolve('/', dirname(path)), resolved = resolve(base, decoded)
      if (!inside(resolve('/', 'skills', path.split('/')[1]), resolved)) throw new Error(`引用越界: ${path}: ${target}`)
      if (!Object.hasOwn(files, relative('/', resolved).split(sep).join('/'))) throw new Error(`引用不存在: ${path}: ${target}`)
    }
  }
  const agentPath = join(source, 'agents/lighthouse-ops.md')
  if (lstatSync(agentPath).isSymbolicLink() || realpathSync(agentPath) !== agentPath) throw new Error('专家提示来源软链接')
  const prompt = selectSystem(adapt(readFileSync(agentPath, 'utf8'), names, profile), profile)
  if (!prompt) throw new Error('缺少共享系统提示')
  files['generated/expert-prompt.txt'] = `${prompt}\n\n## DSH 平台规则\n${profile.authorization}\n${profile.runtimeRules}\n详细流程加载 lighthouse-* skill；实例查询使用 lighthouse_list_instances。\n`
  for (const [path, text] of Object.entries(files)) checkPublic(text, path)
  const hashes = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b, 'en')).map(([path, text]) => [path, digest(text)]))
  const manifest = { schemaVersion: 1, adapterVersion: profile.version, adapterDigest: digest(JSON.stringify(profile)), contentVersion: digest(JSON.stringify(hashes)), skills: names.map(name => profile.skillPrefix + name), files: hashes }
  files['content-manifest.json'] = JSON.stringify(manifest, null, 2) + '\n'
  return { source, files, manifest }
}
export function writeFresh(outputArg, content) {
  const output = resolve(outputArg)
  const parent = realpathSync(dirname(output))
  const canonical = join(parent, output.split(sep).at(-1))
  if (inside(content.source, canonical) || inside(canonical, content.source)) throw new Error('输出不能覆盖来源')
  if (existsSync(output)) throw new Error('输出目录必须不存在；请生成到新的暂存目录')
  mkdirSync(output)
  for (const [path, text] of Object.entries(content.files)) {
    mkdirSync(dirname(join(output, path)), { recursive: true })
    writeFileSync(join(output, path), text)
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2)
    const source = args[args.indexOf('--source') + 1], output = args[args.indexOf('--output') + 1]
    if (!args.includes('--source') || !args.includes('--output') || !source || !output) throw new Error('用法: node scripts/generate-content.mjs --source <内容来源> --output <新暂存目录>')
    const content = generateContent(source)
    writeFresh(output, content)
    console.log(`生成 ${content.manifest.skills.length} 个 skill，内容版本 ${content.manifest.contentVersion}`)
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
