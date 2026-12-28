# Offline AI

**为 AI Harness 提供可嵌入的本地模型运行时。用户在应用内一键下载，装好就能对话。**

Offline AI is an embeddable runtime for local models. It handles downloads, verification and process management so an AI harness can offer local inference inside its own interface. [PenguinHarness](https://github.com/Prism-Shadow/penguin-harness) is the first integration.

> **开发预览版** · 首个接入项目是 PenguinHarness，首个模型是 MiniCPM5-2B。Windows x64 客户端尚未签名。首次安装需要联网下载模型和原生引擎。

[一键安装实录 · 45 秒](preview/PenguinHarness-OneClick.mp4) · [完整演示 · 66 秒](preview/PenguinHarness-MiniCPM5-Demo.mp4) · [Windows 试用说明](preview/README.md) · [接入补丁](preview/PenguinHarness-MiniCPM5.patch)

[![在 PenguinHarness 里选择一键安装或自定义安装](preview/evidence/choice.png)](preview/PenguinHarness-OneClick.mp4)

## 获取预览版

| 目标 | 入口 |
| --- | --- |
| 在 Windows 上试用 | [Windows x64 ZIP · 203 MB](preview/PenguinHarness-MiniCPM5-Windows-x64.zip) · [SHA-256 校验值](preview/SHA256SUMS.txt) |
| 了解完整操作流程 | [截图](preview/evidence/) · 克隆后用浏览器打开 `preview/index.html` 查看带章节的本地演示 |
| 接入 PenguinHarness | [客户端源码快照](preview/PenguinHarness-MiniCPM5-Source.zip) · [补丁使用方法](preview/README.md#维护者接入) |
| 接入其他应用 | [TypeScript 源码](src/) · [独立 SDK 测试示例](examples/smoke.mjs) · [原型 SDK 压缩包](preview/penguin-local-minicpm5-0.1.0-preview.1.tgz) |

## 开发独立 SDK

使用 Node.js 22.15 或更高版本。SDK 只依赖 Node.js 内置模块。完整下载 Windows 预览包需要 Git LFS。仅开发 SDK 时可以跳过大文件下载。

```sh
git clone --branch dev --single-branch https://github.com/Prism-Shadow/offline-ai.git
cd offline-ai
npm ci
npm run build
npm test
```

`npm test` 运行 15 项单元测试，无需模型权重。要验证客户端预览包等文件是否完整，可在安装 Git LFS 后运行 `git lfs pull` 和 `npm run verify:preview`。

要发起真实推理，可在构建完成后选择一个后端运行下列示例。首次运行会下载大文件。测试使用独立数据目录，检查无效凭据、真实回答、关闭进程和禁用下载后的恢复。请勿指向正在使用的应用配置目录。

```sh
npm run smoke -- ./.offline-ai cpu
```

在对应设备上可把 `cpu` 换成 `cuda`、`vulkan` 或 `metal`。完整参数为 `数据目录 [后端] [模型目录] [引擎目录] [量化版本]`。用 `npm pack` 可生成本地开发包。`preview/` 中的 SDK 保留原型包名 `penguin-local-minicpm5`，与当前开发包分开。

## 从第一次打开到第一条回复

在 PenguinHarness 桌面端，项目所有者可以从首次启动向导选择 **下载本地模型并使用**，也可以稍后从 **模型 → 本地模型** 进入。

| 设置 | 一键安装 | 自定义安装 |
| --- | --- | --- |
| 模型 | MiniCPM5-2B · Q4_K_M | Q4_K_M 或 Q8_0 |
| 推理后端 | 按操作系统和可用硬件推荐 | 从当前平台可用的后端中选择 |
| 下载位置 | 应用配置目录下的 `local-model/models` 和 `local-model/engines` | 分别选择模型目录和引擎目录 |
| 下载源 | 官方模型仓库和引擎发布页 | 可单独切换模型镜像 |

1. **安装前**查看预计下载量和磁盘空间。Windows 上，Q4 搭配 CPU 约需下载 1.59 GB，搭配 CUDA 约 2.34 GB。考虑分片、校验和解压，建议为 Q4 预留 6 GB，为 Q8 预留 9 GB。
2. **安装时**查看进度、速度、剩余时间、重试次数和内存用量，按需暂停或继续。硬件支持时还会显示可用显存，服务启动后可查看推理进程内存占用。
3. **下载完成后**校验文件、解压引擎、启动服务并发起一次真实推理。自检通过后，应用把 **MiniCPM5-2B · Local** 加入当前项目。没有默认模型时自动选中，已有默认模型和视觉模型设置保持不变。
4. **开始对话**。用户可以在模型页停止服务以释放资源，或重新启动。正常退出应用会结束推理进程，下一次打开时从本地恢复。手动停止的服务保持停用。

**离线范围**　首次获取模型和引擎需要联网。已安装且缓存完整时，恢复服务和本地推理无需重新下载，也无需云端模型密钥。Harness 调用的外部工具和插件仍可能访问网络。

## Harness 怎样接入

PenguinHarness 是首个接入原型。Offline AI 独立维护下载、校验、启动和恢复逻辑，方便其他桌面应用复用。各应用保留自己的界面、项目权限、模型选择和工具调用方式。

```mermaid
flowchart TD
    host["PenguinHarness 或其他桌面应用"] -->|安装、暂停、停止| sdk["Offline AI · TypeScript SDK"]
    sdk -->|进度、服务地址、模型配置| host
    sdk -->|下载与校验| files["本地引擎和 GGUF 权重"]
    sdk -->|启动与回收| server["llama-server · 独立子进程"]
    server -->|加载模型| files
    host -->|本机 HTTP 对话请求| server
```

**谁管理进程？** 在 PenguinHarness 原型中，Electron 主进程持有运行时实例，SDK 启动带独立 PID 的 `llama-server` 并随应用退出回收。项目服务与推理进程需要在同一台机器上。

**谁执行推理？** [llama.cpp b13304](https://github.com/ggml-org/llama.cpp/releases/tag/b13304) 负责加载权重和计算。Offline AI 用 TypeScript 处理设备选择、文件传输、进程管理和应用接入。桌面预览版无需用户单独安装 Python 或 Node.js。

### 原型接口

独立 SDK 使用 ESM，开发测试环境为 Node.js 22.15 或更高版本。下列名称取自本地原型，公开 API 仍可能调整。

| 宿主动作 | SDK 调用 | 预期行为 |
| --- | --- | --- |
| 打开应用 | `LocalEngine.create(home)` → `restore()` | 每个配置目录使用一个实例。仅从本地恢复已启用的服务 |
| 确认安装 | `setDirectory(...)` → `start(options)` | 可分别指定两个目录。一键安装直接使用 `state.recommended` |
| 刷新界面 | `snapshot()` | 读取 `stage`、`done`、`total`、`rate` 和可用资源 |
| 暂停或继续 | `pause()` → 等待 `settled()` → `start(options)` | 复用已完成的分片 |
| 排查网络 | `diagnostics(options)` | 分别返回引擎源和模型源的响应时间或错误 |
| 注册模型 | 等待 `settled()` 并确认 `stage === "ready"` | 使用 `origin`、`accessToken` 和 `context` 配置本地客户端 |
| 手动停用 / 正常退出 | `stop()` / `close()` | 前者关闭下次自动恢复，后者保留启用状态 |

服务只监听 `127.0.0.1`，每个安装配置使用独立凭据。启动时先核对 `/v1/models` 返回的模型标识和上下文长度，再检查对话请求能否生成结果。原端口被占用时，恢复会报错，避免误连其他服务。

就绪后，PenguinHarness 将 `origin + "/v1"` 设为 OpenAI 兼容客户端的基础地址，使用 `MiniCPM5-2B` 作为模型 ID。后续对话直接发送到本机的 `/v1/chat/completions`。宿主只应将凭据交给模型客户端和凭据存储，避免记录完整状态快照。

## 模型与设备

首个模型是 OpenBMB 的 [MiniCPM5-2B](https://huggingface.co/openbmb/MiniCPM5-2B)，使用[固定版本的官方 GGUF 文件](https://huggingface.co/openbmb/MiniCPM5-2B-GGUF/tree/8ad02b786ab81e33d465e1c80562640c55ab2877)。预览版使用模型内置对话模板、单并发和 Q8 KV 缓存，关闭思考开关。Q4 搭配 CUDA 或 Metal 时请求 65,536 个 token 的上下文，其余组合请求 32,768。

| 环境 | 安装策略 | 已验证的范围 |
| --- | --- | --- |
| Windows 11 x64 · NVIDIA | 检测到至少 3,600 MiB 可用显存时推荐 CUDA，否则推荐 CPU | RTX 3060 Laptop GPU 实机完成 Q4 一键安装、对话和工具调用 |
| Windows x64 · CPU | 默认 Q4，可选 Q8 | Q4 和 Q8 均通过独立 SDK 的鉴权、推理和离线恢复测试 |
| Windows x64 · Vulkan | 自定义安装可选 | Q4 通过独立 SDK 测试 |
| Linux x64 · CPU | 使用 Ubuntu 兼容的原生包 | Ubuntu 24.04（WSL）通过 Q4 SDK 测试，原生 Linux 桌面待测 |
| macOS arm64 · Apple Silicon | 计划默认 Metal，也提供 CPU 选项 | 已核验发布包校验值、架构和动态库依赖，M4 实机推理待测 |

### 安装中断怎么办

- **连接失败**　选择「检测网络」。引擎来自 GitHub Releases，权重默认来自 Hugging Face。原型可区分 DNS、代理、TLS、超时和 HTTP Range 异常。手动选择第三方模型镜像只会切换权重来源。
- **下载中断**　每片 8 MiB，最多 6 片并行，临时错误每片最多重试 3 次。沿用原版本和目录继续安装，未完成的分片会重新下载。
- **校验失败**　模型和引擎归档均按固定 SHA-256 校验。遇到同名冲突文件时换用空目录。已解压的引擎目录发生变化时，从通过校验的缓存重建到新目录，保留旧目录。
- **显存不足或驱动不兼容**　切换到 CPU 和 Q4 后重试。解压需要系统提供 `tar`。

## 原型验证记录

以下是开发预览版的实测样例。下载时间受网络影响，单次对话速度不能代表其他设备或任务的性能。

| 场景 | 观察结果 |
| --- | --- |
| Windows 11 · RTX 3060 Laptop · CUDA Q4 | 全新安装下载 2,340,033,570 字节，用时约 270 秒。校验、解压、启动和推理自检另用约 26 秒 |
| 在 PenguinHarness 中调用工具 | 模型通过宿主工具创建 `announcement.md`。该次界面显示生成 211 个 token，耗时 6.7 秒，速度 31.8 tok/s |
| 已安装后重启 | 测试客户端阻止模型和引擎下载，恢复原端口和默认模型，回答 `7 × 13 = 91`。测试保留了整机网络连接 |
| 独立 SDK | 错误凭据返回 HTTP 401。正确凭据下，首次启动和禁用下载后的重启均回答 `23 + 19 = 42` |
| 故障恢复 | 验证了引擎源单独受阻、暂停续传、含中文和空格的自定义路径、端口占用、引擎目录变更和手动停用 |

<details>
<summary>自动化测试和演示说明</summary>

- 桌面端和网页端 TypeScript 检查通过。新增测试 20 项通过，模型网页模块 369 项通过。各套件有重叠。
- Windows 桌面套件 612 项通过、30 项跳过、6 项失败。失败集中在 `cli-link.test.ts` 创建符号链接时遇到 `EPERM`。在 WSL 中复跑该文件的 27 项测试及 15 项引擎测试均通过。
- 两段本地实机录屏分别展示一键安装和完整工具调用。45 秒版的下载加速 48 倍、安装与启动加速 5 倍。66 秒版分别加速 24 倍和 3 倍。两段推理均保留原速。
- 原型基于 [PenguinHarness 开发基线](https://github.com/Prism-Shadow/penguin-harness/commit/2a8cddc964e053a6d60b690fa851bb8f5b2e0860)。测试结果仅适用于本地原型。

</details>

## 下一步

- [x] 将独立运行时、模型清单和测试迁入本仓库，提供不依赖 Electron 的最小接入示例。
- [ ] 在 Mac M4 和原生 Linux 上验证安装、真实推理、停止和离线重启，再补齐桌面分发包。
- [ ] 用相同提示词和上下文对比各后端的冷启动耗时、首个 token 延迟、生成速度、内存及显存峰值。
- [ ] 用第二个模型和另一个 Harness 验证接口能否复用，再确定公开 SDK 接口和发布方式。

## 许可

本仓库采用 [Apache License 2.0](LICENSE)。模型权重、原生推理引擎及其依赖各自适用上游许可。
