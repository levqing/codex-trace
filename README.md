# Codex Trace 对话侧栏插件

在 Windows 上按每一次模型调用检查输入、输出、工具参数、返回值和 Token。只使用 Node.js 内置模块，不需要 npm install。推荐 Node.js 24。系统 Node 缺少 Zstandard 时，启动器会尝试使用 Codex 随附的 Node。

## 在 Codex 内使用

打开本机对话，在右侧面板的新增标签菜单中选择 **消息监测**。每个对话独立打开一次。入口按 Codex 传入的会话 ID 读取对应的日志或实录。若宿主没有提供 ID，顶部会提示选择会话，此时不会自动展示其他任务的正文。切换到其他会话不会把当前面板切走。

也可以在对话里输入 `$codex-trace` 或说“打开当前对话的消息监测面板”。技能会在 Codex 内置浏览器里打开限定当前会话的只读页面，15 分钟没有读取时自动停止本地服务。两种方式都无需另开浏览器。已打开的旧对话若没有刷新插件列表，可以新开一个本地对话，必要时退出并重新打开桌面端。

侧栏默认进入「轨迹」。切到「请求」可恢复以单次模型请求为主的列表。点击「查看后续输入」核对工具结果。向上滚动或查看旧记录会暂停跟随，列表仍会更新，点「回到最新」恢复。

### 旧对话提示「未能显示 消息监测」

如果新建的本地对话能从右侧「+」打开插件，只有安装前已打开的对话报错，请先等正在进行的任务结束，**从系统托盘完全退出 Codex / ChatGPT 桌面应用**。重新启动后回到原对话，关闭报错标签，再从「+」选择「消息监测」。不需要删除会话、清空缓存或重新录制。

本机曾在安装前已加载的对话中出现 `-32603 unknown MCP server 'codex-trace'`。对话的插件菜单能看到服务，但调用工具和读取界面资源在加载网页前就失败了。刷新页面和重载 MCP 配置未解决该问题。仅凭「未能显示」字样不能断定原因，如果新对话也失败，需要检查服务启动日志。

## 读懂轨迹

1. **定位时间段。** 顶部按输入、模型、工具分三行。点击时间点或色块可以定位，悬停查看时间，拖动框选相交的记录。滚轮缩放，按住右键拖动平移，点「重置」还原。总跨度包含等待和空闲时间，不能当作模型运行时长。
2. **逐层排查。** 同一轮内每个模型请求对应一个步骤。点步骤编号查看消息流和 Token，点用户或助手查看正文。工具行在一处预览参数与结果，子调用缩进显示。轮次、步骤、子调用都能折叠。搜索会临时展开匹配项及其父级，覆盖日志与实录摘要中的消息、参数、结果和 ID，未加载的原始载荷不参与搜索。
3. **查看工具详情。** 点工具行查看「概述」「参数」「结果」「Schema」「计时」。Schema 来自当前实发请求的工具定义，缺失或同名歧义时不推测。JSON 支持树形展开、原文和折行。复制保留已过滤后的原始字符串格式。真实执行结果、传给父工具的结果和最终发给模型的内容可能不同。
4. **区分计时来源。** 有完整起止记录时显示区间，只有一个时间戳时显示点。日志间隔包括执行、等待和写入延迟。普通日志没有精确的模型起止时间时不估算耗时。只在有明确关联的执行记录时提供额外的工具耗时和退出码。
5. **浏览长对话。** 默认加载末尾 60 步，上方可继续加载。总数和累计 Token 针对整个已读会话，筛选和折叠不改变统计。

交互参考 [DeepSeek Harness 官方轨迹视图](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-trajectory/README.zh.md)。查看器使用本机 Codex 的数据，不需要安装 DeepSeek Harness。

![侧栏中的轨迹与嵌套工具，来自本地模拟接口](panel-preview.png)

![单个工具的概述与参数，来自合成测试会话](tool-preview.png)

## 启动

| 入口 | 用途 |
| --- | --- |
| `start.cmd` | 打开查看器，查看当前和已有会话。不会启用录制。 |
| `record-app.cmd` | 从托盘完全退出 Codex / ChatGPT 后使用。只启动带录制设置的桌面应用，随后在对话中打开消息监测。 |
| `record-cli.cmd` | 在需要工作的项目目录运行这个脚本的绝对路径。使用桌面版随附的 codex.exe 启动交互式 CLI 并录制。 |

侧栏默认优先显示本会话的实录，也能从顶部切换数据源。CLI 入口会同时打开独立查看器。桌面端若复用了已有进程、没有传递环境变量或版本不兼容，可能只有普通日志。此时可用 CLI 入口。录制需要显式启动，不会修改全局环境变量、登录信息、代理或 Codex 配置。

默认目录为 `%LOCALAPPDATA%\CodexTrace\records`。关闭查看器不会停止 Codex 的录制，需退出相应的 Codex 进程。下次正常启动即可恢复原有行为。查看器的启动窗口按 Ctrl+C 可停止服务。若浏览器没有自动打开，请使用窗口中带有随机访问码的完整本机地址。

## 核对一次工具往返

1. 在「请求时间线」选择含工具调用的请求。查看模型输出、参数和工具结果。
2. 点击对应 `call_id` 旁的「查看后续输入」。打开「实发输入」，查看同一 ID 的 `function_call_output` 或 `custom_tool_call_output`。这能区分运行时的工具结果与实际送入后续请求的内容。
3. 「请求 JSON」展示客户端录制的 HTTP 请求体或 WebSocket 消息。若包含 `previous_response_id`，本次可能只发送新增的输入。「响应 JSON」展示 Codex 汇总的响应 ID、输出项和用量，不含逐帧网络数据。工具详情中的运行时返回和模型可见内容可能不同。
4. 输入已包含缓存，输出已包含推理 Token。累计值按逐次请求用量求和，重复发送的上下文会重复计入。缺失用量显示为横线。上下方向键切换请求，按 `/` 搜索轨迹。点击某条请求会暂停跟随，可用时间线右上角向下按钮恢复。

「会话日志」来自 `%USERPROFILE%\.codex\sessions` 下的 JSONL。普通日志按 `token_usage_record` 和 `call_id` 还原已保存的公开增量消息，缺少精确边界时标为「日志推断」。不扫描归档目录。未开启录制时不能还原当时的完整请求体。普通会话与同一线程的实录可能同时出现在列表里。

## 兼容性和隐私

- 插件采用 [OpenAI MCP 对话侧栏入口](https://developers.openai.com/plugins/build/extensions)，通过本地标准输入输出与 Codex 通信。读取工具仅供面板使用，结果经 `_meta` 交给界面。插件自身不把日志传给模型。安装插件会在当前用户的 Codex 配置中登记本地插件目录并启用插件。

- 本地 API 仅监听 `127.0.0.1`，使用随机访问码。页面不加载远程资源。不要分享启动链接。查看器会过滤部分凭据字段、图片数据和推理内容，不能保证清除自由文本中的全部敏感信息。原始录制可能含源码、提示词、命令输出和密钥，请妥善保管并按需手动清理。
- 支持本机实测的清单 3 / 状态 4（桌面版内置 CLI 0.180.0-alpha.5）与清单 1 / 状态 1（独立 CLI 0.130.0）。其他版本可能改变格式。读取时优先采用足够新的 state.json，否则使用录制该数据的可执行文件运行 `codex debug trace-reduce`，在临时目录中生成状态并清理。仅打开可信来源的录制。
- 通过 `CODEX_TRACE_EXE` 指定录制所用 codex.exe 的绝对路径，尤其适用于应用升级后或使用旧版 CLI 的情况。默认取本机桌面版 bin 中最近更新的版本。`CODEX_ROLLOUT_TRACE_ROOT` 可指定包含多个 trace-* 子目录的目录，`CODEX_HOME` 可切换会话目录。录制缺失、达到采集上限、格式不匹配或文件未写完时，部分消息可能不可用。
- 参考 [OpenAI Rollout Trace 原理与格式](https://github.com/openai/codex/blob/main/codex-rs/rollout-trace/README.md) 和 [v0.130.0 说明](https://github.com/openai/codex/blob/rust-v0.130.0/codex-rs/rollout-trace/README.md)。

## 验证

原生入口回归测试使用独立的临时配置和两条合成对话，不调用模型，不重启当前桌面应用。测试会先创建对话，再从命令行安装插件，检查新旧对话的区别，最后重启测试服务并恢复原对话。追加 `--reinstall` 可单独测试通过当前服务重新安装的情况。

```powershell
$cli = (Get-Process -Name Codex | Where-Object Path | Select-Object -First 1).Path
node scripts/check-host.mjs $cli
```

使用 Node.js 24 运行 `node --test`。执行 `node scripts/probe.mjs "完整路径\codex.exe"` 可用本地模拟 Responses API 测试真实客户端，不使用个人登录信息。脚本为测试会话设置独立的 CODEX_HOME，比较服务收到的两份 JSON 与录制数据，并检查实时读取、工具回传、响应 ID 及 Token。在支持 code mode 的桌面版内置 CLI 上追加 `--nested` 还能验证父子调用关系。测试文件位于工作区的 `.tmp` 目录。

## 插件维护

当前项目的 `marketplace` 目录是本地插件源，请保留该目录。修改代码后执行 `node scripts/build-plugin.mjs` 更新插件包，递增清单版本后重新安装。优先从桌面端的插件管理界面安装。若从命令行安装，已有的活动对话可能要完全退出并重开应用才能识别插件。请使用支持 `plugin add` 的桌面版 codex.exe，独立安装的旧版 CLI 可能缺少这些命令。

```powershell
$cli = (Get-Process -Name Codex | Where-Object Path | Select-Object -First 1).Path
& $cli plugin marketplace add .\marketplace
& $cli plugin add codex-trace@local-message-tools
```

停用时可在 Codex 插件管理中关闭「消息监测」。完全移除本地插件和它的市场登记可依次运行 `& $cli plugin remove codex-trace@local-message-tools` 和 `& $cli plugin marketplace remove local-message-tools`。录制文件独立保留。
