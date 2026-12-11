# Musicovite 开发规范

## 项目结构

- `src/main/`：Electron 主进程（TypeScript），按 `controllers/`、`services/`、`core/`、`utils/` 组织。
- `src/renderer/src/`：基于 Vite 的渲染进程，按 `app/`、`features/`、`ui/`、`infrastructure/`、`shared/` 组织。
- `native/`：Rust 编写的 Windows WASAPI 音频引擎（N-API）。
- `locales/`：简中、台湾繁中、英语三语资源。
- `scripts/`、`docs/`、`build/`、`test-files/`：构建脚本、项目文档、打包资源与本地媒体测试文件。

详细架构见 [docs/Architecture.md](docs/Architecture.md)。

## 环境、跨平台与常用命令

完整的三平台环境搭建与打包步骤统一维护在 [docs/Development.md](docs/Development.md)，本文件不重复展开。核心约束如下：

- **Node.js 22+**：根目录、`src/renderer/` 和 `native/` 各自维护独立 `package.json`，修改依赖需在对应目录执行。
- **Python 3.8+**：依赖统一安装到根目录 `.venv`，禁止使用系统级 `pip`。
- **Rust 稳定版**：通过 rustup 管理，禁止在脚本中写死工具链绝对路径。`native/` 的 WASAPI 模块仅用于 Windows，macOS/Linux 使用 Web Audio 回退路径，通用代码不得假设 `NativeAudio.node` 存在。
- **跨平台兼容**：路径统一用 `node:path` 拼接，注意 Linux 路径大小写敏感与 UTF-8 编码；不要在通用代码路径中调用平台专属命令（如 `chcp`、PowerShell、AppleScript）。

常用检查命令：

- 主进程编译：`npm run build:ts`
- 渲染进程检查：`npm --prefix src/renderer run lint`、`npm --prefix src/renderer run typecheck`
- 单元测试：`npm --prefix src/renderer test`、`cargo test --manifest-path native/Cargo.toml`
- 启动冒烟：`npm run test:startup`（涉及启动、preload 或事件订阅改动时运行）

## 代码设计与防御边界

- **只在不可信边界校验**：IPC 入口参数、磁盘 JSON/配置读取、音频/歌词文件解析、网络响应、插件 manifest 必须做结构校验与错误恢复。
- **信任内部 TypeScript 类型**：内部模块之间（例如 renderer 的 UI → Feature Service、主进程内部服务之间）直接信任编译期类型，**禁止**层层重复写 `typeof`、`Array.isArray` 或自定义 `assertNonEmptyString` 类运行时断言。
- **单一归一化源头**：同一字段（如 `vocalType`、`language`、路径、标签列表）只在进入系统的边界清洗一次并复用共享工具函数，禁止在 UI、Service、CacheManager 里各自复制一套 `normalize*`。
- **拒绝静默吞错与重复 catch 样板**：
  - 禁止无理由的空 `catch {}`；确需忽略预期异常（如清理临时文件遇到 `ENOENT`）时必须写明原因。
  - 同一控制器的多个 IPC 方法不要逐个复制相同的 `try/catch` 样板，应抽离公共包装函数或统一错误边界。
- **控制单类体积与职责**：避免把多个子域（扫描、歌单、收藏、元数据编辑、来源管理）全部堆在同一个巨型 Controller 里；新增独立能力时按职责拆分。
- **安全与数据边界**：禁止渲染进程绕过 preload 直接访问 Node.js API；文件访问统一复用主进程路径安全校验；保持用户原始音频文件和其他 profile 数据不被意外破坏。

## 测试原则与禁令

测试的价值在于防真实回归，而不是凑数量或把实现代码用 mock 再抄一遍。

- **应该测什么**：
  - 纯函数与核心领域逻辑（歌词/标签解析、分组、排序、搜索、播放队列状态机、元数据推导规则）。
  - 真实 IO 与持久化行为（使用临时目录测试缓存读写、来源管理、歌词与设置持久化）。
- **明确禁止的做法**：
  - **禁止测试纯透传代码**：不要为一行转发函数写满屏 `vi.mock` 来断言“某方法被调了一次”。
  - **禁止手写假 DOM + 刺探私有实现**：禁止在测试里自造 `FakeElement` / 假 `document`，并配合 `as any`、`as never` 或 `Object.create(X.prototype)` 直接读写私有字段、调用私有方法。
  - **禁止锁死调用细节**：不要用 `toHaveBeenNthCalledWith` 或 `invocationCallOrder` 绑定内部调用顺序，断言应面向对外可见的结果与状态。
  - **禁止碎片化测试文件**：不要为单次小改动新建 15–30 行的孤立 mock 测试文件，同类用例应归入对应领域测试；不适合单元测试的 UI 交互或原生音频链路，用 `npm run test:startup` 和手动验证覆盖即可。

## 文档写作规范

- **说人话**：文档写给人类开发者看，直接说明“做什么、代码在哪、为什么这么设计”。避免堆砌抽象黑话与翻译腔（如“唯一事实来源”“物化成员”“渲染投影”等）；确需使用英文技术术语时，用一句直白中文解释清楚。
- **按主题维护，禁止补丁式拼接**：修改功能时应更新对应章节并删除过时内容，不要把某次 PR 的实现细节硬塞进文档顶部或无关段落。
- **避免多处重复**：环境安装与三平台命令只在 `docs/Development.md` 维护一份，其他文档按需引用。
- **区分正式文档与过程记录**：正式文档只描述当前真实行为；过程记录、临时排查与实验输出放在被忽略的 `tmp/` 目录。

## 编码风格、多语言与提交

- **代码风格**：遵循所在模块已有风格，不格式化与当前任务无关的文件。主进程 TS 使用 4 空格缩进与分号；类及组件文件用 `PascalCase`，方法与工具函数用 `camelCase`；优先使用已配置的路径别名。
- **注释与日志**：新增注释使用中文，不修改已有英文注释；日志保持简洁并沿用现有 emoji 前缀。
- **多语言**：用户可见文案需同步更新 `locales/` 下的简中、台湾用词繁中和英语。
- **提交与 PR**：提交标题用简短中文，带小写前缀（`feat:`、`fix:`、`refactor:`、`docs:`、`chore:`），单次提交聚焦一件事。PR 需说明用户可见影响与验证方式；涉及 `native/`、打包配置或 preload 边界的改动必须明确标注。不要提交 `.venv/`、`node_modules/`、`target/`、构建产物或本机绝对路径配置。
