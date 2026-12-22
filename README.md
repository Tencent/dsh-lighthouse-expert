# dsh-lighthouse-expert（轻量应用服务器专家）

轻量应用服务器专家是面向 [DeepSeek Harness](https://deepseek-harness.github.io/deepseek-harness/)（DSH）的腾讯云轻量应用服务器（Lighthouse）插件。在 DSH 中，可通过对话查询和管理腾讯云轻量应用服务器。例如：“列出广州地域的实例”“看看这台实例最近一天的 CPU 和内存”“给这台实例添加防火墙规则”。查询云资源需要登录；修改资源还需要宿主审批。

## 安装与登录

本文对应 **0.6.7**。[npm 包](https://www.npmjs.com/package/dsh-lighthouse-expert)分发可安装的编译产物，[GitHub](https://github.com/Tencent/dsh-lighthouse-expert) 提供完整源码。`0.6.5` 及更早版本不会从 npm 检查更新：新版本发布后，可先通过 DSH 插件管理器手动升级一次；此后插件直接以 npm 为更新源。

插件声明兼容 DSH `>=0.2.2-rc.3 <0.3.0`。以下示例使用 DSH `0.2.2-rc.3`，该版本的完整宿主要求 Node.js `>=24.9.0`。

在 DSH WebUI 的插件安装框输入 `dsh-lighthouse-expert` 可按 npm 的 `latest` 安装；要复现本文版本，可用 CLI 指定版本：

```bash
dsh plugin --profile web add dsh-lighthouse-expert@0.6.7
dsh web
```

也可以把安装参数换成 `https://registry.npmjs.org/dsh-lighthouse-expert/-/dsh-lighthouse-expert-0.6.7.tgz`。安装完成后，从 WebUI 侧栏底部或对话中的登录卡开始授权；侧栏展示的是能力介绍和示例话术，不是账号权限清单。

- **已有兼容 TCCLI**：直接登录；登录过期时重新登录。凭据由 TCCLI 在插件专属 profile 管理，侧栏可退出授权，不使用用户默认的云凭据 profile。
- **需要安装 TCCLI**：点击“安装并授权”。插件按哈希安装锁定的 TCCLI `3.1.208.1`，优先使用宿主 Python 3.10–3.12 的 `venv`，自行引导安装 pip。宿主环境不可用或依赖安装失败时，可回退至校验过的私有 Python 3.12。自动安装支持 Linux/macOS；私有 Python 支持 x64/arm64，需要可写、可执行的插件目录以及 `curl`、`tar`。Python 和软件包分别从可达的上游站点或候选镜像下载，不修改系统 PATH。
- **远程或无头宿主**：在 WebUI 提供的官方授权链接完成登录，优先将验证码输入授权卡。不要把验证码、密钥或令牌发到聊天里。插件虽支持转交已经贴入对话的验证码，但这不能将它从会话记录中移除。完成登录后重新发起原操作，写入仍需审批。

## 工具与能力

`src/cloud-core/capabilities.json` 定义 **61 个固定业务工具**，以 `lighthouse_{name}` 注册。工具在插件启动时注册，执行云调用时检查授权。固定工具覆盖实例、地域、磁盘、配额、防火墙、快照、告警、远程命令、DNSPod 域名解析和 SSL 证书等。固定清单不含下单、支付、实例销毁、重装、密码重置和快照回滚；购买引导只提供国内站链接，不需要云授权。

| 工具 | 用法与边界 |
|---|---|
| `lighthouse_list_instances` | 一次查配置地域或显式指定的一个地域；默认返回状态摘要，传 `detailPage` 可查看该地域的分页明细。单地域结果不代表整个账号。 |
| `lighthouse_list_cloud_tools` | 登录后查看本地固定能力及输入参数；不是当前账号逐项授权的 API 列表。 |
| `lighthouse_infra_search_apis`、`lighthouse_infra_describe_api` | 查询随包发布的 SDK API 索引；不联网、不需要云授权。 |
| `lighthouse_infra_read_api`、`lighthouse_infra_call_api` | 按索引中精确的服务、版本、动作和请求 schema 调用云 API。执行受 OAuth 权限、只读配置及宿主策略限制。 |

### 审批、结果与监控

- 固定工具按清单标识读写；动态工具先匹配固定映射，其余按动作名规则分类。判为只读的操作可直接执行；写入、敏感或未分类操作向宿主请求审批。已有的拒绝不会变成允许。`readonly: true` 拒绝云写入并禁用通用 `lighthouse_infra_call_api`；动态只读查询请用 `lighthouse_infra_read_api`。
- 动态请求的服务、版本、动作与业务参数分开传递；不要在 `params` 中传入凭据。审批摘要及动态结果按敏感字段名脱敏。云传输失败包装为 `CLOUD_API_<错误码>` 或 `CLOUD_API_FAILED`；本地校验、未授权及只读拒绝有各自的返回。成功结果可含业务数据和远程命令输出，不要把它们当作可公开的日志。
- 插件不会因结果不确定而重复提交云写入。已取得 `InvocationId` 或 `PolicyId` 时应按 ID 复查；首次提交即超时可能没有 ID，不要假定操作未发生。
- 云监控命名空间为 `QCE/LIGHTHOUSE`。CPU、内存、入/出带宽、磁盘利用率、出带宽使用率共六项；请求窗口上限为 30 天，其中 CPU 和出带宽使用率单次最多 5 天。超限按指标返回失败，其余指标仍可能成功。缺失点不补零，也不据此推断宕机或 OOM。流量包另用 `lighthouse_describe_instances_traffic_packages` 查询；实例内自检经 TAT 执行，需要审批。

### 专家技能

随包提供 8 个业务技能：实例、防火墙、快照、监控、应用部署、远程命令、DNSPod 域名解析、HTTPS 证书。另有安装授权和更新检查两个辅助技能。内容随插件发行，不在使用时另行下载。对高风险操作，专家规则要求先核实目标、再次确认、执行后复查。证书续期取决于方案：Let’s Encrypt 支持自动续期；已有证书和腾讯云免费 DV 证书不由插件自动续期。

## 更新检查与升级

`lighthouse_check_update` 只读取[官方 npm 的 latest 元数据](https://registry.npmjs.org/dsh-lighthouse-expert/latest)，核对包名、版本、tarball 地址和 SHA-512，再与本地版本比较。检查不下载安装包、不执行 shell、不发送用户提问；网络或元数据异常返回 `unavailable`，不会误报“已是最新版”。

- **后台提醒**：默认开启，尝试间隔至少 24 小时；新缓存位于 `${DSH_HOME:-~/.dsh}/lighthouse-expert/npm-update-check.json`，不复用旧 GitHub 缓存。只有可见主会话正常结束、48 小时内的缓存匹配当前版本且有更新时才提示；历史回放、报错或取消不触发。
- **手动升级**：手动检查可绕过后台间隔。“让 Agent 升级”只提交会话请求。Agent 重新检查并确认目标后，`lighthouse_prepare_update` 申请宿主审批，复核 `latest` 与精确版本的元数据，从官方 npm 下载，并对实际包字节校验 `dist.integrity`。版本或摘要变化时停止，重新确认；不会切换到新的 `latest` 继续安装。
- **安装与重启**：校验成功的 `.tgz` 暂存于插件数据目录的 `npm-updates/`。暂存不等于安装；核对兼容性和恢复条件后，由宿主审批安装同一份本地包，不能按包名重新下载。宿主不支持时停止并说明原因。重启另行确认，以实际加载版本判断升级是否成功。

## 配置

| 配置 | 默认值 | 作用 |
|---|---|---|
| `readonly` | `false` | 在插件本地拒绝云写入；动态查询使用只读工具。 |
| `timeoutMs` | `20000` | 云业务请求预算（毫秒），不是安装、登录等所有流程的总时限。 |
| `region` | `ap-guangzhou` | 未指定地域时使用的默认值。 |
| `backgroundUpdateCheck` | `true` | 开关后台版本检查；不禁用手动检查。 |

在目标 DSH profile 的 `cordis.patch.yml` 中按 `id: lighthouse-expert` 覆盖条目。只覆盖提供的顶层字段；提供 `config` 时替换整个 `config` 值，不递归合并。请在同一处保留其他需要的自定义配置。

## 面板 HTTP 接口

路径是 `/lighthouse`，用查询参数 `action` 分派。接口受宿主连接鉴权保护；下列四个 POST **均须**携带 `X-Lighthouse-Action: 1`，否则返回 403。除 `intro` 外均返回 JSON。

| 方法 | `action` | 请求与响应 |
|---|---|---|
| GET | `status`（默认） | 当前宿主返回 `auth`、`connection`、`telemetry`。`auth` 为状态字符串，不是布尔值。 |
| GET | `list` | 成功返回 `auth`、`instances`、`markdown`、`note`、`failedRegions`；部分地域失败不等于没有实例。未授权时可返回 HTTP 200 和登录引导，没有 `instances`。 |
| GET | `tools` | 返回 `{auth, tools}`。未授权时列表为空；授权后是带 `interactionType`、`inputSchema` 的固定清单。 |
| GET / HEAD | `intro` | 需 `lang=zh` 或 `lang=en`；返回 `image/webp`，HEAD 仅返回响应头。 |
| GET | `update-status` | `{update}`：只读缓存，无可用更新记录时为 `null`。 |
| GET | `telemetry-status` | 返回 `enabled`、`configured`、`revision`，分别表示使用偏好、配置是否就绪及偏好修订号。 |
| POST | `auth-start` | 可传 `remote=1`；可选 JSON `{telemetryEnabled, telemetryRevision}`。返回 `{flowId, authorizeUrl}`，URL 初始可为 `null`。偏好冲突返回 409。 |
| POST | `auth-code` | JSON `{flowId, code}`；返回授权轮询状态，不回显验证码。 |
| GET | `auth-status` | 查询参数 `flowId`；返回 `status`，可同时返回 `phase`、`progress`、`awaitingCode`、`authorizeUrl`、`message`。 |
| POST | `auth-cancel` | 查询参数 `flowId`；返回 `{status: "cancelled"}`，只有匹配且待处理的任务才会被中止。 |
| POST | `revoke` | 登出插件专属 profile；成功返回 `{auth: "unauthorized"}`。 |

## 本地开发

在仓库根目录，使用 Node.js 24.9+ 和 npm 安装锁定的开发依赖。使用 DSH 的 Web profile 调试；如需和日常环境隔离，可在单独的终端设置独立的 `DSH_HOME` 后再运行下面的宿主命令。

```bash
npm ci --legacy-peer-deps=false
npm run check
npx @deepseek-ai/dsh@0.2.2-rc.3 plugin --profile web add "$PWD"
npx @deepseek-ai/dsh@0.2.2-rc.3 web
```

首次完整构建使用 `npm run build`，它会编译 TypeScript 并生成 API 索引。开发时可再运行 `npx tsc -p tsconfig.json --watch` 监听 TypeScript；改动索引输入后要重新完整构建，改完重启开发宿主。`dev-cordis.yml` 仅用于 host 侧快速验证，使用时把其中的 `name` 改为本地 `lib/index.js` 的绝对路径。

| 目录 | 用途 |
|---|---|
| `src/` | 宿主入口、HTTP 路由、DSH 适配、云操作与遥测 |
| `client/` | WebUI 的侧栏、对话卡片和介绍图资源 |
| `skills/`、`setup/`、`generated/` | 业务技能、授权引导、专家提示及 Python 安装锁文件 |
| `scripts/`、`test/` | 构建与发布检查、自动化测试 |
| `lib/` | 构建生成的 JavaScript、类型声明和 API 索引，不是原始 TypeScript 源码 |

贡献说明见 [CONTRIBUTING.md](https://github.com/Tencent/dsh-lighthouse-expert/blob/main/CONTRIBUTING.md)。

## 发布到 npm

先确认版本号未占用、源码已定稿并通过 `npm run check`，再执行 `npm pack`。检查包内的 `package.json`、`LICENSE`、`NOTICE` 和 README 后，将这份 `.tgz` 发布到官方 npm registry 的 `latest`，复核线上版本及 `dist.integrity` 与本地包一致。仅发布到 `next` 等其他标签不会触发插件更新提醒。

GitHub Release 和附件不是 0.6.6 及以后版本发现或安装更新的前提。若要让 **0.6.5 的旧对话卡**也能发现和安装 0.6.6，可为 `v0.6.6` 建立一次过渡 Release，附上同一份 npm 安装包；否则请引导旧用户从 DSH 插件管理器升级。

## License

本项目由 Tencent 以 [MIT 许可证](https://github.com/Tencent/dsh-lighthouse-expert/blob/main/LICENSE) 开源。GitHub 提供[完整源码](https://github.com/Tencent/dsh-lighthouse-expert)，npm 提供编译后的 JavaScript、类型声明、浏览器端代码及运行资源。

`lib/api-index/` 中的动作、接口描述和 JSON Schema 由 `scripts/build-api-index.mjs` 从 `tencentcloud-sdk-nodejs@4.1.344` 的 TypeScript 声明生成。SDK 本体是构建期依赖，不随包捆绑；派生索引随包分发。其 Apache License 2.0 来源及转换说明见包内 `NOTICE` 或[仓库中的 NOTICE](https://github.com/Tencent/dsh-lighthouse-expert/blob/main/NOTICE)。
