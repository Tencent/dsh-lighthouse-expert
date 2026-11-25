import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { syncContent } from '../scripts/sync-content.mjs'
import { renameSync } from 'node:fs'

const cli = new URL('../scripts/generate-content.mjs', import.meta.url)
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-content-'))
  const source = join(root, 'source'), output = join(root, 'output')
  mkdirSync(join(source, 'skills', 'example', 'references'), { recursive: true })
  mkdirSync(join(source, 'agents'), { recursive: true })
  writeFileSync(join(source, 'skills', 'example', 'SKILL.md'), '---\nname: example\ndescription: sample\n---\n共享流程。见 [参考](references/check.md)\n<!-- platform:non-dsh:start -->\nWorkBuddy 专属\n<!-- platform:non-dsh:end -->\n')
  writeFileSync(join(source, 'skills', 'example', 'references', 'check.md'), '参考正文')
  writeFileSync(join(source, 'agents', 'lighthouse-ops.md'), '---\nname: lighthouse-ops\n---\n# 腾讯轻量云专家\n先查后改。\n<!-- platform:non-dsh:start -->\nWorkBuddy 连接卡\n<!-- platform:non-dsh:end -->\n')
  return { root, source, output }
}
function run(source, output, extra = []) {
  return spawnSync(process.execPath, [cli.pathname, '--source', source, '--output', output, ...extra], { encoding: 'utf8' })
}
test('生成内容去除显式平台片段且保留 references', () => {
  const { source, output } = fixture(), result = run(source, output)
  assert.equal(result.status, 0, result.stderr)
  const skill = readFileSync(join(output, 'skills/example/SKILL.md'), 'utf8')
  assert.match(skill, /name: lighthouse-example/)
  assert.doesNotMatch(skill, /WorkBuddy/)
  assert.equal(readFileSync(join(output, 'skills/example/references/check.md'), 'utf8'), '参考正文')
  assert.match(readFileSync(join(output, 'generated/expert-prompt.txt'), 'utf8'), /先查后改/)
})
test('相同内容生成相同 manifest；业务变更更新摘要', () => {
  const { source, output, root } = fixture()
  assert.equal(run(source, output).status, 0)
  const before = readFileSync(join(output, 'content-manifest.json'), 'utf8')
  const other = join(root, 'other')
  assert.equal(run(source, other).status, 0)
  assert.equal(readFileSync(join(other, 'content-manifest.json'), 'utf8'), before)
  writeFileSync(join(source, 'skills/example/references/check.md'), '新的业务规则')
  assert.equal(run(source, join(root, 'changed')).status, 0)
  assert.notEqual(readFileSync(join(root, 'changed/content-manifest.json'), 'utf8'), before)
  assert.doesNotMatch(before, /git\.woa|source|WorkBuddy/)
})
test('公开内容含内部链接时拒绝，失败不写输出', () => {
  const { source, output } = fixture()
  writeFileSync(join(source, 'skills/example/references/check.md'), 'https://git.woa.com/private')
  const result = run(source, output)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /公开内容/)
  assert.equal(existsSync(output), false)
})
test('拒绝引用越界与源文件软链接', () => {
  const { source, output, root } = fixture()
  writeFileSync(join(source, 'skills/example/SKILL.md'), '---\nname: example\ndescription: sample\n---\n[秘密](../../secret.md)')
  assert.notEqual(run(source, output).status, 0)
  writeFileSync(join(source, 'skills/example/SKILL.md'), '---\nname: example\ndescription: sample\n---\n正文')
  writeFileSync(join(root, 'secret.md'), '秘密')
  symlinkSync(join(root, 'secret.md'), join(source, 'skills/example/references/secret.md'))
  assert.notEqual(run(source, output).status, 0)
})
test('拒绝不闭合平台标记与输出到来源目录', () => {
  const { source, output } = fixture()
  assert.notEqual(run(source, source).status, 0)
  writeFileSync(join(source, 'agents/lighthouse-ops.md'), '<!-- platform:non-dsh:start -->\n秘密')
  assert.notEqual(run(source, output).status, 0)
})
test('同步检查默认不写，重命名需明确允许删除且不触碰插件代码', () => {
  const { source, output } = fixture()
  mkdirSync(output)
  writeFileSync(join(output, 'plugin.ts'), '插件代码')
  const initial = syncContent(source, output)
  assert.equal(initial.applied, false)
  assert.equal(existsSync(join(output, 'skills')), false)
  syncContent(source, output, { write: true })
  assert.equal(syncContent(source, output).changed.length, 0)
  renameSync(join(source, 'skills/example'), join(source, 'skills/renamed'))
  const file = join(source, 'skills/renamed/SKILL.md')
  writeFileSync(file, readFileSync(file, 'utf8').replace('name: example', 'name: renamed'))
  assert.throws(() => syncContent(source, output, { write: true }), /删除/)
  const plan = syncContent(source, output)
  assert.ok(plan.removed.includes('skills/example/SKILL.md'))
  syncContent(source, output, { write: true, allowRemove: true })
  assert.equal(existsSync(join(output, 'skills/example/SKILL.md')), false)
  assert.equal(existsSync(join(output, 'skills/renamed/SKILL.md')), true)
  assert.equal(readFileSync(join(output, 'plugin.ts'), 'utf8'), '插件代码')
})
test('生成文件被手工修改时拒绝覆盖；共享安全规则变更传播', () => {
  const { source, output } = fixture()
  mkdirSync(output)
  syncContent(source, output, { write: true })
  const prompt = join(output, 'generated/expert-prompt.txt')
  const agent = join(source, 'agents/lighthouse-ops.md')
  writeFileSync(agent, readFileSync(agent, 'utf8').replace('先查后改。', '先查后改。高风险必须二次确认。'))
  syncContent(source, output, { write: true })
  assert.match(readFileSync(prompt, 'utf8'), /高风险必须二次确认/)
  writeFileSync(prompt, '手工修改')
  assert.throws(() => syncContent(source, output, { write: true }), /手工改动/)
})
test('未标记的平台专属内容须失败而不是偷偷删除', () => {
  const { source, output } = fixture()
  writeFileSync(join(source, 'skills/example/references/check.md'), '请调用 mcp_oauth_client.py')
  assert.notEqual(run(source, output).status, 0)
})
