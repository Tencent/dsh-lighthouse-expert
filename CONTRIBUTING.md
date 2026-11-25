# 贡献说明

## 开发

Node.js >= 22。执行 `npm install --ignore-scripts`、`npm run check`。pnpm 用户可以使用现有 lockfile 安装。插件在安装和构建时只读取随仓库提供的业务内容，不需要其他仓库权限。

## 内容与平台适配

- `skills/`、`generated/expert-prompt.txt`、`content-manifest.json` 是自动生成内容，不直接手工维护。
- 业务流程改进请提交问题说明或建议 diff。维护者审核并纳入统一业务内容后重新生成，不启用反向自动同步。
- DSH 授权入口、工具映射及平台说明修改 `adapters/dsh/profile.json`。
- `scripts/generate-content.mjs` 接收维护者提供的内容目录，纯本地生成，不访问网络。输出必须是新的暂存目录。
- `scripts/sync-content.mjs` 默认从配置的远程仓库拉取 `master`，锁定本次 SHA 后只读取该快照，默认只展示差异。`--source <目录>` 保留纯本地模式。
- 远程地址通过本地 `git config lighthouse.contentRemote <内容仓库地址>` 或 CI 环境变量 `LIGHTHOUSE_CONTENT_REMOTE` 配置，不在公开源码或 npm 包中硬编码内部地址；维护者需具备来源仓库读取权限。
- `--write` 写入受管理内容；删除旧内容必须审阅并显式 `--allow-remove`。已有 manifest 摘要不一致时拒绝覆盖，避免静默覆盖人工修改。
- 输出 JSON 的 `sourceCommit` 是本次锁定的来源 SHA，保存在内部 CI 日志或同步 MR 描述中，不加入公开 content manifest。获取失败停止、不用旧缓存、不写目标文件。

```bash
# 配置一次远程地址（仅写入本地 Git 配置，不提交）
git config lighthouse.contentRemote <内容仓库地址>

# 获取远程 master 并查看差异
npm run content:sync

# 使用预览输出的完整 SHA写入同一版本，避免再次取 master 时版本变化
npm run content:sync -- --ref <sourceCommit> --write
npm run check
npm run content:sync -- --ref <sourceCommit> --check

# 研发时也可以读取本地尚未合入的内容
npm run content:sync -- --source <本地内容目录>
```

`content:sync:remote` 是相同入口的别名。`--target` 默认本 DSH 仓库，也可显式指定。`--ref` 支持远程分支名或完整 40 位 commit SHA；服务器若不允许获取指定 SHA，会明确失败，不退回 master。临时来源快照在成功或失败后清理；不执行来源仓库的脚本。安装、构建、运行插件不会调用远程同步入口。
- 不提交账号令牌、云密钥、私有链接或未获准公开的内容。

## 发布

固定内容版本随插件发行，运行时不拉取新内容。发布前必须验证类型检查、构建、单测、引用完整性、发行包和目标 DSH 宿主兼容性。来源版权与许可证必须审查并保留；仓库地址和发布主体未确定前不得将本地候选版宣称为正式公开发行。

原连接器基于 lanluohaisi/dsh-lighthouse-expert，保留原 MIT LICENSE。新增业务内容的公开授权另行核对，不因沿用插件许可证自动推定获得授权。
