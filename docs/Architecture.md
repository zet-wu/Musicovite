# Musicovite 架构

Musicovite 是基于 Electron 的本地音乐播放器。主进程负责文件系统、音频设备和数据持久化；渲染进程按功能域拆分状态和界面；Windows 端通过 Rust 原生模块提供 WASAPI 共享/独占输出，macOS 和 Linux 使用 Web Audio。

## 启动与运行目录

`src/main/main.ts` 启动时会先执行 `InitializeProductIdentity`，再加载其余应用模块：

- 产品名称为 `Musicovite`，Windows `appId` 为 `com.musicovite.app`。
- 开发版和安装版统一使用 Electron `appData` 下的 `Musicovite` 目录，作为 `userData` 和 Chromium `sessionData` 路径。
- 配置、语言服务和窗口管理器都在身份初始化之后创建。

`Application` 通过 `ServiceContainer` 注册各服务，先加载本地音乐库并注册 IPC，再创建主窗口。首次启动缺少数据文件时会按当前格式初始化；如果已有数据文件损坏或版本不支持，不会覆盖原文件，而是弹出恢复对话框，提供“打开数据目录 / 重新启动 / 退出”三个选项。

## 代码结构

- `src/main/core/`：应用生命周期、配置、窗口、产品身份和服务容器。
- `src/main/controllers/`：IPC 入口与参数校验。音乐库相关 IPC 按职责拆分为四个控制器：
  - `LibraryController.ts`：目录扫描、曲目查询/移除、忽略列表清理、索引重建与缓存校验。
  - `LibraryPlaylistController.ts`：歌单增删改、曲目增删与清理、自动/手动歌单封面。
  - `LibraryMetadataController.ts`：曲目标签读取与编辑、人声类型覆盖、封面读取与收藏。
  - `LibrarySourceController.ts`：音乐目录/单文件来源管理与文件夹歌单绑定。
  - `library/LibrarySyncHelper.ts`：上述控制器共用的事件通知、来源同步、歌单成员重算和自动封面逻辑。
- `src/main/services/`：音乐库、歌词、网络磁盘、插件、音频和语言服务。
- `src/renderer/src/app/`：启动入口、模块组装（`AppCompositionRoot`）、生命周期与顶层视图协调。
- `src/renderer/src/features/`：按业务划分的功能模块（`library`、`playback`、`playlists`、`lyrics`、`equalizer`、`settings`、`extensions` 等）。
- `src/renderer/src/ui/`：页面、弹窗、常驻控件和基础 `Component` 生命周期。
- `src/renderer/src/infrastructure/electron/`：对 `preload` 暴露接口的类型化封装（Gateway）。
- `src/renderer/src/api/`：`MusicBoxAPI` 播放运行时与共享类型定义。
- `src/renderer/src/shared/`：本地缓存、网络请求、i18n 和公共工具。
- `native/src/`：Windows Rust 音频模块，负责解码、重采样、均衡器、WASAPI 输出和波形采样。
- `build/branding/`：Logo 源文件及三平台图标资源。

内部的 `MusicBoxApp`、`MusicBoxAPI`、存储键名和自定义音频协议名保留原有标识，不轻易改动。

## IPC 与边界约定

`BrowserWindow` 开启 `contextIsolation` 和 `webSecurity`，关闭 `nodeIntegration`。标准调用链为：

```text
UI → feature → gateway → preload → main controller
```

文件读写由主进程服务和路径安全工具统一处理；`DialogGateway` 负责文件/目录选择弹窗，`MediaGateway` 负责媒体读取。

参数校验与错误处理原则：

- **只在外部边界做校验**：主进程 IPC 入口、配置文件读取、外部接口响应需要严格校验；渲染进程和主进程内部模块之间依赖 TypeScript 类型，不做重复的运行时判空或类型防御。
- **区分正常取消与异常**：用户取消文件选择属于正常的空结果；弹窗本身调用失败则按异常处理，交由上层提示或恢复。
- **局部故障不拖垮全局**：网络磁盘事件订阅失败只在网络页面内处理并释放监听；系统托盘不可用时，关闭窗口保持正常退出。
- 歌单批量增删统一使用 `addTracksToPlaylist` / `removeTracksFromPlaylist(playlistId, trackIds[])`；元数据更新统一使用 `updateTrackMetadata({ filePath, ...metadata })`。

`createMusicBoxApp` 会先绑定事件总线和播放适配器、同步初始状态，再构造应用实例。跨模块依赖通过 `AppCompositionRoot` 显式传入，订阅、定时器和临时资源随组件生命周期释放。

## 本地数据文件

- **`music-library-sources.json`（v1）**：记录用户添加的音乐目录、单个文件来源以及文件夹与歌单的绑定关系。加载时校验结构和版本号；写入通过串行队列执行，先写临时文件再原子替换，并保留备份。
- **`music-library-cache.json`（v1）**：保存曲目索引、歌单、收藏和忽略列表。歌单用 `trackIds` 和 `manualTrackIds` 区分自动同步与手动添加的曲目；收藏状态直接由内置歌单 `system:favorites` 维护。封面以应用管理的快照文件保存。重建索引时保留已有歌单和用户数据，再按来源绑定重新计算歌单成员。
- **设置项**：`SettingsController` 管理自动扫描开关、频率、上次扫描时间和自动歌单封面偏好，更新按顺序串行执行，由 `AutoScanScheduler` 回写扫描时间。读取时允许保留未知扩展字段并补全默认值，遇到损坏 JSON 时保留原文件。
- **播放恢复与历史**：重启后按队列快照恢复曲目列表、当前位置和播放模式；如果原当前曲目已失效，保留队列但取消定位。最近播放历史单独记录实际发生过的播放会话。

应用不会擅自移动用户的原始音乐文件、内嵌标签或外置歌词文件。全新安装后由用户主动添加目录来建立曲库。

## 音频与首页波形

`AudioEngineManager` 负责管理 Web Audio 和 Windows WASAPI 两种输出后端以及切换状态。Web Audio 通过媒体源、EQ 和 Gain 节点播放；Windows 原生路径由 Rust 完成解码、重采样、EQ 和 WASAPI 输出。

首页波形画布使用真实播放音频信号，经空间和时间平滑后绘制：

- 采样上限约 25Hz，每次取 512 个时域采样点。
- Web Audio 在 Gain 节点后的分析支路取样；WASAPI 在 EQ 后按应用音量缩放取样。
- Rust 实时音频线程使用预分配缓冲和非阻塞 `try_lock`，拿不到锁就直接丢帧，避免阻塞播放；主进程读取和 IPC 传输都在非实时路径完成。
- 切歌、seek 或切换音频引擎时会丢弃旧会话的帧；页面隐藏或销毁时停止订阅。

渲染进程细节见 [渲染进程架构](RendererArchitecture.md)，歌词管线见 [歌词架构](LyricsArchitecture.md)。

## 插件系统

插件采用 `apiVersion: 2`，manifest 需声明非空字符串 `module`，入口导出 `activate(context)` 和可选的 `deactivate()`。安装和加载阶段会校验版本与模块声明。

插件运行在独立沙箱中，通过权限代理访问 `context.api`；宿主发送的 `appReady` 事件只包含 `{ isInitialized }`。内置 `theme-enhancer` 和示例插件遵循同一套协议，语言切换通过正式 `system` API 订阅。详见 [插件系统指南](../src/renderer/src/extensions/docs/PluginSystemGuide.md)。

## 构建与打包

- Vite 将 `src/renderer/src` 打包到 `src/renderer/public`（包含主窗口和桌面歌词两个入口）。
- TypeScript 将主进程代码编译到 `dist/main`。
- Windows 安装包附带对应架构的 `NativeAudio.node`；Python helper 在目标平台根目录的 `.venv` 虚拟环境中打包。

环境准备、日常命令与打包检查见 [开发指南](Development.md)。过程脚本、临时测量和实验输出放在 git 忽略的 `tmp/` 目录。
