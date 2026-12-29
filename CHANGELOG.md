# Changelog

本项目遵循语义化版本；日期为发布/修订日期。

## 0.8.0 — 2026-12-28

### Added

- **精度优先的只读预览（新默认）**：宿主 Worker 默认走 `precision`，不再对共享实例降面、不缩放或重编码嵌入贴图。以 `DSH_mesh_gpu_instancing` 自定义扩展把共享网格存一份，每个放置实例携带完整 `float32` 4×4 世界矩阵（glTF 列主序，原样保留非均匀缩放与剪切，不经过 TRS 分解）。导出改为流式生成访问器；旧的 `EXT_mesh_gpu_instancing`/TRS 和 MeshOptimizer/sharp 有损路径只在显式设置 `DSH_SU_STUDIO_SKP_QUALITY=fast` 时启用。
- **全矩阵 GPU 实例化渲染**：客户端识别 `DSH_mesh_gpu_instancing` 的 `MATRIX` 属性，以 `InstancedMesh` 一次上传共享几何，逐实例传入完整变换矩阵；缺少扩展的正常 glTF 继续走 Three 自带加载器。短生命周期节点也会被实例化，避免丢失单次放置的几何。
- **交互时的 SketchUp 风格线框预览**：放置三角面不少于 200 万的大模型在旋转、平移或滚轮缩放时先显示线框，停止操作约 0.8 秒后恢复完整材质与贴图。线框代理最多显示 400 万面，只抽稀**完整实例**，每个显示的实例保留原本连通的几何；若各保留一份仍超过预算，则退回显示完整模型。该代理不是对源模型或无损缓存降面。滚轮缩放与拖拽旋转的实测恢复约 0.66 / 0.97 秒，交互期间约 60 fps。
- **可验证的精度测试**：新增对非 TRS（剪切/非均匀缩放）矩阵的导出/回读断言，校验 `transformResidual ≤ 1e-5`、源/代理三角面相等、原始贴图字节保留、快速/精度模式缓存隔离。`npm test` 当前为 39 项：38 pass、1 skip（可选官方安装包验签）、0 fail。

### Changed

- **交互线框实现精简**：删除单三角形采样回退，`createInteractionPreview` 只在完整实例放得进预算时构建代理；预算和启用阈值收回预览模块维护，`src/client.tsx` 只保留交互时序配置。自动恢复等待由 1.2 秒改为 0.8 秒。
- **界面术语**：默认模式的顶栏保持 `精度优先` / `只读预览`；摘要卡把“轻量预览”改称“只读代理”，顶部进度与摘要标题改用中性的“只读预览”措辞；仅 `fast` 模式继续标记 `轻量预览`。打开 `.skp` 仍默认收起详情面板，只显示 3D 视口与顶栏摘要。
- **预览缓存升级到 v3**：`%USERPROFILE%\.dsh\cache\dsh-su-studio\skp-preview-v3\`，缓存键包含 `quality`、贴图上限、堆上限、路径/大小/修改时间与管线版本。0.7 的 `skp-preview-v1` 缓存不会被读取或迁移，可直接删除。
- **文档与测试探针**：README、维护指南和变更记录补充 0.8 默认精度、矩阵格式、显式 fast 模式、v3 缓存与真实大模型测量；开发探针继续用真实 Worker + 硬件 WebGL 做验收。

### Fixed

- **滚轮缩放不再改变视角方向**：上一版把轨道中心直接改成鼠标命中点，相机会被重新朝向，连续缩放时视角发生转向。现改为绕命中点等比例缩放相机位置和轨道中心：保持相机到目标的视线方向不变，命中点留在指针下，相机只趋近锚点而不会穿过它；到达最近/最远距离时正确夹紧。大模型的空处仍使用 OrbitControls 的普通缩放。新增 `anchoredZoomPose` 与 `viewerWheelZoomFactor` 单测；RTX 5070 硬件 WebGL 探针在真实龟峰模型上连续放大 12 格再缩小 4 格，相机朝向累计仅变化约 0.008°（浮点误差），锚点 NDC 漂移小于 0.00002，缩放前后方向正确。

### Notes

- **446.9 MiB 真实模型测量**：`2026.1223上饶龟峰.skp`（468,606,891 字节，`2026-12-28` 本机 Windows x64、RTX 5070 硬件 ANGLE/D3D11、610×945 画布）的生产 Worker 首次生成并落盘 **115.7 秒**，精度代理 **565,329,684 字节（539.14 MiB）**；缓存命中后页面导航到场景就绪两次为 **7.93 / 8.06 秒**（最近一次 GLB 传输 748 ms），浏览器 JS 堆约 **1,660 MB**。输出保留 **2,702,151** 个唯一三角面、**1546** 个实例组（**475,858** 个源节点合并为 **1547** 个节点）、**178,769,641** 个放置三角面、**506** 个材质、**215** 张原始贴图（**301,859,014** 字节），矩阵残差最大 **5.95e-8**。拖动可旋转，停手后无空转帧，探针控制台/页面错误为 0。
- **交互线框测量（2026-12-29）**：同一龟峰模型缓存命中 ready 7.53 秒；590,914 个源放置实例中保留 7,018 个完整实例、3,638,406 个三角面作为线框显示代理。0.8 秒配置下，滚轮缩放与拖拽旋转松手后分别约 0.66 / 0.97 秒恢复，交互期间 rAF 间隔中位 16.7 ms、95 分位 17.3 ms（约 60 fps）；仅为本机硬件实测。
- 精度优先代理可能比源 `.skp` 更大，且需较多内存（上述模型浏览器堆约 1.66 GB）；这是保留全部几何/贴图字节的代价。软件 WebGL 或内存不足时会明显更慢甚至失败。该结果不修复 OpenSKP 1.11.0 上游已知的缺件/错位，也不等同于完整 SketchUp 视觉表现。

## 0.7.0 — 2026-12-28

### Added

- **SKP 宿主侧轻量预览管线**：新增 `lib/skp-preview-export.mjs`、`lib/skp-preview-worker.mjs` 与 `lib/skp-preview-service.mjs`。查看器不再通过 DSH 把原 `.skp` 整文件读入渲染进程；侧栏只绑定文件路径，由插件 host 在独立 Node 子进程中用 OpenSKP 1.11.0 解析、构建实例化 GLB，再生成约原文件四分之一的只读代理 GLB 交给浏览器（实测 `2026.1223上饶龟峰.skp`：源文件 468,606,891 字节，代理 112,333,868 字节）。子进程默认堆上限 12 GiB，可用 `DSH_SU_STUDIO_HEAP_MB` 调整，可用 `DSH_SU_STUDIO_NODE` 指定 Node 可执行文件。
- **重复实例预算化简**：按网格被引用的次数分配三角面预算（≥1000 次、≥100 次、≥10 次、≥2 次分别至多 12、128、768、2048 面/材质网格），使用 MeshOptimizer 化简并保留实例；只使用一次的几何不主动降面。嵌入贴图长边缩至至多 384 px。该化简只写预览缓存，不修改源 `.skp` 和原始无损 GLB。实测龟峰模型渲染面数从 178,769,641 降到 14,105,396，约 107 MiB 的代理文件在新宿主机上直接载入约 5.5 秒（首次生成并落盘约 96 秒）。
- **预览缓存与进度**：预览产物写入 `%USERPROFILE%\.dsh\cache\dsh-su-studio\skp-preview-v1\`，缓存键由真实路径、文件大小、修改时间、贴图上限、堆上限与管线版本共同决定；源文件变化会自动重建。查看器显示生成/载入阶段与进度，同一时刻只运行一个构建任务，其余请求排队；取消、切换文件或重试不会留下半成品。
- **默认收起详情面板**：打开 `.skp` 只显示 3D 视口和顶栏摘要，详情/统计/结构体检点右上角「展开面板」按需打开；更窄的侧栏也能立即看到模型。

### Changed

- **`.skp` 入口统一走宿主预览**：DSH 原生文档预览与 better-sidebar 的 `load()` 都只回传文件路径标识，由同一套预览缓存服务读源文件；修复 better-sidebar 分支误用可选注入的上下文导致 `readBytes 不可用` 的问题。旧的浏览器内 Worker/实例化路径保留为兼容回退，`MAX_INLINE_SKP_BYTES` 的安全上限不再约束宿主预览。
- **查看器空闲停帧**：3D 画布只在模型、相机、尺寸或控制阻尼实际变化时请求下一帧，鼠标松开并停止后不再持续占用渲染循环；大尺度模型上用相对位移与旋转阈值结束亚像素阻尼。
- **朝指针缩放**：滚轮命中模型表面时固定命中点为缩放中心，空处或界面边距仍绕当前视图中心缩放；重复滚轮复用锚点，不用旧指针射线追同一命中点，靠近后再退回也不会改变中心。默认仍收起详情面板。

### Fixed

- **预览定位修复**：个别模型解析后一个顶层分支的平移量约放大 100 倍，自动取景会把全部模型缩成几个像素。仅在缩回 1% 后能紧贴其余分支时校正该分支的预览位置并提示；无法确认的孤立分支只排除出取景框。源文件、完整结构与统计口径不变。
- **better-sidebar 文件打开**：使用外层插件 `ctx` 调用 `workspaceFiles.readBytes`，不再从仅包含 `betterSidebar` 的注入作用域取 `remote`；回归测试移除掩盖此问题的 mock，并新增真实注册描述符的加载路径。

### Notes

- 轻量预览是显示代理：会按预算减少细小曲面并压缩贴图，可能省略部分细节、贴图清晰度或文本标注；它是只读预览，源文件不被上传、写入或修改，不能当作编辑或交付母版。完整结构体检仍按需对源模型解析。
- 首次生成需要足够的磁盘与内存；缓存命中后不再解析原文件。真实 468.6 MB 龟峰模型在 better-sidebar harness 与 NVIDIA RTX 5070 硬件 WebGL 下验证：首次生成 96.0 秒，缓存后首帧约 5.5 秒，默认收起详情；拖动可旋转，停手约 4 秒后无空转帧。
- 解析几何仍以 OpenSKP 1.11.0 的实例化输出为准。实测一个 SketchUp 2026 保存的 34.9 MiB 模型缺第三栋木屋全部几何、茅草屋顶与底座相差约 10.6 米，属于上游输出缺件/错位；查看器不会补造几何，需修正源文件或等待上游修复。

## 0.6.0 — 2026-12-28

### Added

- **侧栏内嵌 Hew 网页版编辑器**：右侧栏标签页新增「Hew 网页版 / Hew Web」（与原「Hew 中文」桌面管理面板并存）。在 `+` → 更多中选择它后，插件在 DSH 右侧栏用全高 iframe 加载完整 Hew 1.5.2 Web 编辑器，界面为简体中文。
- **独立静态资源服务**：新增 `lib/hew-web-server.js`，把 `vendor/hew/web/` 下的页面、脚本、WASM、字体、示例与 PWA 文件仅绑定到 `127.0.0.1` 的 `49321–49330` 首个空闲端口，并处理 MIME、缓存头与目录穿越防护。受自定义请求头保护的 `/dsh-su-studio/web-info` 路由只用于让客户端取得实际加载地址，不代理建模数据。
- **嵌入页文件选择兼容**：内嵌页改由 Hew 同源的 `/relay/__dsh_embed__` 加载（在该 Service Worker 的 network-only 路径上，因此不受缓存影响）；本地服务只为这个路径的 `index.html` 注入一小段普通脚本，在跨源 iframe 中移除 `showOpenFilePicker` / `showSaveFilePicker` / `showDirectoryPicker` 三个全局，让 Hew 自带的 `<input type=file>` 打开与 `<a download>` 保存回退生效。`vendor/hew/web/` 文件保持原样，独立打开的 Hew 与同源内嵌页不受影响。
- **测试**：新增 `test/hew-web-server.test.mjs`（静态服务、路径穿越、端口回退、关闭释放、嵌入页 shim 注入与不缓存），并扩展 `test/bundle.test.mjs` 校验双标签页、中文/英文标题与组件注册。
- **验证**：在真实 DSH Desktop（Windows 2560×1392）中从右侧栏打开「Hew 网页版」，Hew WebAssembly 应用加载并显示简体中文欢迎页；点击欢迎页的「打开文件…」会弹出 Windows 原生「打开」文件选择器，取消后仍停留在可操作的 Hew 编辑器。另用 Chrome 无头浏览器按真实 DSH 的跨源 iframe 方式（外层 HTTP 页面 + `/relay/__dsh_embed__`）验证：点「打开文件…」触发文件选择并载入 `samples/wall-clock.hew`，浏览器不再抛 File System Access 的跨源 `SecurityError`，编辑器显示文件名与「已保存」。真实 DSH 内的建模、文件保存与下载后的文件内容尚未逐项验证。

### Notes

- `vendor/hew/web/` 取自本地上游 Hew v1.5.2 工作副本的 `app/dist`（含该工作树的简体中文界面改动），并非经官方 Release 资产哈希核对的原版二进制；分发时保留 Hew 的 AGPL-3.0 许可证文本，详见 `THIRD_PARTY_NOTICES.md`。
- 侧栏嵌入的是独立 Web 编辑器，不自动连接 DSH 工作区文件接口或 MCP 的 live 文档；桌面内置 Hew 与 `.skp` / `.hew` 只读预览保持原样。
- 嵌入页的跨源文件选择兼容只在本地服务返回的嵌入页面里运行，不改写或重新打包 `vendor/hew/web/`；Hew 创建/保存是否成功最终仍取决于浏览器下载或文件选择器的行为。
## 0.5.1 — 2026-12-23

### Added

- **Windows 可选静默后台启动**：新增 `scripts/hew-background-launcher/`。`install.ps1` 使用系统自带的 .NET Framework C# 编译器生成本地启动器，启动插件内置的 Hew 后隐藏其 `Tauri Window` 主窗口；配合 DSH Hew MCP 连接器的 `mcp --live --launch` 与 `HEW_APP` 指向该启动器，DSH 加载/重连 Hew 连接时若没有运行中的实例，会在后台自动拉起 Hew，已有实例则直接复用，不再弹窗，也不影响 `hew-cli ... --live` 连接。README 已补充配置步骤与限制。

## 0.5.0 — 2026-12-21

### Changed

- **更名重新定位为 SU 建模工作台**：插件包名、host id、client bundle 导出的 `name`、`id` 与路由前缀全部由 `dsh-skp-viewer` 改为 `dsh-su-studio`；中文显示名为「SU 建模工作台」，文档预览标题为「SU 模型预览」。插件本质上是围绕 SketchUp 建模工作流的建模工具，不再只以 SKP 查看器命名。
- **升级兼容**：继续读取旧环境变量 `DSH_SKP_VIEWER_HOME` 与旧状态目录 `%LOCALAPPDATA%\dsh-skp-viewer`，新增 `DSH_SU_STUDIO_HOME` 作为首选覆盖；已有中文浮层偏好与更新缓存无需迁移。GitHub 仓库、包名与显示名同步改为 `dsh-su-studio`（旧仓库地址由 GitHub 自动跳转）；本机已有安装目录与状态目录无需迁移。
- **查看器标题与界面文案**：`viewer.title` 改为「SU 模型预览 / SU Model Preview」；标题、错误提示与 README 说明覆盖 `.skp` 与 `.hew` 两种只读预览。
- **加快 `.skp` 打开速度**：首次打开跳过重复的原始模型解析，直接由 `buildScene({includeCurveSets:false})` 构建渲染场景并给出快速预览；原始 `parse()` 与完整 8 项结构体检改为在用户点击「运行完整结构体检」时按需执行，不重建 GLB。分页读取在拿到第一页总大小后以最多 6 路并发下载剩余窗口，并按偏移拼回原字节顺序。同机同一样本（86,979,609 字节）三次实测打开耗时从约 8.8 秒降至 5.88–5.96 秒，约快 33%；首次预览的解析耗时约 7.1 秒降至 4.4–4.5 秒。

### Added

- **`.hew` 只读预览**：内置官方 Hew Viewer 1.5.2 静态资源（`vendor/hew/viewer/`：`hew-viewer.js`、`hew-viewer.wasm`、官方许可证与第三方声明），由 host 同源 `/dsh-su-studio/hew/viewer/*` 路由提供；在 DSH 侧栏用官方 WebAssembly/WebGL 查看器渲染 `.hew`，支持旋转、平移、缩放与 X-ray，文件不上传、只读、不写回。
- **分页读取**：`.skp` / `.hew` 的 DSH 原生预览改用 `loading: 'renderer'`，由正文通过 `workspaceFiles.readBytes` 的 `range` 分页读取（初始 2 MiB 窗口，宿主上限更小时自动对半缩小，失败可重试），不再经过 32 MiB 整文件传输。
- **大文件安全阈值**：`.skp` 浏览器内解析设 100 MiB 安全上限；超过时给出明确错误详情，避免尝试分配可能耗尽渲染进程内存的巨大 GLB。
- 测试用 `test/.output/large-check.mjs` 与浏览器基准脚本，可对 83 MB 真实样本验证 DSH 风格分页读取与渲染。

### Fixed

- **修复约 83 MB 的 `.skp` 在 DSH 中报错 `exceeds the 33554432 byte full-file cap`**：旧实现让 DSH 以无 range 的 `readBytes` 一次性读取并由宿主校验 32 MiB 整文件上限，因此较大的真实 `.skp` 永远打不开。新实现分页读取后，87 MB 的 `林间温馨童话木屋_L型童话改版.skp` 在浏览器 harness 中可正常显示（优化后约 5.9 秒，JS 堆约 1.3–1.4 GB）。better-sidebar 读取路径同步支持分页、并发与自动缩窗。
- **修复 `.hew` 在 DSH 侧栏无法预览**：提供官方 Hew Viewer 资源与 `.hew` 预览注册（`extensions: ['hew']`、`binaryExtensions: ['hew']`），加载失败时显示中文错误面板、错误详情与重试按钮。
- 修复文档预览正文忽略 `content.kind === 'renderer'`、忽略 `tab.signal`、未调用 `loaded()` / `failed()` / `reload()` 的问题；切标签/关闭标签会取消读取，重试走 `request.reload()` 并重新读取。
- 修复大文件读取时把完整副本再 `.slice()` 一次造成的内存翻倍；改由分页缓冲直接拼接为最终 `Uint8Array`。

## 0.4.1 — 2026-12-19

### Changed

- **重新定位 README**：先说明为什么借用开源 Hew 让 AI 建模并交付可人工修改的 `.skp`，再用 Tidewatch Cottage 同规格实测对比传统 AI 直接驱动 SketchUp 的方案，最后介绍查看、中文浮层、更新等功能。
- **对比加入实测数据**：Hew 1.5.2 端到端 14 分 32.9 秒、F1–F12 12/12；SketchUp Pro 2022 端到端 25 分 47.5 秒、11/12（自动重开验收未通过）。同时保留首次保存仅差 27.9 秒、总 Token 高约 5.0%、Credits 高约 6.25% 等限制与反向指标，并说明 `.skp` 导出并非无损。
- **运行环境与多实例对比**：补充“插件内置官方 Hew，AI 建模不依赖本机 SketchUp”“SketchUp 桌面端不能多实例并行建模，Hew 可多实例运行、并行建模”的对照。

### Added

- **`skills/hew-component-delivery/`**：公开 Hew 主线的组件化建模与 `.skp` 交付技能，覆盖 Kickoff 规格、组件树与共享实例、真实贴图、显式顺纹 UV、标签、导出验收与人工接手检查；移除维护者机器上的私有路径，改为项目内工作目录与通用 `hew-cli` / `openskp` 安装说明。
- **`docs/BENCHMARK.md`**：公开版同规格实测说明，记录方法、时间、功能验收、Token/Credits、F11 的诚实边界和未测项。
- npm 发布包纳入 `skills/`、`docs/BENCHMARK.md` 与 `docs/MAINTAINING.md`，安装插件后可把技能复制到 DSH 技能目录使用。

## 0.4.0 — 2026-12-18

### Changed

- **Hew 改为插件内置**：`vendor/hew/win-x64/` 随包携带官方未修改的 Hew 1.5.2 Windows x64 运行文件（`hew.exe`、`hew-cli.exe` 与官方许可证），解压即用，不再查找、启动或依赖系统安装的 Hew。
- **只管理自带 Hew**：启动、关闭、叠加层只作用于插件目录下的内置 Hew；本机另有 Hew 运行时拒绝启动并给出警告，不会关闭或接管其他 Hew。内置文件缺失时不再回退系统安装版。
- **内置 Hew 官方更新**：`check-update` 读取官方 `latest.json`；`download-update` 下载官方安装包并用固定官方公钥做 Minisign（Blake2b-512 + Ed25519）验签；`install-update` 用内置 7-Zip 只提取 `hew.exe` / `hew-cli.exe`，核对版本后暂存替换插件自带副本（失败回滚），不运行系统安装程序、不改动系统安装的 Hew。
- **更新与词库匹配提示**：面板显示「内置官方版 · 中文浮层」、当前内置版本；若内置 Hew 版本与中文词库版本不一致会警告新文案可能暂时为英文；更新就绪、签名校验、解包、其他 Hew 冲突、内置文件缺失等状态均有独立界面反馈。
- **面板文案与按钮**：主操作改为「更新内置 Hew」；加载态显示检查/下载/验签/解包/替换进度；`run-installer` 仅保留为 `install-update` 的兼容别名。
- **依赖与打包**：`package.json` 增加 `vendor/` 文件清单，移除 `private`，声明 AGPL-3.0-only、仓库与 Node 版本要求；新增内置 `vendor/7zip/`（含许可证）。

### Added

- `scripts/e2e-update.mjs`：在临时目录以官方 Hew 1.5.1 安装包为起点，真实执行 1.5.1 → 1.5.2 的检查、下载、验签、解包、替换、状态刷新全链路；不修改真实 `vendor/`。
- `test/hew-host.test.mjs`：Minisign 验签与篡改拒绝、官方 1.5.2 安装包可选验签、内置 Hew 状态与词库匹配、缺失 vendor 不回退系统版。
- 视觉 harness 新增 5 个场景（更新就绪深/浅色、词库不匹配、其他 Hew 运行、内置文件缺失），共 21 个场景。
- **开源发布准备**：自包含词库源 `i18n/hew/`、公开测试样本 `test/fixtures/`、许可证全文 `licenses/`、第三方声明、贡献指南、安全策略、维护指南与 Windows CI。
- **可移植构建与测试**：测试、harness 与更新 E2E 不再依赖维护者机器的绝对路径；浮层构建默认读取仓库内词库，`--source` 仅作为维护者可选项。
- 中文浮层新增 615 条动态模板（762 个变体），覆盖带插值的提示与状态文本。

### Fixed

- 启动前先校验插件自带的 Hew 运行文件是否存在，再扫描其他 Hew 进程；修复内置文件缺失时可能被误报为「其他 Hew 正在运行（`other-hew-running`）」的问题，缺失时稳定返回 `hew-not-installed`，且仍不会回退到系统安装的 Hew。
- 修复真实 DSH 亮色主题下 `.hew-btn.primary` 深底黑字不可读的问题（改为白字）。
- 修复 `index.js` 缺少 `inject = ['webServer']` 导致 DSH 热重载时报 `cannot get property "webServer" without inject`。

### Verified

- `npm test` 全部通过（10 项；官方 1.5.2 安装包验签为可选测试，未提供安装包时跳过）；`npm run test:visual` 21/21 场景 ready。
- 真实 DSH Desktop（Windows x64）：打开 SKP 预览、Hew 面板显示、启动内置 Hew、中文叠加层开关、重新应用、检查更新（1.5.2 已是最新）、关闭内置 Hew 全部通过；运行的是插件 `vendor/hew/win-x64/` 下的官方副本。
- 真实 Hew 1.5.2 启动后 CDP 统计 `enabled: true, locale: 'zh-CN', staticMessages: 2419`，菜单与工具标签中文显示正常。
- 真实官方包更新链路：官方 1.5.1 临时副本 → 发现 1.5.2 → 下载 17,604,387 字节并通过官方签名校验（keyId `7d1ab068250f57b7`）→ 替换成功且词库匹配 → 更新后的 `hew.exe` / `hew-cli.exe` SHA-256 与插件内置官方 1.5.2 完全一致。

### Notes

- 当前官方最新版即 1.5.2，因此没有在真实 DSH 界面里对「更新版本」点击升级；该界面分支由 21 场景视觉回归覆盖，下载/验签/解包/替换由临时副本真实官方包 E2E 覆盖。
- 内置 Hew 目前仅 Windows x64；非 Windows x64 上 Hew 面板提示不支持，不回退系统 Hew。macOS/Linux 未实机验证。
- 插件目录需可写才能应用内置 Hew 更新；只读位置会安全失败并保留旧版。

## 0.3.0 — 2026-12-18

### Added

- **Hew 中文面板**：在 SKP 预览顶栏加入「Hew 中文」入口，打开右侧栏管理面板。
- **官方 Hew 托管**：查找并启动已安装的官方 Hew（不修改、不重打包），支持关闭 Hew 并显示版本、PID、运行状态与 CDP 端口。
- **简体中文悬浮层**：通过 WebView2 回环 CDP 注入 `lib/hew-overlay.js`，可在面板内即时开关；关闭恢复英文，开启恢复中文；偏好持久化到 `%LOCALAPPDATA%\dsh-skp-viewer\hew-state.json`。
- **官方更新入口**：读取 Hew 官方 GitHub Releases `latest.json`，比较已安装版本；有新版本时下载官方安装包并在关闭 Hew 后运行官方安装程序。
- **Host 路由**：`index.js` 通过 `webServer` 注册 `/dsh-skp-viewer/hew/status` 与 `/action`，要求 `x-dsh-skp-viewer: 1` 请求头，动作支持 `status` / `launch` / `close` / `set-overlay` / `check-update` / `download-update` / `run-installer`。
- **构建与测试**：`scripts/build-hew-overlay.mjs`、`scripts/cdp-probe.mjs`；视觉 harness 扩展为 16 个场景（含 5 个 Hew 面板状态）。

### Verified

- `npm test` 6/6 通过；`npm run test:visual` 16/16 场景 ready。
- 真实 DSH Desktop：打开 SKP 预览、Hew 面板显示、叠加层开关、重新应用、检查更新（1.5.2 已是最新）、关闭 Hew、从面板启动 Hew 并自动注入中文全部通过。

### Notes

- 更新下载/运行安装程序分支在 1.5.2 已是最新时没有真实新版本可升级，仅完成代码与模拟界面回归验证。
- Hew 集成的真机验证范围为 Windows + WebView2 + Hew 1.5.2；macOS/Linux 未实机验证。

## 0.2.0 — 2026-12-18

- 新增 `dsh-better-sidebar` 文件查看器适配（`registerFileViewer` + 分页读字节）。
- 完善结构体检、材质/贴图标签、窄栏与深浅主题视觉回归。

## 0.1.0 — 2026-12-18

- 初始 SKP 只读查看器：OpenSKP 解析、three.js 3D 渲染、结构/体检/材质面板、DSH `documentPreviews` 原生预览注册。
