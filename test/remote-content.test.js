import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
const cli = new URL('../scripts/sync-content.mjs', import.meta.url).pathname
function git(dir, ...args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.trim()
}
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'remote-content-test-'))
  const source = join(root, 'source'), target = join(root, 'target')
  mkdirSync(join(source, 'skills/example'), { recursive: true })
  mkdirSync(join(source, 'agents'))
  mkdirSync(target)
  git(source, 'init', '-b', 'master')
  git(source, 'config', 'user.name', 'Test')
  git(source, 'config', 'user.email', 'test@example.com')
  writeFileSync(join(source, 'skills/example/SKILL.md'), '---\nname: example\ndescription: example\n---\n业务一\n')
  writeFileSync(join(source, 'agents/lighthouse-ops.md'), '---\nname: expert\n---\n# 专家\n先查后改\n')
  git(source, 'add', '.')
  git(source, 'commit', '-m', 'one')
  const sha = git(source, 'rev-parse', 'HEAD')
  return { root, source, target, sha }
}
function run(args) { return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' }) }
test('默认远程 master，输出锁定 SHA且忽略未提交改动', () => {
  const { source, target, sha } = fixture()
  writeFileSync(join(source, 'skills/example/SKILL.md'), '未提交秘密')
  const r = run(['--remote', source, '--target', target, '--write'])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(JSON.parse(r.stdout).sourceCommit, sha)
  assert.match(readFileSync(join(target, 'skills/example/SKILL.md'), 'utf8'), /业务一/)
  assert.doesNotMatch(readFileSync(join(target, 'content-manifest.json'), 'utf8'), /sourceCommit|source|remote/)
})
test('指定 SHA 重现旧版本，默认 master 获取新版本', () => {
  const { root, source, target, sha } = fixture()
  writeFileSync(join(source, 'skills/example/SKILL.md'), '---\nname: example\ndescription: example\n---\n业务二\n')
  git(source, 'add', '.')
  git(source, 'commit', '-m', 'two')
  const old = run(['--remote', source, '--ref', sha, '--target', target, '--write'])
  assert.equal(old.status, 0, old.stderr)
  assert.match(readFileSync(join(target, 'skills/example/SKILL.md'), 'utf8'), /业务一/)
  const fresh = join(root, 'fresh'); mkdirSync(fresh)
  const latest = run(['--remote', source, '--target', fresh, '--write'])
  assert.equal(latest.status, 0, latest.stderr)
  assert.match(readFileSync(join(fresh, 'skills/example/SKILL.md'), 'utf8'), /业务二/)
})
test('获取失败不写入，拒绝冲突参数与非法 ref', () => {
  const { source, target } = fixture()
  writeFileSync(join(target, 'marker'), '保持')
  for (const args of [ ['--remote', '/nonexistent'], ['--remote', source, '--ref', '--upload-pack=bad'], ['--remote', source, '--source', source] ]) {
    assert.notEqual(run([...args, '--target', target, '--write']).status, 0)
    assert.equal(readFileSync(join(target, 'marker'), 'utf8'), '保持')
  }
})
test('原本地 --source 模式仍可使用且不获取远程', () => {
  const { source, target } = fixture()
  const r = run(['--source', source, '--target', target])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(JSON.parse(r.stdout).applied, false)
})
