import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const ok = []

function check(name, fn) {
  try {
    const result = fn()
    if (result === false) failures.push(name)
    else ok.push(name)
  } catch (error) {
    failures.push(`${name}（${error.message}）`)
  }
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

check('package.json license 为 MIT', () => pkg.license === 'MIT')

check('package.json files 包含 LICENSE / NOTICE / README.md', () => {
  const { files = [] } = pkg
  return ['LICENSE', 'NOTICE', 'README.md'].every(f => files.includes(f))
})

check('LICENSE 为 Tencent 版权头版本', () => {
  const text = readFileSync(join(root, 'LICENSE'), 'utf8')
  return text.includes('Copyright (C) 2026 Tencent') && !text.includes('yfangzhang')
})

check('NOTICE 存在且声明 tencentcloud-sdk-nodejs', () => {
  const text = readFileSync(join(root, 'NOTICE'), 'utf8')
  return text.includes('tencentcloud-sdk-nodejs') && text.includes('Apache')
})

check('未使用 bundledDependencies 内嵌第三方代码', () => {
  return !pkg.bundledDependencies && !pkg.bundleDependencies
})

check('lib/api-index 已生成', () => existsSync(join(root, 'lib/api-index/catalog.json')))

if (failures.length) {
  console.error('发布前检查未通过：')
  for (const item of failures) console.error(`  - ${item}`)
  process.exit(1)
}

console.log(`发布前检查通过（${ok.length} 项）：${ok.join('、')}`)
