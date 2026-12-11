# 渲染进程架构

本文介绍 `src/renderer/` 的代码组织、启动流程、依赖边界和常见开发约定。渲染进程使用 Vite + TypeScript，按功能域（`features`）拆分业务代码。

## 入口与构建

- Vite 配置：`src/renderer/vite.config.js`（root 为 `src/renderer/src`，输出到 `src/renderer/public`）
- 主窗口 HTML：`src/renderer/src/index.html`
- 桌面歌词 HTML：`src/renderer/src/DesktopLyrics.html`
- 主入口脚本：`src/renderer/src/app/bootstrap/main.ts`

启动顺序：`app/bootstrap/main.ts` 先加载基础工具、应用 API 和插件框架，再启动应用。`createMusicBoxApp` 在构造 `MusicBoxApp` 前会调用 `bindApplicationRuntime`，依次连接事件总线、播放适配器和初始播放状态。页面、组件和弹窗统一由组合根按依赖实例化，不靠入口文件的隐式副作用初始化。

## 目录结构

```text
src/renderer/src/app/
  bootstrap/               应用入口与 createMusicBoxApp
  composition/             组合根（AppCompositionRoot）与模块端口定义
  lifecycle/               初始化、清理、首屏生命周期
  runtime/                 路由、快捷键、事件绑定、插件启动、UI facade
  shell/                   顶层 shell 视图控制

src/renderer/src/features/
  appShell/                窗口、托盘、通知、更新
  audioDriver/             音频驱动设置与切换
  desktopLyrics/           桌面歌词窗口与状态同步
  equalizer/               图形/参量均衡器
  events/                  应用事件服务
  extensions/              插件管理
  library/                 音乐库来源、索引重建、扫描、元数据编辑、收藏
  lyrics/                  TTML 歌词解析、在线来源和 AMLL Core 渲染
  media/                   文件选择、音频读取、媒体文件系统
  mediaAssets/             封面及其他媒体资源
  networkDrive/            SMB / WebDAV 网络磁盘
  playback/                播放队列、播放状态、音频引擎、波形可视化与 UI 绑定
  playlists/               歌单管理、播放、封面、文件导入与目录绑定
  settings/                设置页逻辑与渲染

src/renderer/src/ui/
  base/                    基础 Component 类
  collections/             集合列表组件（AdaptiveCollectionSurface / MasterDetailViewHost）
  pages/                   各主视图页面
  widgets/                 播放器、导航、列表、歌词等常驻组件
  dialogs/                 轻量对话框
  modals/                  模态窗口

src/renderer/src/infrastructure/electron/
  ElectronBridge.ts        window.electronAPI 访问封装
  *Gateway.ts              按业务拆分的 preload 调用层

src/renderer/src/shared/
  cache/                   渲染进程本地缓存
  network/                 网络请求封装
  types/                   共享类型定义
```

歌词系统详情见 [歌词架构](LyricsArchitecture.md)。

## 依赖方向与模块组装

代码依赖保持单向流动：

```text
ui -> features -> infrastructure/electron -> preload -> main
app composition -> features / ui / shared
features -> shared
extensions -> public Extension API
```

需要避免的做法：

- `features` 直接操作具体页面 DOM（除非放在专门的 `ui-bindings/` 目录中）。
- `ui` 直接调用 `window.electronAPI`，必须经过对应的 feature service 和 gateway。
- 新代码从旧的 `@/core`、`@/services` 或 `@js` 路径导入。
- 插件框架里硬编码某个具体插件 ID、命令前缀或私有逻辑。

### 组合根与页面挂载

`app/composition/AppCompositionRoot.ts` 负责把各层拼装起来：创建 `ComponentRegistry`、`DOMEventBinder`、`APIEventBinder`、`ViewRouter` 以及各业务的 app controller，并把跨模块依赖显式传进去（例如给桌面歌词传入播放快照，给均衡器传入当前音频引擎）。新增跨模块协作时，在这里传入依赖接口，不要直接读全局对象。

`app/runtime/MusicBoxApp.ts` 只保留生命周期和顶层协调入口，具体业务放在对应 feature 中。

共享容器 `#content-area` 由 `ContentMountManager` 为每个核心视图分配独立的挂载节点，切换页面时只做显示/隐藏，不互相覆盖 DOM。普通页面的滚动位置由 `MainContentScrollCoordinator` 按路由路径保存；使用集合组件的页面由组件自身的快照恢复。

目录来源管理（`FolderSourcesPage`）通过 library service 和 gateway 读取目录概览，不一次性拉取所有文件列表。双击文件夹卡片后才按来源 ID 查询歌曲，并复用 `TrackCollectionDetail` 展示详情（用页面 generation 标记丢弃过期查询，避免快速切换时旧结果覆盖新页面）。文件夹与歌单的绑定及“从文件夹创建歌单”均复用标准 `CreatePlaylistDialog` 和 Dialog facade。

## 集合页面约定

艺术家、专辑、歌单、文件夹来源、最近播放和歌曲集合详情统一使用 `AdaptiveCollectionSurface`。组件以 **50 项**为分界：少于 50 项直接渲染，达到 50 项自动切换虚拟滚动。页面只需提供稳定的项目 key、布局和单个条目模板，不要自己算虚拟高度或维护两套渲染逻辑。

新增可能增长的列表/网格页时遵循以下规则：

- 事件监听器绑定在稳定的页面根节点或集合根节点，用事件委托定位条目；不要在条目重绘或虚拟化重建时重复绑定。
- 条目身份使用稳定的业务 key（歌曲优先 `fileId`，其次规范化路径），不要用数组下标当身份。
- 封面只为当前已渲染条目按需加载；加载完成后更新数据并调用 `invalidateItem()` 局部刷新，不要整页重绘。
- 过滤、排序、增删数据统一通过 `update()` 交给 `AdaptiveCollectionSurface`。
- 页面隐藏或切路由时调用 `suspend()` / `resume()` 保存和恢复状态。
- 包含“列表 + 详情”两级视图的页面使用 `MasterDetailViewHost` 管理 `listRoot` 和 `detailRoot`；如果旧锚点找不到了，安全回退到像素滚动位置，不阻断导航。
- 艺术家、专辑、歌单和文件夹的本地搜索复用 `CollectionSearch`；曲库全局异步搜索由 `LibraryAppController` 处理。

## Feature 与 Electron Gateway 约定

典型 feature 目录结构：

```text
features/<domain>/
  index.ts                 对外导出
  <Domain>Controller.ts    可选，状态编排或 UI 入口
  service/                 业务服务与 gateway 调用
  ui-bindings/             可选，UI 事件绑定层
  domain/                  可选，与 DOM 无关的纯业务模型
```

- 跨页面共享的收藏状态由 `features/library/service/FavoriteService.ts` 统一维护，页面不自己存副本。
- `infrastructure/electron/ElectronBridge.ts` 提供 `getElectronAPI()` 和 `ElectronNamespaceAdapter`。新增 IPC 按以下顺序接入：主进程 controller → `preload` → `infrastructure/electron` gateway → feature service → controller/UI。

## 播放与可视化

播放模块集中在 `features/playback/`：

- `PlaybackController.ts`：应用层播放控制入口。
- `PlaybackHistoryController.ts`：监听 `playbackStarted` 事件并记录播放历史，供最近播放页和统计页消费。
- `SystemMediaSessionController.ts`：对接操作系统媒体控制（SMTC / MPRIS 等）。
- `PlaybackStore.ts`：播放状态存储。
- `domain/PlaybackQueue.ts`：播放队列、播放模式和排序规则的唯一状态源；UI 通过 `queueId` 提交调整，队列快照随播放状态持久化。
- `domain/TrackIdentity.ts`：歌曲去重和同一性判断。
- `service/PlaybackService.ts` / `RecentPlaybackHistoryService.ts`：播放门面与历史持久化。
- `service/AudioEngineAdapter.ts`：Web Audio / WASAPI 引擎切换封装。
- `service/audioEngine/webAudio/` 与 `wasapi/WasapiEngine.ts`：具体音频后端实现。
- `ui-bindings/`：播放器底栏、队列列表等 UI 事件绑定。

音频引擎回报的播放信息由 `PlaybackStateSynchronizer` 与当前队列曲目合并后写入 `PlaybackRuntimeState`，以保留 `fileId` 等曲库字段，上层不直接把引擎对象当当前歌曲使用。

### 首页波形与可视化采样

首页 `HomePage` 展示欢迎区、波形画布和导入音乐入口。画布渲染真实播放信号，经过局部加权平均和时间插值平滑；切歌时重置画布，暂停或静音时平滑衰减为直线。页面隐藏、窗口不可见、组件销毁或系统开启“减少动效”时自动退订。

- `VisualizationService` 统一调度最高约 25Hz 的串行采样循环。`AudioEngineManager` 为每帧附带会话号，切歌、seek 或切换引擎时直接丢弃旧会话的异步结果。
- 帧数据为应用 EQ 和音量后的单声道时域混音（`channels` 记录源声道数，`sampleRate` 记录源采样率）；采样数组在下次读取时复用，消费方同步读取即可，不要长期持有或原地修改。
- Web Audio 从 Gain 节点后的 `AnalyserNode` 支路取样，音频链重建时保留该支路。
- WASAPI 在 Rust 端 EQ 后按应用音量取样，写入预分配的 512 点环形缓冲；实时线程用 `try_lock`，竞争时丢帧以保证播放不卡顿，数据拷贝和 JS 数组分配都在非实时路径完成，经独立 N-API 通道返回给渲染进程。

## 样式结构

样式入口为 `styles/main.scss`（主窗口）和 `styles/DesktopLyrics.scss`（桌面歌词），目录按用途划分：`base/`、`layout/`、`components/`、`pages/`、`features/`、`dialogs/`、`theme/`。

## 架构检查与开发清单

`src/renderer/scripts/check-architecture-boundaries.mjs` 会自动拦截：

- 从旧 `@/core`、`@/services`、`@js` 路径导入；
- 在主渲染进程使用 `eval` 或注入 `<script>` 加载插件；
- 将 `createExtensionAPI` 暴露到 `window`；
- 在插件框架中硬编码内置插件 ID 或命令前缀。

提交渲染进程改动前可自查：

- 文件放在正确的 `app / features / ui / infrastructure / shared` 目录；
- 通过 gateway 访问 preload，不直接碰 `window.electronAPI`；
- 跨模块依赖通过组合根传入；
- 可增长列表复用 `AdaptiveCollectionSurface`，主从视图复用 `MasterDetailViewHost`；
- 清理了所有新增的 DOM listener、API listener、timer 和 disposable；
- 通过 `npm --prefix src/renderer run typecheck` 和 `npm --prefix src/renderer run lint`（内含架构边界检查）。
