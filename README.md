# 轻量应用服务器专家

**简体中文** · [English](./README.en.md) ｜ [npm](https://www.npmjs.com/package/dsh-lighthouse-expert) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)

`dsh-lighthouse-expert` 是你在 [DeepSeek Harness（DSH）](https://deepseek-harness.github.io/deepseek-harness/) 中的**上云专家助手**。用自然语言告诉它你想做什么，它就能帮你在腾讯云轻量应用服务器（Lighthouse）上部署应用、执行任务和排查问题。

比如，你可以先说“帮我把这个网站部署到广州的服务器上，配好域名和 HTTPS”，上线后再接着说“运行服务器上的日志分析脚本，看看今天哪些页面访问量最高”。

插件通过腾讯云账号授权访问资源。修改资源前，DSH 会请你核对并批准操作。

## 核心特性

- **管理云资源。** 查看实例状态，创建系统盘快照，调整防火墙规则。还可以在 DNSPod 中查看和添加域名解析记录，为网站配置 HTTPS 证书并检查证书到期时间。
- **部署应用。** 按地域选择服务器，部署网站或后端服务，开放所需端口，并验证能否通过域名访问。
- **执行云上任务。** 在指定服务器上远程执行命令或运行已有脚本，批量处理文件、汇总数据或生成报表。执行结果可以直接在对话中查看。
- **排查运行问题。** 网站访问变慢时，先查看 CPU、内存和带宽的变化，再对照同一时段的服务日志排查原因。
- **接入自己的 DSH 工作流。** 你可以把部署前的检查步骤写成自定义技能（Skill），让 DSH 调用插件工具，逐项检查实例是否正常运行、443 端口是否放行、HTTPS 证书是否即将到期。

## 快速上手

示例使用 DSH `0.2.2-rc.3`，该版本的完整宿主要求 Node.js `>=24.9.0`。插件自身要求 Node.js `>=22`，声明兼容 DSH `>=0.2.2-rc.3 <0.3.0`。还没有 DSH？从[宿主快速入门](https://deepseek-harness.github.io/deepseek-harness/guide/quickstart)开始。

**1. 安装插件。** 在 DSH WebUI 插件管理器中输入 `dsh-lighthouse-expert`；或在已有 `dsh` 命令的机器上安装指定版本，并启动 WebUI：

```bash
dsh plugin --profile web add dsh-lighthouse-expert@0.6.8
dsh web
```

**2. 登录腾讯云。** 从 WebUI 侧栏或对话登录卡发起 OAuth 授权。插件使用专属 TCCLI profile，不需要填写云密钥。如果没有兼容的 TCCLI（`>=3.1.208.1`），Linux/macOS 宿主可选择“安装并授权”。在远程宿主上，请用自己的浏览器打开卡片中的官方链接，将验证码填回卡片，不要发到对话里。

**3. 发起第一次查询。** 授权后，在对话中输入：

> 列出默认地域的轻量应用服务器，按运行状态汇总。

每次查询一个地域。要查其他地域，直接在提问时指定地域名称即可。要看实例名称和 ID，再问“列出第 1 页明细”。默认配置即可查询和管理云资源，无需先编辑配置文件。

## 使用示例

在实例列表中选定目标后，可以继续问：

| 任务 | 对话示例 |
| --- | --- |
| 排查负载 | “这台实例过去 24 小时的 CPU 和内存使用率如何？哪些时段负载最高？” |
| 部署前备份 | “为这台实例的系统盘创建快照。”在审批卡中核对目标后确认，再问“这个快照现在是什么状态？” |
| 检查 HTTPS 是否可访问 | “列出这台实例的防火墙规则，看看是否已允许入站 TCP 443。” |

### 开发者接口

DSH 工具 `lighthouse_list_instances` 接收以下参数。省略 `detailPage` 返回单地域摘要；传 `1` 查看第一页，最多 10 台实例。这是工具参数，不是终端命令。

```json
{ "region": "ap-guangzhou", "detailPage": 1 }
```

插件还提供受 DSH 连接鉴权保护的同源面板接口。在已连接的 WebUI 中请求 `GET /lighthouse?action=status`，可读取腾讯云授权状态 `auth` 和只读标志 `connection.readonly`。HTTP 200 不等于云账号已授权，应判断 `auth === 'authorized'`。完整的工具定义见[固定业务工具清单](./src/cloud-core/capabilities.json)，面板请求与响应见[路由实现](./src/local-api.ts)。

### 可选配置

如需调整默认值，在目标 Web profile 的 `cordis.patch.yml` 中设置插件 ID `lighthouse-expert` 对应的 `config`。覆盖 `config` 会替换整个字段，请保留其他自定义项。

| 配置项 | 默认值 | 用途 |
| --- | --- | --- |
| `region` | `ap-guangzhou` | 请求未指定地域时使用的地域。 |
| `readonly` | `false` | 设为 `true` 可禁止云写入；只读查询仍需登录腾讯云。 |
| `timeoutMs` | `20000` | 单次云业务请求的时间预算，单位为毫秒。 |
| `backgroundUpdateCheck` | `true` | 是否在后台检查 npm 新版本；不影响手动检查。 |

## 项目结构

| 路径 | 从这里了解什么 |
| --- | --- |
| `src/index.ts`、`src/local-api.ts` | DSH 工具注册、写入审批和面板 HTTP 路由。 |
| `src/cloud-core/`、`src/adapters/dsh/` | TCCLI 授权与云调用、固定工具、动态 API 与 DSH 的对接。 |
| `client/` | WebUI 侧栏、登录流程和对话结果卡片。 |
| `skills/`、`setup/`、`generated/` | 业务技能、安装授权引导、专家提示及安装依赖锁文件。 |
| `scripts/`、`test/` | API 索引生成、发布检查与自动化测试。 |

## 参与贡献

从源码仓库根目录运行：

```bash
npm ci
npm run check
```

`check` 依次执行 TypeScript 类型检查、构建（包括生成 API 索引）和 Node.js 单元测试。要在 WebUI 中体验本地改动，构建后从同一目录加载插件：

```bash
npx @deepseek-ai/dsh@0.2.2-rc.3 plugin --profile web add "$PWD"
npx @deepseek-ai/dsh@0.2.2-rc.3 web
```

修改工具行为时，请在 `test/` 中补充对应测试；修改专家技能时，请直接编辑 `skills/` 或 `setup/` 中的源文件。在拉取请求中说明用户会看到什么变化、你如何验证。请勿提交凭据或私有资源信息。详见[贡献指南](./CONTRIBUTING.md)。

## 许可证

本项目采用 [MIT 许可证](./LICENSE)。随包分发的 `lib/api-index/` 由 `tencentcloud-sdk-nodejs@4.1.344` 的类型声明生成；SDK 仅用于构建，不随插件分发。再分发派生索引时，请保留[第三方声明](./NOTICE)及 [Apache License 2.0 全文](./LICENSES/Apache-2.0.txt)。
