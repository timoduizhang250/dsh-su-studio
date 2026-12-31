# dsh-su-studio · SU 建模工作台 / SU Modeling Workbench

[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-blue.svg)](LICENSE)
[![CI](https://github.com/timoduizhang250/dsh-su-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/timoduizhang250/dsh-su-studio/actions/workflows/ci.yml)

借用开源建模器 **Hew**，让 AI 在 DSH 里建模，并交付可继续人工修改的 `.skp` 文件。<br>
**Build with AI inside DSH using the open-source Hew modeler, and deliver `.skp` files that stay editable by hand.**

`dsh-su-studio`（SU 建模工作台）把开源项目 Hew 的建模能力接入 DSH：AI 用 Hew 创建和修改实体模型，产出 `.skp` 和 `.hew`；你可以在 DSH 右侧栏直接查看三维模型、结构树和结构体检，验收后再到 SketchUp 或 Hew 里继续人工修改。它本质上是一个围绕 SketchUp 建模工作流的 DSH 插件，因此从 0.5.0 起由 `dsh-skp-viewer` 更名为 `dsh-su-studio`。

**English overview:** `dsh-su-studio` brings the open-source Hew solid modeler into DSH. AI creates and edits watertight models with Hew and delivers `.skp` plus `.hew`; you can review 3D models and structural reports in the DSH sidebar, then continue editing in SketchUp or Hew. It is a DSH plugin for the SketchUp modeling workflow, renamed from `dsh-skp-viewer` in 0.5.0.

插件不修改 Hew 本体，只负责把官方 Hew 随包带好，补齐查看、中文界面和更新体验；同时通过 [hew-component-delivery](skills/hew-component-delivery/SKILL.md) 建模交付规范约束 AI 的建模习惯——组件化组织、清晰命名、共享实例、显式材质/UV 和交付前结构检查——让 AI 生成的模型结构更规整，后续人工接手和修改更容易。

The plugin leaves Hew itself untouched, bundles the official Hew runtime, and adds file previews, a Chinese interface, and update management. It also publishes the [hew-component-delivery](skills/hew-component-delivery/SKILL.md) skill so AI-built models use clear names, shared components, real materials and UVs, and pre-delivery structural checks—making them easier to hand over and modify.

- 当前版本 / Current version：`0.8.0`
- `.skp` 查看器 / viewer：`openskp@1.11.0`（MIT，解析并构建场景/GLB）+ `three@0.180.0`（WebGL 渲染）；`.hew` 查看器 / viewer：随包分发的官方 Hew Viewer 1.5.2
- **Hew 由本插件随包分发 / Bundled Hew**：`vendor/hew/win-x64/` 是官方 Hew 1.5.2 Windows x64 的**未修改原版**运行文件（`hew.exe`、`hew-cli.exe` 与官方许可证）。插件不调用系统安装的 Hew，也不修改或重新打包 Hew；中文只通过运行时悬浮层覆盖界面文字。<br>
  `vendor/hew/win-x64/` contains the **unmodified official** Hew 1.5.2 Windows x64 runtime. The plugin neither calls a system-installed Hew nor modifies or repackages Hew; Chinese labels are applied at runtime by an overlay.
- 许可证 / License：**AGPL-3.0-only**，详见 [LICENSE](LICENSE) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

> 本包目前只内置 **Windows x64** 版 Hew。查看器本身可在 DSH Web 支持的平台使用；Hew 面板在非 Windows x64 上会明确提示不支持，不会回退去启动系统安装的 Hew。<br>
> The bundled Hew runtime currently supports **Windows x64 only**. The read-only viewers work wherever DSH Web runs; on other platforms the Hew panel reports that it is unsupported and will never fall back to a system-installed Hew.

## 和传统 AI 接 SketchUp 比，实测差在哪？

传统做法通常是通过 Ruby API 或插件，让 AI 驱动本机 SketchUp 建模。我们拿同一个样例 **Tidewatch Cottage** 做过同规格实测：同一份只读规格，两名独立子智能体使用同一个模型（`deepseek-v4.1-flash`，reasoning max），分别通过 Hew 官方 MCP 和 SketchUp Pro 2022 的 Ruby 桥接从零建模。计时包含思考、工具调用、返工、保存和验收，是 Agent 端到端耗时，不是纯内核跑分。

| 对比项 | 传统方案：AI 直接接 SketchUp | 本插件：Hew 建模 + `.skp` 交付 |
|---|---|---|
| 运行环境 | 依赖每台电脑各自的 SketchUp 版本、授权和插件环境 | 插件内置官方 Hew，AI 建模不依赖本机 SketchUp |
| 自动化与多实例 | SketchUp 桌面端不能多实例并行建模，自动化受桌面实例限制 | Hew 可多实例运行、并行建模，独立于 SketchUp 桌面实例，更适合 AI 自动化调用 |
| 自动化方式（同规格实测） | Ruby API 驱动独立 SketchUp 桌面 GUI 进程 | 官方 MCP；CLI 内嵌同一套 Rust 内核，可原生无头运行 |
| 首次保存（开工后） | 9 分 43.9 秒 | 9 分 16.0 秒 |
| 端到端总耗时 | 25 分 47.5 秒 | **14 分 32.9 秒** |
| F1–F12 功能验收 | 11/12；保存后的自动重开验收未通过 | **12/12 通过** |
| 模型调用 / 总 Token / Credits | 104 次 / 10,710,959 / 75.67 | 106 次 / 11,245,165 / 80.40 |

> 实测范围：Hew 1.5.2、SketchUp Pro 2022 22.0.316；双方均为纯色概念展示模型（无贴图、无重型渲染），两名子智能体各自独立完成。多实例行是运行机制对比，本次端到端实测为单任务，不包含多实例并发压测。完整口径与限制见 [docs/BENCHMARK.md](docs/BENCHMARK.md)。

这组实测里，Hew 的端到端用时是 SketchUp 的 **56.4%**，F1–F12 全部通过；SketchUp 的建模和保存都成功了，卡住的是保存后的自动重开验收，最终文件经 Hew 第三方读回仍是 22 个封闭实体、0 孔洞，不是建模失败或文件损坏。

但数据也要看全：两边首次保存只差 **27.9 秒**，主要耗时差在保存后的验收排障阶段（SketchUp 约 16 分钟），所以不能简单写成“Hew 建模快 44%”。成本上也不是一边倒：Hew 总 Token 多约 **5.0%**、输出 Token 多 **8.1%**、Credits 多 **6.25%**，不过非缓存输入反而少 **31.16%**。

更根本的差别在架构：Hew 的 CLI 默认在同一套 Rust 几何内核上无头运行，能直接返回结构化几何、健康计数和快照，更适合 AI 自己生成、读回、自检；SketchUp 的建模 API 在桌面 GUI 进程内，没有官方无头模式，本次每个 SU 任务都要单独起进程、端口和 profile，原装 `dsh-su` 插件只有一个 `host:port` 和共享数据目录，并不天然支持多实例。

**结论**：这组实测支持的是 Hew 更适合 **AI 端到端概念建模、快速迭代和无头生成**，不是“Hew 全面替代 SketchUp”。SketchUp 仍是更成熟的生产工具，复杂曲面、原生生态和最终交付更稳；Hew 还年轻，`.skp` 导出也不是无损往返。所以我们采用 **Hew 负责 AI 建模 → 交付 `.skp` → 在目标 SketchUp 版本打开复核并继续人工修改** 的路线，重要项目保留 `.hew` 母版。

## 建模交付规范（技能）

[`hew-component-delivery`](skills/hew-component-delivery/SKILL.md) 是配合 Hew 主线的建模与 `.skp` 交付规范，目标是让 AI 建出的模型“结构正确、习惯正确、人工愿意接手改”：

- **先规格后建模**：先写 `work/spec.md`（部件树、尺寸、共享关系、材质/贴图、验收计划），再动第一笔几何；
- **组件化**：顶层只留一个总成组件，同款部件共享叶子组件定义，定义与实例使用语义化命名，不留自动名或游离几何；
- **真实材质与显式 UV**：按规范使用真实贴图；木纹等方向性纹理逐面指定 UV，并用预览目视与导出回读确认；
- **交付前验收**：检查 Hew 源水密与组件结构，回读 `.skp` 做结构体检，核对贴图/UV、尺寸和材质，报告必须如实写明偏差与未验证项；
- **交付物**：`.skp`（`skp2020`）+ `.hew` 母版 + 预览图 + 验收报告 + 可重跑脚本。

使用方式：把 `skills/hew-component-delivery/` 复制到 DSH 的技能目录（例如 `%USERPROFILE%\.dsh\skills\`），在 AI 建模会话中调用该技能。技能只规定工作方法和验收标准，不修改 Hew 本体。

## 功能

### `.skp` / `.hew` 只读查看器

- **3D 预览**：真实透视相机，保留材质基础色与贴图；左键拖动旋转、右键拖动平移、滚轮朝指针所指的模型表面缩放（空处仍绕视图中心缩放）。朝指针缩放只改变远近，保持当前视角方向不转动，命中点稳定留在指针下，到达距离上下限时停止；「重置视角」重新适配模型。打开 `.skp` 默认收起下方详情面板，只显示 3D 视口与顶栏摘要；点「展开面板」可查看精度优先预览说明。
- **精度优先预览（默认）**：顶栏显示文件名、`精度优先` 与 `只读预览` 标记、材质/贴图数和生成耗时；摘要卡列出源文件大小与节点数、紧凑只读代理 GLB 大小与网格数、实例组数、全部三角面数与原始场景面数。后台导出保留全部三角面且不降面：顶点位置用每个网格资源统一的 `int16`、法线用 `int8` 量化，再以完整实例矩阵修正回原世界坐标；共享网格只为每个材质/网格资源保存一份顶点，每个放置实例保留完整 `float32` 4×4 世界矩阵，不分解成会丢失非均匀缩放或剪切形变的 TRS。嵌入贴图在不增大体积时转为 WebP（默认长边至多 2048 px、质量 82），因此代理不再逐字节无损，但与原始三角面数和纹理覆盖一致。展开面板可看到生成耗时、仅读说明和默认收起说明。
- **可选轻量代理**：设置 `DSH_SU_STUDIO_SKP_QUALITY=fast` 可显式改用有损预览。它按引用次数给重复实例分配三角面预算（≥1000、≥100、≥10、≥2 次分别至多 12、128、768、2048 面/材质网格），用 MeshOptimizer 化简并把嵌入贴图长边压到至多 384 px；只使用一次的几何不主动降面。快速预览同样走独立 Node 子进程与 GPU 实例化，但顶栏会显示 `轻量预览`，不应把它当作原始精度。
- **兼容回退的完整体检**：只有在后台预览服务不可用、且文件可由旧路径读取（不超过 128 MiB）时，才回退到浏览器内 Worker 快速预览。回退模式仍可显示结构树、完整统计、材质清单，并在点击 **「运行完整结构体检」** 后解析原始模型给出 8 项启发式检查；默认的宿主精度优先预览与快速预览都不提供完整结构体检和原始结构树。
- **`.hew` 原生预览**：`.hew` 文件按官方 Hew Viewer 1.5.2（WebAssembly + WebGL）只读渲染，支持旋转、平移、缩放与 X-ray；查看器脚本与 WASM 由插件本机提供，文件不上传。模型只读，不会回写。
- **读取方式（0.8 宿主预览）**：渲染进程只从 DSH 取 1 字节窗口来解析文件绝对路径与总大小，不再把整份 `.skp` 搬进浏览器。随后调用插件 host 的 `/skp-preview/prepare` 读取同一路径，由 host 在独立 Node 子进程里用 OpenSKP 解析，再流式导出只读代理 GLB；进度显示「生成中 / 载入中」与阶段百分比，取消预览会中止等待。首次打开会生成缓存，缓存命中时直接取代理 GLB；生成结果只写入插件缓存目录，不写源文件。
- **缓存与重复打开**：预览缓存在 `%USERPROFILE%\.dsh\cache\dsh-su-studio\skp-preview-v4\`，按 `precision` / `fast`、贴图上限、堆上限和管线版本分开；`DSH_SU_STUDIO_SKP_TEXTURE_MAX` 可覆盖贴图长边上限（1–8192 px）。源路径、大小、修改时间或管线版本变化会重新生成，旧 v3 预览不会混用。实测与结论见下方「已知限制」。
- **交互时的 SketchUp 风格线框反馈**：对放置三角面不少于 200 万的大模型，开始旋转、平移或滚轮缩放后，画布先显示密集线框代理，停止操作约 0.8 秒后自动恢复完整材质与贴图。代理把最多 400 万三角面的显示预算用于更多**完整实例**，每个显示的实例都保留原本连通的三角网格，不抽取或改写几何；如果每个候选网格各保留一份仍放不下，则不生成线框代理，交互时继续显示完整模型。线框仅是临时显示层，不改变紧凑只读代理 GLB、统计或源文件。
- **按需渲染与流畅交互**：3D 画布只在模型、相机、尺寸或控制阻尼实际变化时请求下一帧，停止拖动并等阻尼结束后不再持续占用渲染循环；大尺度模型用相对位移与旋转阈值结束亚像素阻尼。渲染场景使用 GPU 实例化，每个网格资源只上传一份几何，所有放置实例共用材质与贴图。
- **兼容回退**：宿主预览不可用或拿不到绝对路径时，若文件不超过 128 MiB，会退回由 `workspaceFiles.readBytes` 分页读原始字节到浏览器内 Worker 的旧路径（仍保留结构树与完整体检）；若文件更大，会明确提示后台预览服务不可用或生成失败，不会尝试整文件塞入渲染进程。
- **异常位移保护（仅预览）**：个别 SKP 的顶层分支带着明显过大的平移量（约 100 倍），直接框选全部几何会把整个模型缩成几个像素。查看器只在这个错位分支缩回 1% 后能重新贴近其余模型时自动校正它的预览位置，并在画布上明确提示；不满足条件的孤立分支只从取景框排除、不移动。所有操作只改内存中的渲染图，不改源文件；回退模式的完整结构体检仍以源模型为准。

只读预览不会保存、不会回写 `.skp`，也不提供编辑入口。

### 内置 Hew 管理

点击预览顶栏右侧的 **「Hew 中文」**，在 DSH 右侧栏打开管理面板：

- 查看内置 Hew 是否运行、版本、PID、中文叠加层是否生效、CDP 端口；内置 Hew 与词库不匹配或本机另有 Hew 运行时显示警告；
- **「中文叠加层（悬浮翻译）」**：关闭后内置 Hew 立即恢复英文，再次开启恢复中文；Hew 文件本身不变；
- **「重新应用中文叠加层」**：重新连接并注入/恢复中文；
- **「启动 Hew（中文）」**：由插件启动**自己随包携带的** Hew，自动打开回环调试端口并注入中文；
- **「关闭 Hew」**：只对插件内置 Hew 发送正常关闭请求（不带 `/F`）；若 Hew 有未保存修改，请在 Hew 窗口处理保存提示。不会关闭其他 Hew；
- **「检查更新」**：读取 Hew 官方更新清单并与插件内置版本比较；有新版本时显示更新说明与 **「下载更新」/「更新内置 Hew」**。

面板只管理内置 Hew 的启动、界面语言与更新，不改变 Hew 的建模功能、文件格式或内核。

### 左侧栏「SU 设置」（0.11.0 新增）

DSH 左侧栏新增 **SU 设置** 入口，不依赖打开模型或右侧栏的 Hew 标签页。页面把三项本机设置集中在一起：

- 设置页固定为纯白浅色外观：无论 DSH 使用浅色还是暗色主题，页面顶部、卡片和输入框都保持白底，不显示顶部渐变。
- **Hew 汉化**：开关内置 Hew 的中文叠加层；只翻译界面，不改模型和 Hew 程序文件。
- **Hew 官方更新**：检查、下载并安装内置 Hew 的官方更新，仍会校验官方签名。
- **Enscape 离线资源库**：填写或修改资源库目录，保存后立即按新目录重建索引；可一键填回当前生效目录。路径无效时不会替换当前可用索引。目录只在本机读取，插件不会改动原始素材库。

资源库目录的优先级是环境变量 `ENSCAPE_LIBRARY_ROOT`（只读覆盖）→ 已保存设置 → 默认 `E:\Enscape离线资源库`。保存的目录写入 `%LOCALAPPDATA%\dsh-skp-viewer\studio-settings.json`；索引缓存与缩略图仍在 `%USERPROFILE%\.dsh\enscape-proxy\`。

索引不是让 AI 猜图：插件逐个读取资产目录里的 JSON（名称、描述、标签、分类、内嵌缩略图及 `Outline` 低模轮廓），再解析主 glTF 的节点变换与访问器包围盒换算实际尺寸；这些可读信息写入本地 `index.json`，缩略图按需解码到 `previews/`。原始 glTF 的加密缓冲区和纹理不会被读取或解密。素材目录变化后会自动重建缓存；在设置里换目录会清空内存里的旧索引并重建。

### Hew 网页版编辑器（0.6.0 新增）

在 DSH 右侧栏的 `+` → **更多**中选择 **Hew 网页版**，即可在侧栏内直接运行完整的 Hew Web 编辑器（Hew 1.5.2 的 WebAssembly / WebGL 构建，界面为简体中文），不再另开独立窗口。原来的 **Hew 中文** 面板与内置桌面版仍然保留，两者互不影响。

- 插件 host 在 `127.0.0.1:49321–49330` 中选择第一个空闲端口，提供 `vendor/hew/web/` 下的静态资源；侧栏 iframe 加载前先通过受保护的 `/web-info` 路由取得本次地址。优先固定使用 `49321`，让浏览器按 origin 保存的本地状态尽量连续；端口被占用而回退时，旧 origin 下的浏览器内数据不会自动迁移。
- **打开 / 保存文件**：侧栏加载的不是根地址，而是同一 loopback 来源的 `/relay/__dsh_embed__`（位于 Hew Service Worker 的 network-only 名单，不会命中旧缓存）。本地服务只在这个入口的 `index.html` 中插入一个普通脚本：当页面处于跨源 iframe 时，移除 Chromium 拒绝给跨源 iframe 使用的 `showOpenFilePicker`、`showSaveFilePicker`、`showDirectoryPicker` 三个全局，让 Hew 自带的 `<input type=file>` 打开和 `<a download>` 保存回退生效。`vendor/hew/web/` 文件不被改写；独立打开的 Hew Web 与同源 iframe 仍使用原生文件系统选择器。
- 这是独立运行的 **Hew Web**，不接入 DSH 工作区文件接口，也不是 MCP 正在操作的 live 文档；打开、导入和保存文件由网页版自己的浏览器文件流程处理，不会自动写回工作区，也不是内置桌面版进程。
- 仅向本机回环地址提供静态页面；Hew 的建模计算在浏览器内完成，不上传模型。首次加载需要取约 39 MB 的前端与 WASM 资源，耗时取决于本机磁盘和 DSH 渲染进程缓存。

### 离线 Enscape 资源库代理（0.10.0 更新）

插件会为本机 **Enscape 离线资源库**建立只读目录，并提供五个可直接调用的 Agent 工具：

- `enscape_status`：查看资源库位置、缓存位置与索引统计（当前本机 3,095 个资产全部索引成功，均有缩略图、包围盒和可用的低模 `Outline`）。
- `enscape_search`：按名称、描述、标签和中文分类搜索，支持分页；返回 `assetId`、中文名称、分类、尺寸（宽×高×深，米）、缩略图本地路径，以及轮廓代理的顶点/三角面预算。
- `enscape_get_asset`：按 `assetId` 读取单项详情。
- `enscape_insert_proxy`：把所选资产以**低模轮廓代理**插入当前 Hew 文档（也可指定 `document`）。默认读取资产元数据里的 `Outline`，转成按真实米制尺寸、位置和旋转摆好的轻量 STL 再导入 Hew；它保留椅子、台灯、树丛等物体的大致外形和面片感，不再是单调的包围盒。多块轮廓会装进同一个组件实例；**只有最外层实例携带 `Enscape.Asset`**，因此导出后一个代理只对应一个可替换的资产定义，Enscape 不会把每块碎片各替换成一份完整高模。可用 `shape: "box"` 显式选择旧的包围盒代理；若某资产的轮廓缺失或损坏，会自动回退到方块并在结果中给出 `fallbackReason`。
- `enscape_export_skp`：把当前 Hew 文档导出为 `.skp`（`path` 必须是绝对路径，默认拒绝覆盖已有文件），并自动把代理外层实例的 `Enscape.Asset`（`Id`、`Source=REMOTE`）提升到组件定义。Enscape 读取的是定义属性，这正是让低模轮廓被在线高模替换的一步。返回值报告 `proxyDefinitionsPatched` 与每个被打补丁的定义；可由 AI 直接调用，也可在 DSH 工具面板中调用。

代理尺寸取自源 glTF 主场景包围盒，与 `Outline` 的米制坐标核对一致；代理默认以缩略图提取的代表色着色，可设位置、绕竖直轴旋转角度、缩放、外观模式和目标文档。结果带 `proxyObjectId` / `proxyObjectIds`（轮廓代理是一个 `ins_…` 实例）、`proxyKind`（`outline-hull` 或 `bounds-block`）、轮廓顶点/三角面数量与 Hew 导入报告；轮廓结果还带 `componentInstanceId`、`outlinePieceIds` 与 `outlinePiecesCreated`，并打上「Enscape代理」标签与 `enscape.proxy` / `enscape.asset` 来源属性。AI 可先用 `read_image` 打开搜索返回的 `previewPath` 看真实外观，再决定是否插入。插入后默认把 Hew 视口缩放到全部可见几何。

代理有三种外观：`color`（默认，干净的代表色）、`preview`（把缩略图包成材质，能看出大致配色，但图案会在代理上拉伸/重复，不代表真实 UV）和 `plain`（中性灰）。

- **它是轮廓代理，不是原始模型**：离线资源库的 `.gltf` 依赖加密的 `ENS_buffer` 扩展，Hew 1.5.2 无法直接导入；`Outline` 是随库附带的低模面片外壳，不等同于加密的源精细网格。本机 3,095 个资产都有该轮廓，但导入 Hew 后通常由一个闭合实体和若干开放面片组成（例如椅子为 76 顶点/108 三角面，导入 6 块，仅 1 块 watertight solid），可能保留背面感、开放边或重叠面，不适合布尔运算或作为最终精细模型交付。真实透明材质、精确 UV 和源高模面片仍未解密、未导入。
- **插入的撤销记录**：`box` 是一次 `hew.doc.transact`，可一步撤销；`outline` 需要先调用一次独立的 `hew.doc.import`，再在同一个事务里上色、建组并给最外层实例写标签与 Enscape 链接属性，因此在 Hew 中是两步撤销记录，Hew 也可能把导入记为 `Import N items`。如果导入成功但上色/建组事务失败，结果会报 `proxy_style_failed` 并带回已导入的对象 id，方便定位和清理。
- **缓存与来源**：默认读取 `E:\Enscape离线资源库`，只在 `%USERPROFILE%\.dsh\enscape-proxy\` 写入索引和缩略图缓存，不改动源资源库。可用环境变量 `ENSCAPE_LIBRARY_ROOT` 与 `ENSCAPE_PROXY_CACHE_DIR` 覆盖；资源库变化后调用工具会自动重建索引。首次建立索引需要几十秒，之后直接读缓存。
- **导出为 SKP 的两种方式**：Agent 用 `enscape_export_skp`（或 `library.exportSkp()`）可从当前 Hew 文档直接导出带 Enscape 链接的 SKP；需要离线预览/演示文件时，`node scripts/export-enscape-proxy-skp.mjs [输出目录]` 用随项目安装的 OpenSKP 写出器，把同一套低模轮廓椅子，以及「两方块 + 轮廓椅子」的 Hew 演示另存为 SketchUp 2021+ 可打开的 `.skp`。两者都是从代理几何派生的文件，不是 Enscape 原始模型；不会改变 Hew 文档或源资源库。该脚本依赖可选的 `sharp`（用于读取缩略图代表色），颜色也与 Hew 演示一致。

## 安装

### 使用发布包

1. 从 [GitHub Releases](https://github.com/timoduizhang250/dsh-su-studio/releases) 下载 `dsh-su-studio-<版本>.tgz`。
2. 在 DSH 的插件管理中安装该包并启用 `dsh-su-studio`（SU 建模工作台）；客户端 bundle 更新后刷新页面（`Ctrl+R`）即可。
3. 在 DSH 工作区中打开任意 `.skp` 或 `.hew` 文件：右侧文档预览会按扩展名路由到对应查看器。若安装了 `dsh-better-sidebar` 且由它接管文件打开，`.skp` 也会通过它公开的 `registerFileViewer` 进入同一个查看器（可选，不装不影响原生预览）。
4. 在预览顶栏点击 **「Hew 中文」**，从面板启动内置 Hew。

> 插件目录需对当前用户可写，内置 Hew 更新才会成功写入 `vendor/hew/win-x64/`。

### 让 DSH 自动在后台启动 Hew（Windows，可选）

如果希望开始建模时不用手动打开 Hew 窗口，可以让 DSH 的 Hew MCP 连接器在加载或重连时自动拉起它，并隐藏 Hew 主窗口：

1. 在源码目录运行安装脚本（需要 Windows 自带的 .NET Framework 4.x；脚本只写入当前用户的 `%USERPROFILE%\.dsh\hew-launcher\`，不会改动 Hew 或 DSH 的其他文件）：

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\hew-background-launcher\install.ps1
   ```

2. 在 DSH 的 MCP 连接器设置中把 Hew 连接（`custom-hew` / serverName `hew`）配置为：
   - command：插件的 `vendor\hew\win-x64\hew-cli.exe`
   - args：`mcp`、`--live`、`--launch`
   - env：`HEW_APP=%USERPROFILE%\.dsh\hew-launcher\hew-background.exe`

之后 DSH 启动（或重连 Hew 连接）时，如果本机还没有运行中的 Hew，`hew-cli --launch` 会调用该启动器；启动器启动插件自带的内置 Hew，并把它的主窗口隐藏。已有 Hew 实例时 `--launch` 直接复用现有实例，不会重复启动。`--launch` 是 DSH 连接器启动时触发，不是第一次调用建模工具时才触发；若 Hew 在会话中途被关闭并导致工具注销，请重连该连接器或重启 DSH。

后台实例是原版 Hew，不带中文叠加层的调试端口，也没有托盘图标；需要可见界面时，先结束这个隐藏的 `hew.exe`，再从插件面板点击「启动 Hew（中文）」。该脚本仅适用于 Windows，并依赖内置 Hew 的 Tauri 窗口类名 `Tauri Window`；上游若改动窗口结构，需要同步调整启动器源码。

### 从源码运行

要求 Node.js 20 或更新版本、npm；Windows x64 上使用 Hew 面板还需要 WebView2 Runtime（Windows 11 与多数 Windows 10 已自带）。

```powershell
npm ci
npm run build
npm test
npm pack --dry-run
```

开发时修改 `src/*` 后重新 `npm run build`；DSH 直接加载构建产物 `lib/client.js`，因此需要提交构建产物或重新打包。修改 `index.js` 或 `lib/hew-host.js` 后，在 DSH 插件管理中关闭再启用本插件（或重启 DSH）；仅客户端 bundle 更新时刷新页面即可。

从 `dsh-skp-viewer` 升级：插件包名改为 `dsh-su-studio`，安装目录可与旧版相同；原 `%LOCALAPPDATA%\dsh-skp-viewer` 状态目录与 `DSH_SKP_VIEWER_HOME` 继续兼容读取，新的环境变量是 `DSH_SU_STUDIO_HOME`。

## 中文叠加层的工作方式

- 内置 Hew 保持官方原版。插件以环境变量 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<port> --remote-allow-origins=*` 启动 `vendor/hew/win-x64/hew.exe`（端口在 `9333–9343` 中自动选择空闲端口，只绑定本机回环地址）。
- 通过 CDP 注入 `lib/hew-overlay.js`，对 Hew 的 WebView2 页面做界面文本的中文覆盖。运行时源码在 `src/hew-overlay-runtime.js`，自包含词库在 `i18n/hew/`，构建产物为 `lib/hew-overlay.js` 与 `lib/hew-overlay-meta.json`（当前标识 `1.5.2-zh-CN.1`，静态词条 2,419、动态模板 615 条 / 762 个变体）。
- 如果内置 Hew 已经在没有调试端口的情况下运行，面板会提示无法注入。请先在 Hew 中保存并正常退出，再从面板点击「启动 Hew（中文）」。
- 偏好状态保存在 `%LOCALAPPDATA%\dsh-skp-viewer\hew-state.json`（沿用旧目录以保留已有设置；可用环境变量 `DSH_SU_STUDIO_HOME` 或旧的 `DSH_SKP_VIEWER_HOME` 覆盖根目录）；下载的更新包在 `%LOCALAPPDATA%\dsh-skp-viewer\updates\`，校验安装成功后会删除。
- 因为启动的是未修改的官方可执行文件，它使用与官方 Hew 相同的用户配置目录；插件不会删除或改写这些配置。
- 叠加层只翻译界面文本，不改变 Hew 的文件内容、几何、材质、命令行为；关闭后立即恢复英文。

## 内置 Hew 的官方更新

- 更新清单地址：`https://github.com/hew3d/hew/releases/latest/download/latest.json`（Hew 官方 GitHub Releases）。
- **下载并校验**：只接受 `https://github.com/hew3d/hew/...` 的下载地址；清单必须带官方发布签名。插件用内置的 Hew 官方 Tauri updater 公钥（与上游 `tauri.conf.json` 一致，key id `7d1ab068250f57b7`）校验安装包：Blake2b-512 预哈希 + Ed25519（Minisign）。签名不匹配或缺失时拒绝安装并删除临时文件。
- **替换的是插件自带副本**：用内置的 7-Zip 从已验签的官方安装包中只提取 `hew.exe` 与 `hew-cli.exe`，核对提取后的版本与更新清单一致，再暂存并替换 `vendor/hew/win-x64/` 下的两个文件；替换失败会回滚旧文件。**不运行系统安装程序，不修改系统安装的 Hew，也不改用户数据。** 更新完成后，下次从面板启动即使用新版本。
- **前置条件**：更新前必须先通过面板关闭插件内置的 Hew；若本机有别的 Hew 在运行，插件不会操作它，但启动内置 Hew 时会提示冲突，需先正常退出那个 Hew。
- **词库匹配**：如果新 Hew 的版本与 `lib/hew-overlay-meta.json` 不一致，面板会提示「词库不匹配」，新版本新增/改动的文案可能暂时保持英文，直到插件重新生成并发布词库；不影响 Hew 启动与建模。
- **界面与验证范围**：当前官方最新版即 1.5.2，真实 DSH 面板中的「检查更新」会显示已是最新；下载 → 验签 → 解包 → 替换 → 回滚保护由 `scripts/e2e-update.mjs` 在临时副本中用官方 1.5.1 → 1.5.2 验证。尚未有比 1.5.2 更新的官方版本可供在真实界面点击升级，因此该界面分支仅由视觉回归覆盖。
- **安全边界**：开启叠加层期间，本机回环端口提供 CDP 调试入口，本机其他进程理论上可访问；请只在可信本机使用，不要把该端口转发到网络。详见 [SECURITY.md](SECURITY.md)。

## 结构体检项（启发式，不替代规范全文验收）

| id | 判定 | 说明 |
|---|---|---|
| `single-top-component` | 顶层仅 1 个实例且其定义为组件（非 Group）→ pass | 对应「单一顶层装配组件」；多个顶层实例或顶层为 Group → warn |
| `no-raw-groups` | 所有持久定义中没有 `isGroup` 的定义 → pass | 对应「不保留原始组」；列出原始组名 |
| `no-empty-definitions` | 无「无面、无边、无子实例」的定义 → pass | 空定义 |
| `no-unused-definitions` | 所有定义都能从根实例到达 → pass | 未使用定义 |
| `meaningful-names` | 无 `组“25”#1`、`Group 3`、`Definition 4` 等自动名 → pass | 自动命名定义计数 |
| `loose-root-geometry` | 根层没有未归入实例的游离面/边 → pass | 根层裸几何 |
| `shared-components` | 统计被放置 >1 次的定义 | 有共享 → pass；没有 → info（非错误） |
| `material-textures` | 统计带贴图材质数 | >0 → pass；=0 → info；**不能**据此判断砖/木/石是否按要求用了真实贴图 |

每个 warn 项会给出数量、示例名称与一句建议。检查器只报告事实，不修改模型。

**明确未自动检查**（需人工验收或后续增强）：几何水密/法线/重叠与穿插、定义内部子件是否应为组件、部件树语义是否合理、共享实例是否 UV/材质一致、材质命名是否符合规范、贴图文件是否真实可用与物理尺寸/平铺是否正确、UV 朝向、大面积砖木石是否必须真实贴图、场景/标签组织语义等。

## 已知限制

- `.skp` 解析能力取决于 OpenSKP（读取 SketchUp 2021+ 新格式与 classic 3–2020；当前测试样本为 SU 2022 原生、Hew 导出与 Hew 贴图小样）。损坏/加密/过旧特殊文件可能失败，界面会显示错误详情与重试。
- 只读查看与结构预检；不渲染场景页面切换、剖切、动态组件行为、尺寸标注、文字、线稿边线等 SU 专有表现；以 OpenSKP 导出的三角网格 + 材质贴图近似显示。
- 大文件与耗时：默认精度优先预览把 OpenSKP 解析、紧凑几何/贴图编码、实例矩阵写入与落盘放在独立 Node 子进程，不占用 DSH 渲染线程。**v3 历史基线**（2026-12-28，本机 Windows x64、NVIDIA RTX 5070 硬件 ANGLE Direct3D11、host harness 610×1080 画布，`2026.1223上饶龟峰.skp`，468,606,891 字节，约 446.9 MiB）：首次生成并落盘 **115.7 秒**，产物 **565,329,684 字节（约 539.1 MiB）**；缓存命中到场景就绪 7.93 / 8.06 / 7.53 秒，代理 GLB 传输 748 ms，浏览器 JS 堆约 1,660 MB；打开时详情面板收起、拖动旋转与朝指针缩放均可用，停手后无空转帧，控制台/页面错误为 0。以下为当前 **v4 紧凑预览**实测。
- **紧凑只读预览基准（2026-12-29，同一龟峰源文件、同一硬件与 610×1080 host harness）**：生产 Worker 冷缓存首次解析并生成 **82.4 秒**（子进程 elapsed 82,367 ms，含写盘；比原始精度完整导出的 v3 快约 28.8%），产物 **205,823,180 字节（196.29 MiB）**，比 v3 小 **63.6%**。178,769,641 个显示三角面全部保留，1,546 个实例组/网格、506 个材质、215 张贴图不变；几何从 236,829,388 字节降到 136,200,133 字节（**−42.5%**），贴图由 302,615,173 字节编码为 43,081,214 字节（**−85.8%**；188 张转为 WebP，27 张保留原编码）。带颜色化的 PNG 贴图直接在像素着色后一次编码为最终 WebP，跳过中间 PNG/Pure-JS 压缩，冷生成由 92.0 秒进一步降到 82.4 秒，输出的 GLB 与优化前 v4 缓存逐字节一致（SHA-256 `62c9247b4f9e6ca01ba36d81da37a67f38e1a460bb6663f193edd90904d731e6`）。缓存命中后，新版打包产物在真实 Chromium 中从页面导航到场景就绪 **4.20 秒**，代理传输 317 ms，浏览器 JS 堆已用 630 MB / 已分配 683 MB，控制台和页面错误均为 0；画面与 v3 基准截图一致，详情面板默认收起。首次生成时间、内存和体积与模型结构/贴图内容有关，其他机器未实测。
- **交互线框基准（v3 历史数据，2026-12-29，同一龟峰模型、RTX 5070 硬件 WebGL、610×945 画布）**：缓存命中到场景就绪 7.53 秒；590,914 个源放置实例中保留 7,018 个完整实例作为线框代理，共 3,638,406 三角面，仍低于 400 万面预算。0.8 秒配置下，滚轮缩放松手后 0.66 秒、拖拽旋转松手后 0.97 秒恢复完整模型；操作期间 `requestAnimationFrame` 间隔中位数 16.7 ms、95 分位 17.3 ms（约 60 fps），控制台和页面错误均为 0。该轮交互与帧间隔未在紧凑预览上重测，不代表所有显卡或所有模型。
- 预览内容以 OpenSKP 的实例化输出为准：它只保留三角网格、材质与贴图，不执行动态组件或场景页切换。2026-12-28 实测一个由 SketchUp 2026 保存的 34.9 MiB 模型，OpenSKP 1.11.0 只解析出三个顶层分支，模型几何中的第三栋木屋未出现在定义表里，另一个茅草屋顶分支的平移相对底座偏离约 10.6 米；这类缺件或非 100 倍量级的错位属于解析结果本身，查看器不会凭空补几何或猜测对齐，需在 SketchUp 中重新导出/修正源文件，或等待上游 OpenSKP 修复。
- 文件读取与内存上限：0.8 的宿主预览没有固定的 128 MiB 源文件上限。源 `.skp` 由插件 host 的 Node 子进程按真实路径读取，默认 `--max-old-space-size=12288`（可用 `DSH_SU_STUDIO_HEAP_MB` 调整），同时只运行一个生成任务；浏览器只接收只读代理 GLB。首次生成和载入大代理仍可能需要较多内存与时间：上述 446.9 MiB 模型的紧凑代理为 196.29 MiB，浏览器探针的 JS 堆已用 630 MB / 已分配 683 MB，仍建议 16 GB 以上内存和硬件 WebGL；软件渲染或内存紧张时会明显更慢甚至失败。磁盘空间不足、子进程内存不足或解析失败时会给出错误并保持源文件只读，不会部分覆盖源文件。只有回退到浏览器内解析的旧路径仍限制为 128 MiB；该模式下超过上限会明确报错，可继续用桌面版 SketchUp 或 Hew 打开源文件。
- 精度优先不是逐像素渲染器，也不是逐字节无损缓存：它保留 OpenSKP 给出的全部三角面和每个放置实例的完整世界矩阵；顶点位置以每网格资源统一的 `int16`、法线以 `int8` 量化，贴图按长边上限转为 WebP 或保留原编码（有损编码会带来微小精度变化），因此摘要显示保留全部三角面与完整贴图，而不是声称与源文件字节一致。OpenSKP 仍是以三角网格近似表达 SketchUp，不显示页面切换、剖切、动态组件或线稿；若源文件解析时已经缺件/错位，保留几何不会修复上游结果。显示三角面按实际放置累加，可与源场景面数不同；摘要中的“只读代理”是供浏览器显示的紧凑缓存，不是可编辑模型。
- 轻量预览是**显式选择**的更激进有损代理：设置 `DSH_SU_STUDIO_SKP_QUALITY=fast` 后，重复实例按引用次数降面，几何/贴图精度限制也会收紧；默认贴图长边最多 384 px，可用 `DSH_SU_STUDIO_SKP_TEXTURE_MAX` 与应用内贴合上限调整，可能减少细小几何细节、贴图清晰度或文字标注；只使用一次的几何不主动降面，顶栏显示 `轻量预览`。默认 `precision` 不化简网格，保留全部三角面，但使用上述量化和 WebP 来减小体积。
- 结构检查是启发式，不覆盖规范全部验收项；对导入的历史 SU 模型可能出现大量 Group/自动命名提醒，这是有意暴露事实，不是查看器错误。
- better-sidebar 适配已实现并通过构建产物契约测试与模拟容器视觉验证；若版本没有 `registerFileViewer` 或 `remote.workspaceFiles.readBytes` 行为不同，原生右侧栏预览仍可用。
- Hew 集成的实机验证范围是 **Windows x64 + WebView2 + 内置官方 Hew 1.5.2**；macOS/Linux 未打包 Hew、未实机验证。若 Hew 升级后其 WebView 内部 DOM/菜单结构大改，悬浮层词条可能需要重新适配（见 [docs/MAINTAINING.md](docs/MAINTAINING.md)）。
- 更新写入 `vendor/hew/win-x64/`，需要当前用户对插件目录有写权限；若插件安装位置只读，替换会失败并保留旧版运行文件，不会改去安装系统版。更新流程针对当前官方 Tauri 安装包布局（提取根目录 `hew.exe` / `hew-cli.exe`）；若上游未来改变打包结构或签名密钥，会在校验/解包/版本核对阶段安全失败，需要更新插件后再适配。
- 第三方组件及许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)；Hew 上游源码见 <https://github.com/hew3d/hew>。

## 架构

```text
DSH 文档预览（documentPreviews: extensions ['skp','hew'], loading 'renderer'）
        │  content = {kind:'renderer', revision, loaded, failed, reload}；正文自管加载状态
        ├─ .skp → RemoteSkpDocument（src/client.tsx）
│     用 resourceAddress 的会话/路径经 readBytes 取 1 字节窗口 → 拿 absolutePath 与总大小
│     POST /dsh-su-studio/skp-preview/prepare（按真实路径生成/复用缓存，显示阶段与进度）
        │     GET  /dsh-su-studio/skp-preview-file?key=…&quality=… → 只读代理 GLB（HostSkpPreviewView，默认收起详情）
│     宿主预览不可用且文件 ≤128 MiB：回退分页读原字节 → SkpBytesDocument（旧 Worker 路径）
        └─ .hew → HewDocumentBody（src/client.tsx）→ RemoteModelDocument 分页读字节
              动态 import 插件本机的官方模块（/dsh-su-studio/hew/viewer/hew-viewer.js）
              → HewBytesDocument 创建 Blob URL → <hew-viewer src=blob autoload view="fit" theme="auto"> 官方阅读器

better-sidebar 文件标签页（仅 .skp）─┐
  registerFileViewer({ exts:['skp'], fetchStrategy:'custom', load })
  load 用外层 ctx 的 workspaceFiles.readBytes（同样可由 1 字节窗口取得真实路径）→ customData
  → SkpFileViewerBody ───────────────┴─► 宿主只读预览；小文件可在服务不可用时回退 SkpBytesDocument

SkpPreviewService（lib/skp-preview-service.mjs，host 进程内调度）：
   ├─ 缓存 %USERPROFILE%\.dsh\cache\dsh-su-studio\skp-preview-v4\
   │    key = sha256(管线版本 + realpath + 大小 + 修改时间 + quality + 贴图上限/质量 + 堆上限)
   │    单任务队列；缓存文件需与 manifest 的字节数一致；源变化重新生成
   ├─ spawn node --max-old-space-size=<DSH_SU_STUDIO_HEAP_MB|12288> skp-preview-worker.mjs
   │    OpenSKP buildInstancedScene（不先生成完整中间 GLB）
   │    → exportScenePreview：
   │         precision（默认）：全部三角面；int16 位置 + int8 法线量化、WebP 贴图上限 2048 px/质量 82；
   │         按网格/材质资源合批，用 DSH_mesh_gpu_instancing 携带完整 float32 4×4 世界矩阵（不拆 TRS）
   │         fast（显式选择）：Meshopt 化简 + sharp 限长 384 px + 实例化代理 GLB
   │    → 临时文件校验后原子落盘 .glb + .json 缓存
   └─ status/prepare/file：同源路由只接受插件客户端头；file 只发缓存键对应的 GLB

SkpBytesDocument（旧浏览器内路径，作为兼容回退）：
   ├─ Worker('/dsh-su-studio/hew/skp-worker.js')（仅同源、随包分发）
   │  ├─ preview: buildInstancedScene({includeCurveSets:false}) → toInstancedGLB({textures:true})
   │  │  + analyzeSkpScene(...) → 实例化 GLB + 快速报告（GLB transferable）
   │  └─ analyze: 用户点击「运行完整结构体检」时在同一个文件副本上 parse()
   │     → analyzeSkpModel(...) → 完整报告；不重建 GLB
   ├─ 取消 / 切换文件 / 卸载：terminate 当前 Worker；Worker 不可用：回退主线程同等流程
   ├─ 结果：SkpModelView（结构树 / 统计卡 / 体检 / 材质）
   └─ Viewer3D: three GLTFLoader.parse(glb) → WebGLRenderer canvas
       轨道控制按需渲染：静止/阻尼结束后不请求下一帧，移动后再 invalidate；
        HostSkpPreviewView 按 GLTFLoader 约定把列主序矩阵交给 Three，并用完整矩阵还原量化几何的世界坐标

Hew 管理面板（HewPanel，src/client.tsx）
   ├─ fetch /dsh-su-studio/hew/status（同源 + x-dsh-su-studio:1）
   └─ POST /dsh-su-studio/hew/action
         { action: 'status' | 'launch' | 'close' | 'set-overlay' | 'check-update'
                   | 'download-update' | 'install-update' }
         ▼
index.js host（inject: ['webServer']）──► lib/hew-host.js（createHewService）
   ├─ 同源静态路由 /dsh-su-studio/hew/viewer/* ──► vendor/hew/viewer/{hew-viewer.js, hew-viewer.wasm}
   ├─ 只解析插件自带 vendor/hew/win-x64（不回退系统 Hew），读版本；只统计/关闭与自带 exe 路径一致的内置 Hew 进程
   ├─ 以 WebView2 远程调试端口启动/连接内置 Hew（9333–9343 回环端口）
   ├─ CDP 注入/开关 lib/hew-overlay.js，状态写入 %LOCALAPPDATA%\dsh-skp-viewer\hew-state.json
   ├─ 读取官方 GitHub latest.json → semver 比较 → 下载官方安装包到 updates/ → Minisign 验签
   └─ 内置 7z 提取 hew.exe / hew-cli.exe → 核对版本 → 暂存替换 vendor（失败回滚）；不运行安装器
```

- `index.js` 为 host 入口：`inject: ['webServer']`，注册同源 `/dsh-su-studio/hew/status`、`/action`、`/viewer/` 静态资源路由（只允许白名单内的 `hew-viewer.js` / `hew-viewer.wasm`）、`/dsh-su-studio/web-info`，以及 SKP 预览的 `/skp-preview/status`、`/skp-preview/prepare`、`/skp-preview-file` 和回退 Worker 静态资源。后者的 `url` / `embedUrl` 指向 `lib/hew-web-server.js` 在独立 loopback origin 提供的 Hew 根页面与 `/relay/__dsh_embed__` 嵌入页。API 请求必须带 `x-dsh-su-studio: 1` 头，`/action` 仅接受 `application/json` 的 POST。路由与预览服务用 `ctx.effect` 管理释放。
- `package.json` 的 `dsh.bundle.patch` 指向 `cordis.patch.yml`（插入 host 行 id `su-studio`、name `dsh-su-studio`）；`dsh.client.platform: "web"` + `exports["./client"]` 让 DSH 的 client module carrier 加载 `lib/client.js`。
- 客户端 `apply(ctx)` 用 `ctx.locale.register`、`ctx.documentPreviews.register`、`ctx.slots.register({ name: 'sidebar.right.tab.document', key: 'dsh-su-studio', locale })` 注册；再用 Cordis 可选注入 `ctx.inject(['betterSidebar'], …)` 调用 `betterSidebar.registerFileViewer` 注册 `.skp` 文件查看器（`id: 'dsh-su-studio:file'`，`priority: 100`，`fetchStrategy: 'custom'`）。better-sidebar 不存在时自动跳过，不影响原生预览；全部通过 `ctx.effect` 管理释放。不修改 better-sidebar 本体。
- 两种 `.skp` 入口复用同一套宿主只读预览：better-sidebar 的 `load(path, scope, signal)` 通过外层 `ctx` 的 `workspaceFiles.readBytes` 取极小的路径窗口得到真实绝对路径，不把模型字节放进 `customData`；`SkpFileViewerBody` 在 better-sidebar 的 flex 列中通过 `.skp-root.is-embedded` 填满容器。宿主预览服务不可用且旧路径可读的小文件，才回退到旧的 `SkpBytesDocument`。
- `.hew` 预览不把整文件塞进 DOM：查看器先把字节当作 Blob，再把 Blob URL 交给官方 `hew-viewer` 自定义元素。加载失败时显示插件的错误面板（含错误详情、重试与文件大小），模型渲染中的错误则由官方查看器自带的「Try again」处理。官方查看器的界面文案只有英文与德文，外层加载/错误说明使用插件的中文界面。
- 渲染使用 `three` 的 `WebGLRenderer`、`GLTFLoader`、`OrbitControls`；打包时 `react` 外置为宿主模块，其余内联进单文件 bundle。
- 样式全部加 `.skp-` / `.hew-` 前缀作用域，使用 DSH 主题变量（`--dsh-*` 等）并提供浅色/深色回退；窄至 520 px 仍可用。`.skp-viewer.is-expanded` 在默认收起详情时让 3D 视口占满剩余高度，展开详情后视口缩到约 56%。
- `install-update` 是当前动作名；`run-installer` 仅作为旧客户端的兼容别名保留，行为同样是「替换插件内置副本」，不会启动安装程序。

## 开发与测试

```powershell
npm ci
npm run build                  # 构建 lib/client.js、lib/skp-worker.js 与宿主只读预览导出模块
npm test                       # 分析器 + Worker 协议 + 轻量预览导出/服务 + 构建产物契约 + Hew host/验签测试
npm run harness:build          # 独立浏览器 harness（加载真实 lib/client.js）
node test/serve-harness.mjs    # 终端 A，默认 http://127.0.0.1:48231
npm run test:visual            # 终端 B，需要本机 Chrome/Chromium/Edge
```

- 自动测试覆盖：自动命名识别、Hew benchmark、SketchUp 原生 benchmark、合成合规模型、SKP Worker 的快速预览/GLB transfer/完整报告消息协议、快速代理的实例预算化简/贴图限长/实例保留、紧凑精度预览保留全部面且量化后世界矩阵残差 ≤ 预算、几何/贴图更小且 WebP 可解码、颜色化 PNG 直接着色到 WebP 且材质因子归一化、原始精度导出与完整矩阵扩展往返、宿主预览服务按 quality 隔离的缓存命中/源变更失效/排队/错误与进度、构建产物原生预览注册契约、better-sidebar 外层上下文加载适配、Hew 网页版侧栏注册与 `/web-info` 路径/端口回退、嵌入页 SHIM 注入与不缓存静态响应、Minisign 验签/篡改拒绝、内置 Hew 状态与词库匹配、缺失 vendor 时不回退系统 Hew、场景取景/实例合批/相机裁剪面与朝向不变的锚定缩放、交互线框的完整实例抽稀与颜色/矩阵隔离、Enscape 资源库包围盒/索引/缩略图缓存/排行、低模 `Outline` 解码与 Z-up STL 变换、轮廓导入与缺失时回退方块、代理样式/清理事务、四个 Agent 工具的注册/转发/错误处理等。仓库随附 `test/fixtures/` 中的小体积公开样本。当前 `npm test` 为 60 项：59 pass、1 skip（可选的官方安装包验签）、0 fail。
- 视觉 harness 用 `playwright-core` + headless Chrome/Chromium/Edge（SwiftShader 软件 WebGL）对真实构建产物跑 21 个场景并截图，结果默认写入 `test/.output/visual/`（已 gitignore）。
- 词库更新：`node scripts/build-hew-overlay.mjs`；调试端口探测：`node scripts/cdp-probe.mjs`；真实更新链路：`node scripts/e2e-update.mjs [官方 Hew 1.5.1 安装包]`（安装包不随仓库分发）。
- 可配置环境变量：`DSH_SU_STUDIO_NODE`（宿主预览子进程 Node 可执行文件）、`DSH_SU_STUDIO_HEAP_MB`（默认 12288）、`DSH_SU_STUDIO_SKP_QUALITY`（默认 `precision`；仅显式写 `fast` 时启用更激进的轻量代理）、`DSH_SU_STUDIO_SKP_TEXTURE_MAX`（默认 `precision` 2048 px / `fast` 384 px，范围 1–8192）、`ENSCAPE_LIBRARY_ROOT`（默认 `E:\Enscape离线资源库`）、`ENSCAPE_PROXY_CACHE_DIR`（默认 `%USERPROFILE%\.dsh\enscape-proxy`）、`CHROME_PATH`、`SKP_HARNESS_URL`、`SKP_HARNESS_PORT`、`SKP_VISUAL_OUT_DIR`、`SKP_VIEWER_BENCH_DIR`、`HEW_152_INSTALLER`、`HEW_OLD_INSTALLER`、`HEW_E2E_OUTPUT`。宿主预览缓存目录默认 `%USERPROFILE%\.dsh\cache\dsh-su-studio\skp-preview-v4\`。详见 [docs/MAINTAINING.md](docs/MAINTAINING.md)。

## 目录

```text
dsh-su-studio/（本地源码目录名可为任意名称；插件包名与 host id 为 dsh-su-studio）
  index.js                     host 入口：注册 /dsh-su-studio/hew/status、/action 与 /viewer/、/skp-worker.js 静态资源
  cordis.patch.yml             bundle patch（host 行）
  package.json                 DSH bundle / client / exports / files 声明（含 vendor 清单）
  build.mjs                    esbuild 打包 + ModuleLoader 包装
  src/client.tsx               查看器 React 组件、HewPanel、three 渲染、DSH 注册
  src/analyze.js               SKP 结构/材质/体检分析器（纯函数）
  src/skp-worker.js            SKP 后台 Worker 入口（OpenSKP 实例化预览、快速/完整报告）
  src/preview-scene.js         预览场景的异常位移保护、取景框过滤与不透明实例合批
  src/styles.ts                作用域 CSS 与主题变量回退
  src/hew-overlay-runtime.js   浮层运行时源（构建进 lib/hew-overlay.js）
  lib/client.js                构建产物（DSH 加载用）
  lib/skp-worker.js            构建产物（独立 Worker 脚本，随包分发）
  lib/skp-preview-service.mjs  宿主只读预览：quality 选择、队列、v4 缓存、素材/几何统计、子进程、状态接口
  lib/skp-preview-worker.mjs   子进程入口：OpenSKP 直接构建实例场景并导出紧凑 GLB；默认保留全部面
  lib/skp-preview-export.mjs   只读代理导出：int16/int8 量化、WebP 贴图、全矩阵实例化；fast 才降面
  test/host-harness.{html,tsx} 与 test/host-preview-probe.mjs 真实 host + 浏览器硬件 WebGL 验收探针
  lib/hew-host.js              Hew 服务：内置启动/关闭、CDP 注入、验签更新/解包替换
  lib/hew-web-server.js        本机静态服务：Hew 网页版资源、嵌入页兼容脚本、首个空闲端口、安全路径解析
  lib/enscape-library.mjs      Enscape 离线资源库：索引、包围盒、缩略图缓存、搜索、Outline 轮廓代理与方块回退
  lib/enscape-tools.mjs        四个 Agent 工具：status / search / get / insert_proxy
  lib/hew-overlay.js           已构建的中文悬浮层运行时（含词条）
  lib/hew-overlay-meta.json    悬浮层版本与词条统计
  i18n/hew/{en,zh-CN}/         Hew 1.5.2 界面词条与简体中文翻译（AGPL-3.0-only）
  vendor/hew/win-x64/          官方 Hew 1.5.2 未修改运行文件 + 许可证
  vendor/hew/viewer/           官方 Hew Viewer 1.5.2（hew-viewer.js / .wasm / 许可证与第三方声明）
  vendor/hew/web/              Hew 1.5.2 完整 Web 编辑器构建（WASM / 示例 / PWA / 许可证）
  vendor/7zip/                 内置 7-Zip 解包器 + 许可证（仅用于提取官方安装包）
  licenses/                    随客户端 bundle 分发的第三方许可证全文
  scripts/build-hew-overlay.mjs  从词库生成悬浮层与元数据
  scripts/cdp-probe.mjs        Hew CDP 探测脚本
  scripts/e2e-update.mjs       临时副本真实更新链路测试（1.5.1 → 1.5.2）
  locale/{zh,en}.json          插件标题与只读标签
  icon.svg                     插件图标
  test/                        分析器、构建产物契约、Hew host、harness 与 fixtures
  docs/MAINTAINING.md          词库、测试环境变量与发布维护指南
  docs/BENCHMARK.md            同规格实测说明（Hew 1.5.2 vs SketchUp Pro 2022）
  skills/hew-component-delivery/  组件化建模与 .skp 交付规范技能
  .github/workflows/ci.yml     Windows CI：测试 + harness 构建 + 打包检查
  CHANGELOG.md                 版本变更记录
  CONTRIBUTING.md              贡献指南
  SECURITY.md                  安全策略与报告渠道
  THIRD_PARTY_NOTICES.md       第三方组件与许可证说明
  LICENSE                      GNU AGPL v3.0
```

## 贡献与许可

欢迎提交 Issue 与 Pull Request；开始前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。安全问题请按 [SECURITY.md](SECURITY.md) 私下报告，不要先创建公开 Issue。

本项目以 **AGPL-3.0-only** 发布。你可以依许可证使用、修改和分发；若你分发修改版或通过网络向用户提供修改版，需按 AGPL 履行对应源码提供义务。内置 Hew 1.5.2 为其作者的作品，按 AGPL-3.0-only（及适用的 Hew Plugin API Exception）分发，源码见 <https://github.com/hew3d/hew>；其他第三方组件见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
