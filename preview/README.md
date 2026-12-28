# PenguinHarness 本地模型预览

克隆仓库后，用浏览器打开 [本地演示页](index.html)。演示页、两个视频和 evidence 目录请放在一起。也可以直接播放 [一键安装实录](PenguinHarness-OneClick.mp4) 或 [完整演示](PenguinHarness-MiniCPM5-Demo.mp4)。

Windows 压缩包通过 Git LFS 存储。若本地只有几百字节的指针文件，请运行 `git lfs pull`。在仓库根目录运行 `npm run verify:preview` 可校验本目录所有预览文件。

## Windows 试用

1. 将 [Windows x64 压缩包](PenguinHarness-MiniCPM5-Windows-x64.zip) 完整解压到较短的路径，例如 `D:\PenguinTest`。打开其中的 `PenguinHarness.exe`。这是社区开发预览版，未签名，启动时显示 PenguinHarness-Dev。无需安装 Python、Node.js 或云端 SDK。
2. 用项目所有者身份首次打开，点「下载本地模型并使用」旁的「下载」。一键安装会优先选择 Q4_K_M。检测到 NVIDIA 可用显存至少 3600 MiB 时推荐 CUDA，其余 Windows x64 电脑推荐 CPU。自定义安装也可改选 Vulkan、Q8_0、模型源和两个独立目录。
3. 首次安装需要联网。应用从 [OpenBMB 官方 GGUF 仓库](https://huggingface.co/openbmb/MiniCPM5-2B-GGUF/tree/8ad02b786ab81e33d465e1c80562640c55ab2877) 和 [llama.cpp 固定版](https://github.com/ggml-org/llama.cpp/releases/tag/b13304) 下载权重及原生引擎。Q4 加 CPU 约 1.59 GB，Q4 加 CUDA 约 2.34 GB。建议 Q4 预留 6 GB、Q8 预留 9 GB。引擎使用系统 tar 解压，需匹配对应显卡驱动。可手动选择第三方 hf-mirror.com 模型镜像，文件仍按相同 SHA-256 校验。镜像不改变引擎来源。
4. 等待真实推理自检通过。空项目自动设为默认，点击「开始对话」即可使用。已有默认模型的项目保留原设置，可在输入框下方切换到 **MiniCPM5-2B · Local**。后续在「模型」页进入「本地模型」可停止和重启。
5. 推理服务只绑定本机 `127.0.0.1`，使用每个安装目录独立生成的凭据。项目服务和模型服务需要在同一台机器上。桌面端真正退出时会结束推理进程。下次启动只尝试从磁盘恢复，手动停止后保持停用。已安装后模型对话可在本机运行，使用联网插件或外部工具仍可能产生网络请求。

本预览使用 `%LOCALAPPDATA%\PenguinMiniCPMPreview` 隔离数据。模型默认在 `desktop\local-model\models`，引擎默认在 `desktop\local-model\engines`，项目在 `data`。不要分享包含凭据的个人目录。删除应用文件不会清掉项目、模型或自定义目录。

## 下载与故障排查

- 「检测网络」会向 GitHub 与模型源分别发送小范围请求。GitHub 失败时需检查代理及发布文件访问权限。模型源失败时可更换网络或手动切换镜像。证书、DNS、代理和不支持 Range 的连接有单独提示。
- 每次最多并发 6 个 8 MiB 分片。单片最多重试 3 次，界面显示分片重试合计。暂停或掉线后已完成的整片保留。恢复时未完成的分片重新下载，百分比可能稍微回退。重开后请使用原路径和版本。
- 下载完成后校验 SHA-256。已存在的同名文件不符合预期时请另选空目录。引擎包和模型文件可以离线复用。每次启动核对解压目录的清单，检测到额外文件时在新目录中从缓存重建，保留原目录供人工检查。
- 显存不足、驱动过旧时可选 CPU 与 Q4。端口冲突会停止恢复，不会冒用其他服务。短对话可忽略上游的上下文压缩阈值提醒。长会话请按需要调低 Agent 的阈值，本预览不修改这项全局偏好。
- 使用官方 GGUF 推理路径，内置模板、关闭推理思考开关、Q8 KV 缓存和单并发。CPU、Vulkan 或 Q8 请求 32K 上下文，CUDA 或 Metal 的 Q4 请求 64K。未集成其他 Python 权重运行时。

## 维护者接入

[上游项目](https://github.com/Prism-Shadow/penguin-harness) 的基线是 `2a8cddc964e053a6d60b690fa851bb8f5b2e0860`。补丁对应开发预览版的本地提交 `e1dba63e9eaa2ef70e1a8e59ecfdb07d2fc11276`。此目录保存该版本的完整演示资料。独立 SDK 的开发入口见 [Offline AI](../README.md)。

直接在干净的上游基线工作树中使用 [补丁](PenguinHarness-MiniCPM5.patch)，命令中的补丁路径按实际位置调整。

```sh
git apply --check ../PenguinHarness-MiniCPM5.patch
git apply ../PenguinHarness-MiniCPM5.patch
```

已将最终补丁应用到独立 Git 索引，并验证文件树与本地提交相同。另附 [源码快照](PenguinHarness-MiniCPM5-Source.zip)，未打入依赖和编译缓存，省略了上游四个与推理无关的 Python 字体、图表和 GTK 测试辅助脚本。要保留上游所有文件请用补丁。

- 桌面主进程和下载器位于 `packages/desktop/src/local-model/`。网页入口位于 `library/model/src/web/models/default-models-layer.tsx` 和 `models-page.tsx`，组件在 `local-model.tsx`，注册逻辑在 `local-connection.ts`。
- [预览版独立库](penguin-local-minicpm5-0.1.0-preview.1.tgz) 采用 ESM，含类型声明、使用示例和 smoke.mjs。只在独立开发或测试库时需要 Node.js 22.15 以上。通过 `npm install ./penguin-local-minicpm5-0.1.0-preview.1.tgz` 安装后使用 `import {LocalEngine} from "penguin-local-minicpm5"`。开发说明见源码内 `packages/desktop/LOCAL-MODEL.md`。
- 在装好仓库依赖的工作树根目录，执行 `node packages/desktop/scripts/build-local-sdk.mjs ../local-sdk` 可重建独立库。首次运行下面的命令将实际下载并验证模型和引擎。可在对应机器上选择一条运行。

```sh
node ../local-sdk/smoke.mjs ./mac-test metal
node ../local-sdk/smoke.mjs ./linux-test cpu
node ../local-sdk/smoke.mjs ./windows-test cuda
```

## 本机验证记录

| 项目 | 结果 |
| --- | --- |
| Windows 11 x64、RTX 3060 Laptop GPU | 从全新配置执行一键安装。2,340,033,570 字节，下载约 270 秒，随后校验、解压、启动和推理检查约 26 秒。翻译请求实际生成 24 个 token，界面显示 3.6 秒 |
| 桌面工具调用 | 另一轮全新安装后通过企鹅创建 announcement.md。生成 211 个 token，界面显示 6.7 秒、31.8 tok/s。公告草稿有一句把首次下载说成无需联网，实际首次下载需要联网。视频保留真实回复 |
| 已安装重启 | 在测试客户端阻止模型与引擎源下载，确认无下载请求、原端口和默认模型恢复。问七乘十三，实际回答 91。没有切断整机网络 |
| 独立库 | Windows CPU Q4 与 Q8、CUDA Q4、Vulkan Q4、Ubuntu 24.04 WSL x64 CPU Q4 均实测。每组先验证错误凭据返回 401，再用正确凭据问 23 加 19，退出并禁用下载后重启再问，均回答 42 |
| 恢复测试 | 模拟 GitHub 被拦截、模型源正常，确认两者可区分。解除拦截后重试、暂停、继续、自动登记、手动停止与重启通过。自动测试仅替代原生目录选择框的返回值，两个含中文和空格的目录实际读写。另测了占用端口、目录被修改和手动停用 |
| Mac M4 | 对照官方发布包的 SHA-256 核验了 arm64 服务、CPU 和 Metal 动态库，检查了包内依赖。未做 M4 真机推理，未提供 Mac 或 Linux 桌面安装包 |
| 代码检查 | 桌面及网页 TypeScript 检查通过。20 项新增测试全通过，模型网页模块 369 项全通过。Windows 桌面套件 612 项通过、30 项跳过、6 项失败，失败均为原有 cli-link.test.ts 建立软链接时返回 EPERM。WSL 复跑该文件 27 项及 15 项引擎测试全部通过。统计有重叠 |

视频由客户端实录、鼠标点击提示和真实启动画面组成，省略启动等待，未配音。45 秒版下载加速 48 倍，安装和启动加速 5 倍。66 秒版下载加速 24 倍，安装和启动加速 3 倍。两段推理均为原速。录制后改进了网络报错文案，以最新故障截图和压缩包为准。
