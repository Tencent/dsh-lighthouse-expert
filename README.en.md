# Tencent Cloud Lighthouse Expert

[简体中文](./README.md) · **English** ｜ [npm](https://www.npmjs.com/package/dsh-lighthouse-expert) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)

`dsh-lighthouse-expert` is your **cloud expert** in [DeepSeek Harness (DSH)](https://deepseek-harness.github.io/deepseek-harness/). Describe what you want to do in plain language, and the assistant can help you deploy applications, run tasks, and troubleshoot issues on Tencent Cloud Lighthouse.

For example, ask “Deploy this website to my server in Guangzhou and set up my domain and HTTPS.” Once the site is live, follow up with “Run the log analysis script on the server and show me which pages got the most views today.”

You authorize the plugin to access resources through your Tencent Cloud account. Before making any changes to your resources, DSH asks you to review and approve the operation.

## Key features

- **Manage cloud resources.** Check instance status, take system disk snapshots, and adjust firewall rules. You can also view and add DNS records in DNSPod, configure HTTPS certificates for your websites, and check when they expire.
- **Deploy applications.** Choose a server by region, deploy a website or backend service, open the required ports, and verify that you can reach the application through its domain name.
- **Run tasks in the cloud.** Run commands or existing scripts on a server of your choice to process files in batches, aggregate data, or generate reports. View the results directly in the conversation.
- **Troubleshoot issues.** If your site slows down, compare CPU, memory, and bandwidth usage with service logs from the same period to narrow down the cause.
- **Use the plugin in your DSH workflows.** Turn your pre-deployment checklist into a custom skill. When you invoke it, DSH can use the plugin’s tools to check the instance status, confirm that the firewall allows traffic on port 443, and flag HTTPS certificates that are about to expire.

## Quick start

These examples use DSH `0.2.2-rc.3`. The full DSH host for this release requires Node.js `>=24.9.0`. The plugin itself requires Node.js `>=22` and declares compatibility with DSH `>=0.2.2-rc.3 <0.3.0`. New to DSH? Start with the [DSH quick start guide](https://deepseek-harness.github.io/deepseek-harness/guide/quickstart).

**1. Install the plugin.** Enter `dsh-lighthouse-expert` in the plugin manager in the DSH WebUI. If the `dsh` command is already available on your machine, you can also install the pinned version and start the WebUI from the terminal.

```bash
dsh plugin --profile web add dsh-lighthouse-expert@0.6.8
dsh web
```

**2. Sign in to Tencent Cloud.** Start OAuth authorization from the WebUI sidebar or the sign-in card in the conversation. The plugin uses a dedicated TCCLI profile, so you don’t need to enter cloud API keys. On Linux or macOS, you can choose “Install and authorize” if a compatible version of TCCLI (`>=3.1.208.1`) is missing. If DSH runs on a remote host, open the official link from the card in your own browser. Enter the verification code directly in the card. Never paste it into the chat.

**3. Run your first query.** Once you’ve authorized the plugin, try this prompt in the conversation.

> List my Lighthouse instances in the default region and group them by status.

Each query covers one region. To query another region, include its name in your request. To see instance names and IDs, follow up with “Show me the details for page 1.” The default configuration lets you query and manage cloud resources without editing a configuration file.

## Examples

Select an instance from the list, then try one of these prompts.

| Task | Example conversation |
| --- | --- |
| Investigate high load | “What were CPU and memory usage like on this instance over the past 24 hours? When was the load highest?” |
| Back up before deployment | “Take a snapshot of this instance’s system disk.” Verify the target in the approval card and approve the operation. Then ask “What’s the status of that snapshot?” |
| Check whether the firewall allows HTTPS | “List the firewall rules for this instance and check whether they allow inbound TCP traffic on port 443.” |

### Developer interfaces

Pass the following JSON directly to the DSH tool `lighthouse_list_instances`. Omit `detailPage` for a summary of one region, or set it to `1` to see the first page of up to 10 instances. The JSON is for the tool only and cannot be run in a terminal.

```json
{ "region": "ap-guangzhou", "detailPage": 1 }
```

The plugin also exposes a same-origin endpoint for the WebUI panel. DSH connection authentication protects this endpoint. From a connected WebUI, send `GET /lighthouse?action=status` to read the Tencent Cloud authorization status (`auth`) and the read-only flag (`connection.readonly`). An HTTP 200 response alone does not confirm cloud authorization. Check that `auth === 'authorized'`. See the [built-in tool definitions](./src/cloud-core/capabilities.json) for the full list of tools and the [route implementation](./src/local-api.ts) for panel requests and responses.

### Optional configuration

To change the defaults, edit `config` for the plugin ID `lighthouse-expert` in the target web profile’s `cordis.patch.yml`. An override replaces the entire `config` field, so include any other custom settings you want to keep.

| Setting | Default | Purpose |
| --- | --- | --- |
| `region` | `ap-guangzhou` | Region to use when the request omits one. |
| `readonly` | `false` | Set to `true` to block writes to cloud resources. Read-only queries still require you to sign in to Tencent Cloud. |
| `timeoutMs` | `20000` | Time limit in milliseconds for each cloud API request. |
| `backgroundUpdateCheck` | `true` | Check npm for new versions in the background. This setting does not affect manual checks. |

## Project structure

| Path | What you’ll find |
| --- | --- |
| `src/index.ts`, `src/local-api.ts` | DSH tool registration, approvals for write operations, and HTTP routes for the WebUI panel. |
| `src/cloud-core/`, `src/adapters/dsh/` | TCCLI authorization and cloud requests, built-in tools, and integration with DSH for dynamic API calls. |
| `client/` | The WebUI sidebar, sign-in flow, and result cards in the conversation. |
| `skills/`, `setup/`, `generated/` | Cloud management skills, setup and authorization guides, expert prompts, and dependency lockfiles for installation. |
| `scripts/`, `test/` | API index generation, release checks, and automated tests. |

## Contributing

Run these commands from the root of the source repository.

```bash
npm ci
npm run check
```

`check` runs TypeScript type checks, builds the plugin and its API index, then runs the Node.js unit tests. To try your changes in the WebUI after the build, load the plugin from the same directory.

```bash
npx @deepseek-ai/dsh@0.2.2-rc.3 plugin --profile web add "$PWD"
npx @deepseek-ai/dsh@0.2.2-rc.3 web
```

If you change how a tool behaves, add corresponding tests in `test/`. To update the expert skills, edit the source files in `skills/` or `setup/` directly. In your pull request, describe what users will see and how you verified the change. Keep credentials and private resource details out of commits. See the [contributing guide](./CONTRIBUTING.md) for details.

## License

This project uses the [MIT License](./LICENSE). The build generates the bundled `lib/api-index/` from the type declarations in `tencentcloud-sdk-nodejs@4.1.344`. The SDK is a build-time dependency and is excluded from the plugin package. If you redistribute the derived index, retain the [third-party notices](./NOTICE) and the [full text of the Apache License 2.0](./LICENSES/Apache-2.0.txt).
