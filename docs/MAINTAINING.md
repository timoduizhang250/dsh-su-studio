# 维护指南

## 中文浮层词库

浮层由两部分生成：

- 运行时源码：`src/hew-overlay-runtime.js`
- 自包含词库：`i18n/hew/en/messages.po` 与 `i18n/hew/zh-CN/messages.po`（来自 Hew 1.5.2 的界面文案及本项目的简体中文翻译）

```powershell
node scripts/build-hew-overlay.mjs
```

脚本会重写 `lib/hew-overlay.js` 与 `lib/hew-overlay-meta.json`。元数据里的 `source` 是
`bundled i18n/hew`，不包含本机路径。若你有一份包含 zh-CN 词库的 Hew 源码检出，也可以：

```powershell
node scripts/build-hew-overlay.mjs --source ..\hew-upstream
```

修改翻译时：

1. 只改 `msgstr`，保留 `{name}`、ICU plural/select 语法和数字标签占位符。
2. 重新生成浮层，确认 `skipped` 没有异常增加。
3. 运行 `npm test`。
4. Hew 升级后若版本号变化，需要同步更新 `scripts/build-hew-overlay.mjs` 中的 `payload.version`，并确认 `lib/hew-overlay-meta.json` 的版本与内置 Hew 匹配。

`node scripts/cdp-probe.mjs` 可在 Hew 以调试端口运行时检查页面与叠加层统计。

## 测试

```powershell
npm ci
npm run build
npm test
```

`npm test` 覆盖分析器、SKP 宿主轻量预览的导出/缓存服务、Worker 协议、客户端构建产物契约、内置 Hew 服务与 Minisign 验签。

### 视觉回归 harness

```powershell
npm run harness:build
node test/serve-harness.mjs        # 终端 A，默认 http://127.0.0.1:48231
npm run test:visual                # 终端 B
```

`test:visual` 使用本机 Chrome/Chromium/Edge 的 headless + SwiftShader，对真实构建产物
`lib/client.js` 跑 21 个场景。可用环境变量：

| 变量 | 默认值 | 用途 |
|---|---|---|
| `CHROME_PATH` | 自动探测 Chrome/Edge/Chromium | 浏览器可执行文件 |
| `SKP_HARNESS_URL` | `http://127.0.0.1:48231` | harness 地址 |
| `SKP_HARNESS_PORT` | `48231` | serve-harness 监听端口 |
| `SKP_VISUAL_OUT_DIR` | `test/.output/visual` | 截图与结果 JSON 输出目录 |

宿主轻量预览另有以下运行变量（写入 DSH 进程环境后重启/重载插件生效）：

| 变量 | 默认值 | 用途 |
|---|---|---|
| `DSH_SU_STUDIO_HEAP_MB` | `12288` | 后台 Node 子进程的 `--max-old-space-size`，单位 MiB |
| `DSH_SU_STUDIO_NODE` | PATH / 标准安装路径自动探测 | 指定生成轻量预览的 Node 可执行文件 |
| `DSH_SU_STUDIO_SKP_QUALITY` | `precision` | 预览质量。默认保留全部三角面，以 `int16`/`int8` 量化几何并用 WebP（至多 2048 px、质量 82）压缩贴图；显式设为 `fast` 才额外启用 Meshopt 化简与 384 px 贴图压缩 |
| `DSH_SU_STUDIO_SKP_TEXTURE_MAX` | `precision` 为 2048，`fast` 为 384 | 覆盖贴图长边上限（1–8192 px）；值写入缓存键，不同上限的缓存不会混用 |

只读预览缓存默认在 `%USERPROFILE%\.dsh\cache\dsh-su-studio\skp-preview-v4\`；缓存键包含真实路径、大小、修改时间、`quality`、贴图上限、堆上限和管线版本。`precision` 与 `fast`、不同贴图上限的缓存不会混用。需要强制重建时可清空该目录；修改 `lib/skp-preview-export.mjs` 的导出预算、矩阵扩展或格式时应同步提升 `lib/skp-preview-service.mjs` 的 `PIPELINE_VERSION`、`MANIFEST_VERSION` 与 `CACHE_DIRNAME`。精度优先的 `DSH_mesh_gpu_instancing` 使用完整 `float32` 4×4 世界矩阵（列主序 `translation + column-major world matrix`），不要在客户端或导出端改为 TRS 分解；量化后的位置与法线是归一化顶点属性，修正矩阵须使用原始范围的 `positionRange` 而不是单个量化步长。主机导出依赖 `scripts/patch-openskp.mjs`（`postinstall` 自动执行），为固定版本的 OpenSKP 增加紧凑实例收集、可延迟的场景贴图烘焙，以及着色/解码函数和带 `previewTint` 的纹理解析导出；若上游源码标记变化，安装会失败而不是跳过补丁。worker 传 `deferTextureBake`，让带颜色化的 PNG 贴图在最终 WebP 编码前才直接着色；其他贴图仍走 OpenSKP 原有解析分支，修改补丁时必须保证输出字节不变。

输出目录已被 `.gitignore` 排除，请不要把本机截图提交到仓库。测试样本在 `test/fixtures/`，
体积很小，可直接用于复现。

### 可选：官方安装包相关测试

- `HEW_152_INSTALLER` 指向官方 `Hew_1.5.2_x64-setup.exe` 时，`npm test` 会额外验证固定签名；未提供时该用例自动跳过。也可把安装包放到 `test/.cache/Hew_1.5.2_x64-setup.exe`。
- 更新链路端到端测试需要一个官方 `Hew_1.5.1_x64-setup.exe`（仓库不随包分发）：

```powershell
node scripts/e2e-update.mjs D:\downloads\Hew_1.5.1_x64-setup.exe
```

它会从官方 GitHub Releases 发现 1.5.2、下载并验签，然后在临时目录里解包与替换，不会触碰真实
`vendor/`。报告默认写入 `test/.output/hew-update-e2e.json`，可用 `HEW_E2E_OUTPUT` 覆盖。

## 发布检查清单

1. 更新 `package.json` 版本与 `CHANGELOG.md`。
2. 如改了客户端，运行 `npm run build`；如改了浮层，运行 `node scripts/build-hew-overlay.mjs`。
3. 运行 `npm test`；有条件时运行视觉 harness 与真实 DSH Desktop 冒烟测试。
4. 运行 `npm pack`，确认 tarball 包含 `vendor/`、`lib/`（含 `skp-preview-*.mjs`）、`licenses/`，且**不包含** `test/`、私有文档或本机路径。
5. 检查 `git status` 与 `git grep` 没有个人路径、令牌、缓存安装包或截图证据。
6. 提交、打标签并推送；将 tarball 附到 GitHub Release。

## 真实 DSH 验证建议

- 在 DSH 中打开一个 `.skp`，确认右侧栏默认只显示 3D 预览和顶栏摘要，详情面板收起；顶栏默认显示 `精度优先` 与 `只读预览`，摘要卡显示 `只读代理` 大小、实例组、全部三角面数。展开面板可看到几何量化/贴图压缩说明，以及保留全部三角面但并非逐字节无损的说明。首次打开等待后台生成或显示进度，再次打开走 `skp-preview-v4` 缓存。需要验证旧回退路径时，可临时使宿主预览准备接口不可用并用不超过 128 MiB 的文件，确认结构树、完整体检与材质仍可用。若要验证可选的更激进有损代理，重启/重载前在宿主环境显式设置 `DSH_SU_STUDIO_SKP_QUALITY=fast`，并确认顶栏显示 `轻量预览`。
- 用 `test/host-preview-probe.mjs`（或真实 DSH Desktop）在硬件 WebGL 上确认大模型显示、默认收起与拖动停帧；大样本不随仓库分发，设置 `SKP_PROBE_FILE` 指向本机 `.skp` 即可。探针的 `readyMs` 是页面导航到场景就绪的时间，`info.heap` 是渲染进程 JS 堆；还要核对探查日志中的 `progress` 生成耗时、`viewerClass`、`inspectorPresent`、`interaction.lastFrames` 与 `info.resources`。探针输出仅作本机验收，不要提交截图或缓存。
- 点击「Hew 中文」，启动内置 Hew，确认进程路径位于插件自己的 `vendor/hew/win-x64/`，而不是系统安装目录。
- 切换叠加层开关，确认关闭后恢复英文、开启后恢复中文。
- 点击「检查更新」确认当前版本与更新说明；「关闭 Hew」只应关闭插件自带的 Hew。
