# dsh-lighthouse-expert（🚀体验轻量云插件）

腾讯云轻量应用服务器（Lighthouse）运维专家（连接器 + 运维 skill）—— [DeepSeek Harness](https://deepseek-harness.github.io/deepseek-harness/)（DSH）插件。

安装后，可在 DSH WebUI 中直接管理你的腾讯云轻量应用服务器：

- **左侧导航入口**：授权引导（含能力介绍）→ 授权成功后展示可用操作与示例话术
- **对话式操作**：授权后约 60 项轻量云运维工具（实例/防火墙/快照/云硬盘/域名解析/监控自检/远程命令等）注册给 Agent，直接对话即可调用
- **专家能力（0.3.0 起）**：随插件内置 8 个运维 skill（实例 / 防火墙 / 快照 / 监控 / 应用部署 / 远程命令 / 域名解析 / HTTPS 证书）和专家系统提示，Agent 按场景加载对应 skill，遵循「先查后改、二次确认、操作后复查」的运维规范；购买新实例时直接返回导购入口，无需授权
- **安全设计**：OAuth 扫码授权（用户级权限，只访问你自己的资源）；云端标记为需确认的操作（重启/修改/删除类）自动映射为 DSH 审批，用户点确认才执行；插件在本地保存授权令牌，云端会接收授权信息及 API 请求，服务端数据留存策略需以正式隐私披露为准

## 连接与执行方式（0.4.0 起默认 `backend: sdk`）

面板 OAuth → 云端 `POST /cloud/credentials/exchange` 换取临时凭据 → 本地腾讯云 SDK 调用云 API。插件内只有 OAuth 这一条凭据来源，所有云访问权限就是本次授权拿到的权限；权限不足时直接报告，不会切换其他凭据。

```yaml
- id: lighthouse-expert
  name: dsh-lighthouse-expert
  config:
    backend: sdk
    readonly: false
    region: ap-guangzhou
    apiBase: https://lightai.cloud.tencent.com
```

| 后端 | 说明 |
|---|---|
| `sdk`（默认） | OAuth + 本地 SDK 执行，工具结果为结构化 JSON |
| `bridge` | 显式走云端 MCP 回退，仍只用 OAuth；不会从 sdk 自动回退 |
| `mock` | 内置演示数据，无需授权，便于体验交互 |

### 能力范围

`src/cloud-core/capabilities.json` 提供约 60 项固定业务工具：实例/地域/磁盘/配额查询、启动/改名/登录链接、防火墙与模板、快照/备份、域名解析、安全组与 CCM、密钥对、镜像与应用场景、自检、告警策略、远程命令、监控、DNS 记录、部署状态；另有动态 API 搜索/描述/调用工具覆盖全部已发布云 API。固定工具不包含订单、购买、支付、销毁、重装、密码重置、快照删除/回滚；动态工具不受此逐接口限制，但同样受 OAuth 权限和审批约束。

### 审批与安全

- 已核实只读的接口直接执行；写入与未分类接口都会弹宿主审批卡，卡上列出真实地域、实例和参数（凭据类字段已脱敏），确认后才执行。
- `readonly: true` 在本地拒绝一切写入（`bridge` 后端在工具分类加载完成前同样全部拒绝）。
- 云写入不自动重试；超时或结果不确定时返回调用/报告/策略 ID 让 Agent 继续查询，而不是重复提交。
- 动态工具不能携带鉴权字段（`SecretId`/`SecretKey`/`Token`/`SessionToken`/`Authorization`），路径、服务、版本、动作不能越权覆盖。
- 响应与错误只返回 `CLOUD_API_<错误码>` 或通用失败，不含密钥、令牌。

### 监控与诊断

监控支持最长 30 天窗口，按查询跨度使用 60/300/3600/86400 秒采样，返回单位、缺失段与观测量统计；缺失点不补零、不推断宕机或 OOM，预期网格按已观测数据点的相位对齐（兼容 UTC+8 日粒度）。自检创建诊断报告属于写操作，需审批；报告未完成时返回报告 ID 供继续查询，不重复创建。域名相关操作需要已有服务关联角色（`Lighthouse_QCSLinkedRoleInDnsAndSsl`），缺失时提示而不自动创建。

### 更新检测

用户询问版本时，`lighthouse-plugin-update` Skill 调用 `lighthouse_check_update`。只查询版本与更新来源状态，不安装、不执行 shell、不上报任何 query。更新源不可用时返回 `unavailable`，不会把公共同名包当成可信新版。

### 环境要求

完整宿主需 DSH `0.2.2-rc.3`、Node >=24.9.0（插件组件测试可在 Node 22 运行，不代表完整宿主支持）。

## 安装

```bash
# 在 DeepSeek Harness 0.2.2-rc.3 环境中（Node >=24.9.0）：
# 当前候选版先从本地构建；公开仓库及发布版本确定后提供固定版本安装命令
npm install --ignore-scripts
npm run build
dsh plugin --profile web add "$PWD"
dsh web   # 启动 WebUI，侧栏底部操作区出现「🚀体验轻量云插件」入口
```

**首次使用**：点击左侧「🚀体验轻量云插件」→「授权连接」→ 腾讯云扫码授权 → 即可查看/操作你的实例。

> - 授权与云 API 调用依赖 Lighthouse Agent 云端服务（lightai.cloud.tencent.com），该服务分阶段开放中。若「授权连接」报错，说明服务尚未对你的环境开放，可在插件配置中把 `backend` 设为 `mock` 先体验完整交互流程
> - 入口位置在侧栏底部操作区，具体排布随所在 DSH 环境自适应（可通过插件配置调整 order）

## 工具

**精修工具（插件内置注册）**：

| 工具 | 说明 |
|---|---|
| `lighthouse_list_instances` | 查询实例列表（名称/IP/状态/规格/可用区） |
| `lighthouse_list_cloud_tools` | 能力清单（用户问“能做什么”时调用） |

**固定工具（`sdk` 后端）**：内置约 60 项能力按 schema 注册为 `lighthouse_{name}`，只读接口直调，写入走审批。**`bridge` 后端**则在授权成功后调用云端 `tools/list` 拉取工具清单，按云端标记 `accept`（修改/删除类）走审批、`auto`（查询类）直调。具体可用工具以当前注册的工具清单为准。

## 专家 skill

插件自带完整的运维 skill、参考资料及专家规则，无需安装其他专家包或访问其他代码仓库。内容版本记录在 `content-manifest.json`；升级插件才会更新内容，不在运行时下载。通过 `ctx.skills.register()` 注册 skill，宿主没有 skills 服务时不影响连接器功能，但无法提供按需技能加载。

| Skill | 说明 |
|---|---|
| `lighthouse-instance-management` | 实例查询/启动/改名；国内站购买引导 |
| `lighthouse-firewall-management` | 防火墙规则查询/添加/删除 |
| `lighthouse-snapshot-management` | 快照查询/创建/重命名 |
| `lighthouse-monitoring` | CPU/内存/带宽指标、流量包 |
| `lighthouse-application-deployment` | Web 应用 / 运行环境 / Docker / Nginx 部署 |
| `lighthouse-remote-command` | 通过 TAT 在实例上执行命令 |
| `lighthouse-domain-management` | 域名与解析 |
| `lighthouse-ssl-certificate` | HTTPS 证书与续期 |

`skills/` 与 `generated/` 是版本固定的生成内容，不直接手工维护。业务改进通过维护者审核后重新生成；DSH 专属适配维护在 `adapters/dsh/`。贡献方式见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 目录结构

```
├── package.json            # dsh.bundle + dsh.client 声明
├── skills/                 # 8 个运维 skill（专家包业务内容，DSH 适配版）
├── cordis.patch.yml        # 发布用 patch 行（id: lighthouse-expert）
├── dev-cordis.yml          # 本地 --patch 快速验证模板
├── src/
│   ├── index.ts            # host：精修工具注册 + 动态注册（60 云端工具 + 审批映射）+ /lighthouse 路由
│   ├── expert.ts           # 专家内容层：skill 加载/注册 + 专家系统提示
│   ├── api/
│   │   ├── types.ts        # LighthouseApi 接口 + 云端工具/实例类型定义
│   │   ├── mock.ts         # 内置演示数据（backend 配置为 mock 时生效，无需联网）
│   │   └── bridge.ts       # 真实云端实现（OAuth 授权 + MCP 调用 + 令牌管理 + Markdown 解析）
│   └── local-api.ts        # 面板数据源 HTTP 路由（含 authorized → 动态注册钩子）
└── client/
    └── client.js           # 左侧导航入口 + 授权引导/能力介绍面板 + 对话卡片
```

## 配置

| 项 | 默认值 | 说明 |
|---|---|---|
| `backend` | `sdk` | `sdk` OAuth+本地 SDK（默认）；`bridge` 显式 OAuth+MCP 回退；`mock` 内置演示数据（开发调试用） |
| `apiBase` | `https://lightai.cloud.tencent.com` | 云端服务地址 |
| `timeoutMs` | `20000` | 请求超时（毫秒） |
| `region` | `ap-guangzhou` | 首选地域（云端 MCP 工具必填参数；实例不在该地域时对话中可让 Agent 指定其他地域） |

可在 profile 的 `cordis.patch.yml` 中覆盖（按 `id: lighthouse-expert` 匹配整行替换）。

## 本地开发

```bash
pnpm install && pnpm build
npx @deepseek-ai/dsh plugin --profile dev add <本仓库绝对路径>
npx @deepseek-ai/dsh --profile dev web
```

- 开发循环：`pnpm build --watch` 挂后台，改完重启 dsh web 即可
- `dev-cordis.yml` 的 `name` 必须指向编译产物 `lib/index.js`（NodeNext 风格 import 在 Node 原生加载 `.ts` 时不会映射回 `.ts`，直接指 src 会 `ERR_MODULE_NOT_FOUND`）
- 令牌存放位置：`$DSH_HOME/lighthouse-expert/tokens.json`（0600）；删除该文件即"取消授权"

## host ↔ client 路由契约

```
GET  /lighthouse?action=status                → { auth }
GET  /lighthouse?action=list                  → { auth, instances[], markdown? }
GET  /lighthouse?action=tools                 → { auth, tools[] }     ← 云端能力清单（含 interactionType/inputSchema）
POST /lighthouse?action=auth-start            → { flowId, authorizeUrl }
GET  /lighthouse?action=auth-status&flowId=   → { status, message? }  ← authorized 时 host 触发动态注册
```

## Roadmap

- [ ] i18n 多语言（接入 locale 服务）
- [ ] 实例列表多地域聚合（空结果时并发扫描全部地域，用户零配置）
- [ ] 实例启停之外的重启等更多实例操作

## License

[MIT](./LICENSE)
