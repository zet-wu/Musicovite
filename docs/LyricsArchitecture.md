# 歌词架构

Musicovite 在内部和本地持久化时统一使用 **TTML** 格式，播放详情页统一使用 **AMLL Core** 渲染。无论歌词来自本地文件、音频内嵌标签还是在线平台（LRC / YRC / QRC / KRC），进入系统后都会先转换成 TTML，后续缓存、渲染和编辑都只处理这一份格式。

## 数据流

```text
本地文件 / 音频内嵌 / 在线来源
              │
              ▼
   TTML / LRC / YRC / QRC / KRC
              │
              ▼
       LyricsNormalizer
              │
              ├── 完整 TTML 结构（保存和后续编辑的基准）
              ├── AMLL 渲染数据（按显示设置实时生成）
              └── TTML 文本文件（落盘到 userData/lyrics/）
                             │
                             ▼
                         AMLL Core
```

转换规则：

- TTML、LRC、YRC、QRC 使用 AMLL 官方解析器；KRC 由仓库内的专用适配器解析并直接转为 TTML。
- 普通 LRC 只保留行级时间戳，不会伪造逐字时间。
- 翻译和罗马音按时间轴顺序匹配；时间对不上的辅助行不会靠猜文本强行合并。
- Ruby 注音、背景声、对唱、演唱者（agent）和元数据都完整保存在 TTML 结构中；渲染数据随时可以从这份完整结构重新生成。

## 模块分工

- `features/lyrics/domain/`：TTML 文档结构、来源、候选和查询类型定义。
- `features/lyrics/format/`：各格式转 TTML、辅助轨（翻译/音译）合并和 KRC 适配。
- `features/lyrics/providers/`：在线歌词接口定义及六个内置实现（AMLL、网易云、QQ 音乐、酷狗、LunaBeat、Lazulite）。
- `features/lyrics/sources/`：本地外置歌词与音频内嵌歌词读取。
- `features/lyrics/service/`：自动匹配优先级、搜索会话、请求取消和候选应用。
- `features/lyrics/ui/`：AMLL Core 挂载生命周期与统一来源选择器。
- `src/main/services/lyrics/LyricsPersistenceService.ts`：主进程歌词文件与歌曲绑定读写。

渲染进程不直接读写磁盘，而是通过 `preload` 暴露的歌词 IPC 存取 `userData/lyrics/`：

- `userData/lyrics/canonical/`：保存转换后的 TTML 文件。
- `userData/lyrics/bindings.json`：记录歌曲与歌词来源的绑定关系；清除绑定不会删除已保存的 TTML 文件。

## 来源优先级与手动绑定

加载歌词按以下顺序决策：

1. **手动绑定最高优先**：用户在来源选择器中选定某条候选后，会保存 `manuallySelected` 绑定并立即刷新显示。除非用户主动点击“清除绑定”或“重新自动匹配”，否则始终使用该绑定。
2. **已有缓存直接使用**：已经保存过 TTML 的歌曲再次播放时直接读取本地缓存，无论是手动绑定还是自动匹配的结果，都不会重复联网请求。
3. **首次自动匹配按质量择优**：
   - 本地或内嵌已有逐字歌词 → 直接使用。
   - 本地或内嵌只有逐行歌词 → 联网查找，如果在线逐字歌词的匹配分数达标则优先用在线版，否则保留本地/内嵌版本。

六个在线 provider 统一实现 `search` / `fetch` 并支持 `AbortSignal`：切歌或关闭选择器时立即取消旧请求，单个平台报错不影响播放或其他平台。桌面歌词的在线加载不会阻塞切歌，旧歌曲晚到的结果会被直接丢弃。

在线请求不从渲染进程直接跨域发出，而是经主进程的歌词专用域名白名单通道转发，仅放行已登记域名、GET/POST 和白名单请求头，并保留取消能力：

- **LunaBeat 和 Lazulite** 仅用于手动选择。来源选择器按歌名在本地目录查找，再按现有规则给候选评分。两个目录分别存放在 IndexedDB，首次使用下载并核对 SHA-256，有缓存时先使用缓存，超过六小时再后台检查版本。手动刷新会立即检查。选中候选才请求并校验 TTML，Lazulite 的制作等级只用于展示。
- **酷狗**：优先使用 `mobiles.kugou.com` 搜索，失败或无结果时回退 `songsearch.kugou.com` 网页接口，主备候选按歌曲 hash 去重。
- **QQ 音乐**：优先走 `musicu.fcg` 的 `music.search.SearchCgiService`，遇到业务错误或空结果时回退到 `search_for_qq_cp`；获取歌词优先走 `musicu`，失败时回退网页接口。

统一来源选择器可以从单曲右键菜单或播放详情页歌词区右键菜单打开，按“当前 / 本地 / 内嵌 / 六个在线平台”分别展示各自的加载和错误状态。

显示样式方面，AMLL 默认跟随主题的 `--color-text`，也可在设置页自定义颜色；翻译、罗马音和 TTML Ruby 注音均可单独开关。这些开关只影响传给 AMLL Core 的渲染数据，不会修改已保存的 TTML 文件。

## 内嵌 STPP 歌词支持范围

MP4/M4A 中的 STPP 字幕轨通过解析 ISO BMFF 的 `stco`/`co64`、`stsz`/`stsc`/`stts` 表读取，支持：

- 非分片（non-fragmented）的 `subt`/`stpp` 轨道、单 sample、单 sample description、TTML namespace；
- `moov` 位于文件尾部以及多个 `mdat` box。

安全上限为单个 XML 不超过 **16 MiB**、`moov` 索引不超过 **64 MiB**；遇到 edit list、分片轨道或多 sample 时返回候选级错误，不影响其他歌词来源。每次自动加载都会重新枚举内嵌 STPP 候选。

渲染层目前受 AMLL Core 0.5.2 布局能力限制，多背景声部的独立布局需后续渲染层支持；解析阶段会在内存 DOM 中补齐解析器所需字段，落盘的 TTML 仍保留完整文档语义。

## 后续编辑约定

后续如果要做时间轴偏移校正、Ruby 编辑或自动日文注音，应直接修改并重新序列化完整的 TTML 文档，不要从 AMLL 渲染出来的 DOM 反推歌词，也不要另起第二套增强歌词格式或覆盖数据库。

## 验证清单

自动化检查：

- 渲染进程单元测试：覆盖 TTML/LRC/YRC/QRC/KRC 解析与归一化、辅助轨合并、候选评分匹配和绑定优先级。
- 渲染进程构建与架构边界检查（`npm --prefix src/renderer run lint`、`npm --prefix src/renderer run build`）。
- 主进程 TypeScript 编译（`npm run build:ts`）。

发版前手动验证：

- 中文普通 LRC、日文逐字 TTML（含 Ruby、罗马音、翻译、背景声、对唱）。
- 网易 YRC、QQ QRC、酷狗 KRC，以及无歌词和纯行级歌词。
- seek、暂停/恢复、切歌、重复行、长歌词、窗口缩放和歌词不可用状态。
- 两个右键入口打开来源选择器：各来源独立 loading/error、预览、应用、当前绑定标记、清除绑定与即时刷新。
- Windows 桌面歌词与迷你模式；macOS/Linux Web Audio 回退路径不依赖 WASAPI 或 `NativeAudio.node`。
