---
name: hew-component-delivery
description: "Hew 主线建模与 .skp 交付规范（Kickoff 规格、组件树、共享实例、真实贴图、显式顺纹 UV、检查点与验收报告；含 Enscape 轻量代理 → 高模自动替换路线）"
---

# Hew Component Delivery（Hew 组件化建模 → 可手改 `.skp`）

本技能是 [sketchup-component-delivery] 的 **Hew 主线版本**。用于：用户给参考图或文字描述 → AI 用 Hew 建模 → 用户验收「结构是否正确、建模习惯是否正确」→ 通过后用户在 SketchUp 中手动修改。交付物是 **`.skp`**，同时保留 `.hew` 母版。原 `sketchup-component-delivery` 继续用于直接在原生 SketchUp 里整理/建模的旧路径；本技能用于 Hew 主线。

本技能随 `dsh-su-studio`（SU 建模工作台）仓库公开。文中提到的 `work/`、`tasks/`、`materials/`、`deliverables/` 都是具体项目里的工作目录，由 AI 在项目根目录下创建；不需要修改 Hew 本体。

> 如果用户要的是 Enscape 渲染代理（SketchUp/Hew 里是轻量占位，Enscape 渲染时自动显示原始高模），先读 §5。它是独立交付路线，不要求把高模或近似轮廓当作最终渲染模型；在代理组件和变换上以 §5 为准。

## 0. 铁律（动第一笔几何之前）

1. **先 Kickoff，后建模**：动任何几何前先写 `work/spec.md`。至少包含：输入与假设、单位/坐标轴/原点/包围盒目标、部件树表（组件定义名、实木件对象名、数量、材质、标签、单件尺寸、放置 min 角）、材质与贴图登记表、验收计划。规格未写清不建第一块方料。
2. **单位与坐标**：Hew 一律米；+Z 向上；在 spec 固定原点与包围盒。不要用实例缩放改尺寸；每件按真实尺寸建实心体。
3. **组件化从第一件开始**：最终顶层只留 **1 个总成 ComponentInstance**；同款部件共享同一叶子 Component 定义；禁止把每个实例都做成独立定义；定义名/对象名必须有语义（如 `Bench Leg - Oak` / `Leg Solid - Oak`），不得留 `Group#0`、`Component 1`、`组“123”#1`、`Definition 4`。**更早生效的硬约束**：从第一个零件开始，每次事务返回、保存检查点或截图时，顶层都不得残留 raw object/group；每个已完成零件必须已经是 Component 实例。详见 §0.1。
4. **真实贴图**：砖、砖墙/瓷砖、木板/平台/梁/柱大面积表面、石材基座/檐口/压顶/铺装大面积表面、抹灰/金属屋面/地板等连续表面，必须用真实可加载贴图（base color），不得用纯色代替，也不得用海量微几何做缝。纯色例外必须逐条登记在 spec/报告。主立面贴图 1024–2048 px 或更高；贴图需按物理尺寸平铺（tile 尺寸登记）。
5. **方向性纹理必须显式指定 UV**：Hew 1.5.2 的默认投影会把横梁木纹竖走。木纹等有方向的贴图必须逐面 `material.position_texture`，并同时做「预览目视 + 导出回读」两项确认。
6. **交付格式**：Hew 导出 SKP 必须用 `format:"skp2020"`（SU 2022 直接无版本警告打开；默认导出可能是 26/27 容器会提示版本警告）。`.skp` 是交付物，`.hew` 是母版，另交预览 PNG、验收报告与机器可读 audit JSON。
7. **不依赖 SketchUp / dsh-su 做 AI 建模或终检**：Hew 主线只用 `hew-cli`（无头 run/dispatch 即可）；不启动 SU、不连 dsh-su 做常规检查。真实 SU 仅开发期一次性验证导出链。最终验收由用户接手在 SU 手动修改时完成。
8. **诚实报告偏差**：Hew 1.5.2 的 SKP 导出器有限制（见 §4），必须写入验收报告；不得把未做到的项目写成通过，不得声称最终 SKP 在 SU 打开过除非真的打开过。

### 0.1 组件化执行门（最高优先级，贯穿建模全程）

**阶段 B 和阶段 C 是同一个循环，不是“先全部建完，最后集中组件化”。** 最容易被中途检查发现的问题就是堆积 raw objects，所以把组件化提前到第一件，并用脚本硬拦：

- **首件即组件**：完成某个可复用实体的第一个实心体后，立即按阶段 B 把该实体 `component.create` 成组件，改好定义名/实例名并 rebase。不要等同类 10 个都画完，更不要等全屋建完。单个多实体复杂零件可以逐个把实心体做成叶子组件后，当场在父级折叠成子总成；不得攒着。
- **重复件只许 place**：同一组件定义只建一个母型；后续同款一律 `hew.component.place`。禁止重新 extrude 同款几何再“稍后合并”，那是产生大量独立定义/自动名定义的根源。
- **每次保存检查点都过门**：每个零件母型/复制批次/父级装配完成后立刻保存 `work/checkpoints/NN-*.hew`，运行结构门禁，并把 JSON 行追加到 `work/component-gates.jsonl`。门禁失败就停在原地修复；**修复前不得开始新几何、上材质/贴图/UV、截图用于验收或导出。**
- **可执行门禁**（脚本随本 skill 放在 `scripts/component-gate.mjs`，只读打开检查点文件）：

  ```powershell
  # --stage part：任一建模批次后（raw objects=0, top groups=0, 至少 1 个实例，定义名非自动名）
  node "<skill目录>/scripts/component-gate.mjs" work/checkpoints/03-legs.hew --stage part --log work/component-gates.jsonl
  # --stage final：导出前（在 part 的基础上还要求顶层实例恰好 1 个总成）
  node "<skill目录>/scripts/component-gate.mjs" work/checkpoints/04-assembly.hew --stage final --log work/component-gates.jsonl
  ```

  若 `hew-cli` 不在 PATH，传 `--cli <hew-cli.exe 路径>` 或设 `HEW_CLI`。脚本非零退出即门禁失败。`work/component-gates.jsonl` 是必交审计证据，不能用口头“我检查过了”代替。
- **中间状态也算**：用户可能在你建模途中说“给我看看”。此时任何已保存的检查点或给用户看的模型必须让已完成部分全部组件化；正在做的那个零件要么还在单个原子事务中未提交，要么已折为组件。绝不把“先给我看 raw 几何，稍后再组件化”当中间交付。
- **超时/中断的合法落点**：先保存当前最后一个通过门禁的检查点。最后一次门禁失败、或最后保存文件还有顶层 raw object/group，均不得声称完成，不得导出最后文件；报告如实写明停在哪一阶段。
- **禁止的自我说服**（出现即回到门禁）：“先把形状做完再统一组件化”“先批量画完再分组件快”“快超时了先交素模”“只有一个对象不用组件”“等上完材质再转组件”。这些在本 skill 里都直接判违规。

## 1. 流水线

### 阶段 A — Kickoff
- 读需求/图；明确单件尺寸、数量、共享关系、材质分区、是否允许 v1 省略倒角等。
- 写 `work/spec.md`；后续任何设计变更先改 spec 再改脚本。
- 建立目录：`work/`、`work/checkpoints/`、`materials/`、`tasks/`、`deliverables/`。

### 阶段 B — 先做母型，立刻组件化，再复制（和阶段 C 交替，禁止后补）
- 用 `hew-cli run build.jsonl --out out.hew` 或 `dispatch --live` 逐步建模；脚本可用 Node `spawnSync` 调用 `hew-cli`。可把插件自带的 `vendor/hew/win-x64/hew-cli.exe` 加入 `PATH`，或通过 `HEW_CLI` 环境变量指定可执行文件路径。
- **每次只做一个语义零件的母型**：`sketch.draw_rect` → `solid.extrude` 等形成封闭实心体；建在临时 ground 位置避免重叠；`entity.rename {id:obj,name:"<实体对象名>"}`。只建真实尺寸，不建重复件。
- 紧接着把该实心体变成组件：`hew.component.create {members:[objId]}` → `{component:"cmp_…", instance:"ins_…"}`。**先 rename object 再 create**，SKP 中叶子载体 Group 名会取 object 名。`entity.rename {id:"cmp_…", name:"<组件定义名>"}` 改定义名；`entity.rename {id:"ins_…", name:"<实例名>"}` 可单独改实例名。**只改实例名、不改定义名会留下 `Component 1` 自动名，门禁会失败。**
- `hew.component.rebase {id:"cmp_…", origin:<min角>, x:[1,0,0], y:[0,1,0]}` 把定义局部原点规范到 min 角（或 spec 指定枢轴）；原实例位姿由 Hew 自动补偿。再把原实例移到目标位置：`hew.entity.move {ids:["ins_…"], translation:[dx,dy,dz]}`。
- 同款副本只从同一母型 `hew.component.place {component:"cmp_…", pose:{translation:[x,y,z]}}`；其 translation 是**绝对**世界 min 角，不是相对原实例。不得重新画同款实体。所有复制完成后，这个定义应在 spec 里有对应的实例计数。
- 校验 `doc.health`：水密性由对象层保证，出现 open/non-manifold 当场修。**立刻保存检查点（如 `01-legs.hew`）并运行 `component-gate.mjs --stage part`**；通过记录追加到 `work/component-gates.jsonl`。门禁不过不许开下一种零件。
- 多实体复杂零件：每个实心体都先按上述步骤变成叶子组件，再在父级 `hew.component.create {members:[子实例ids]}` 得到真正嵌套 Component 定义，rename 定义/实例并再次过门。**不要为等全部子件而保留顶层 raw objects。**

### 阶段 C — 分层总成与结构验收（随建模同步发生）
- 本阶段不是“事后清理”。进入任何总成操作前，顶层应只含已命名组件实例。每折叠一层：`hew.component.create {members:[下一层实例 id]}` → 同时 rename `cmp_…` 定义名和 `ins_…` 实例名 → 保存检查点 → 重新过门。类型相同的子零件共享定义，不重复建。
- 全部零件就位后，用全部顶层子总成/零件实例折成**唯一顶层总成**并语义命名；保存 `04-assembly.hew`；运行 `component-gate.mjs --stage final`。它要求顶层实例恰为 1 且 raw object=0、raw group=0、无自动名定义。`query.scene` 再确认 `groups=0, objects=0`（全折叠后）、实例计数符合 spec。
- 任一次门禁返回失败：停止推进，修复当前检查点后重跑。`work/component-gates.jsonl` 缺最后的 `--stage final` 通过记录 → 不得开始阶段 D 材质/贴图/UV，更不得导出交付。

### 阶段 D — 真实材质、贴图、显式 UV、标签
1. 贴图准备：在 `materials/` 放原创或合法授权 PNG（如用 Pillow+numpy 程序化生成无缝木纹/砖纹）；登记来源/授权/像素/物理 tile。不要用纯色顶替。
2. `hew.material.create {name:"MAT-…", texture:{path:"<绝对路径，正斜杠>", world_size:[w_m,h_m]}, ...}`（字段以 `hew_capabilities` 为准）；`hew.material.paint {id:"cmp_…", material:"mat_…", scope:"definition"}` 让同定义全部实例共享材质。SKP 回读时材质可能落在叶子载体实例上，OpenSKP `buildScene` 会解析继承。
3. **UV pins（关键）**：对每个已上材质的实心件 `hew.query.faces {object:"obj_…"}` 取面（含 `plane.normal`、`centroid`）。对每个面算 `pins` 并调用 `hew.material.position_texture {face:{object:"obj_…", at:centroid}, pins:{origin,u,v}}`。
   - `origin / u / v` 是**三个角点坐标**，不是两个方向向量！`u点 = origin + 沿纹理宽度一个 tile 的向量`，`v点 = origin + 沿纹理高度一个 tile 的向量`；三者投影到面平面。写错成向量会出现斜纹/错向。
   - 方向性贴图（木纹长轴沿图像 U）：非端面令 U 向量 = 木件长轴单位向量 × tileU（腿沿 +Z、长横梁/座板/横撑沿 +X、侧望板沿 +Y）；V 向量 = normalize(cross(面法线, U方向)) × tileV。端面（|dot(normal, grain)|>0.9，法线平行木纹轴）改用截面稳定基，例如腿端面 U 沿 X、座板端面 U 沿 Y、侧望板端面 U 沿 X。
   - origin 可取 `centroid - 0.5*U向量 - 0.5*V向量`（让一个 tile 居中于面）；允许超出面边界，投影后重复平铺。
   - 建议整批 pins 放在一个事务，标签 `UV grain along every timber length`；失败会整体回滚，读拒绝原因调整 locator/坐标。
4. 标签：`hew.tag.create {path:["Frame"]}` 等；**每个实例单独** `hew.tag.assign {id:"ins_…", path:["Frame"]}`（同定义其他实例不会自动继承，必须逐个 assign）。SKP 回读为各实例 layer。
5. 保存检查点 `05-...hew`；渲染预览 `hew.view.snapshot {view:"iso", width:1600, height:1200, background:"#f2efe9", path:"…preview.png"}`。

### 阶段 E — 导出与验证
- 复制最终 `.hew` 到 `deliverables/<name>_v1.hew`；`hew-cli dispatch hew.doc.export '{"format":"skp2020","units":"m","path":".../<name>_v1.skp"}' --file deliverables/<name>_v1.hew`（具体参数以 capabilities 为准；`format:"skp2020"` 是硬要求）。导出时不要意外改写母版；导出后核对母版 hash。
- 机器验收（必做，纯只读，不启动 SU）：
  1. `audit_hew`：`query.scene`、`query.occurrences`、`doc.health`、`query.measure` → `work/audit-hew.json`。
     同时核对 `work/component-gates.jsonl`：必须包含本轮每个建模批次的 `--stage part` 通过记录和导出前最后一次 `--stage final` 通过记录；缺失、最后一条 `ok:false` 或文件时间早于最终母版 → 直接判结构门禁失败。
  2. `audit_skp`：在项目内安装 `openskp@1.11.0`（`npm install openskp@1.11.0`），用它解析交付 `.skp`，提取 definitions/instances/materials/textures、`analyzeSkpModel` 结构体检、`buildScene()`；将嵌入贴图导出核对字节/哈希 → `work/audit-skp.json`。把审计脚本放在项目的 `tasks/audit_skp.mjs` 便于重跑。
  3. `audit_uv`：对 `scene.glbPrimitives` 中每个沿木纹面，比较同一条木纹线上两顶点：`dU/ds` 应 ≈ `1/tileU` 每米，`dV/ds≈0` → `work/uv-audit.json`。**注意**：`glbPrimitives.indices` 同时含生成的反面三角形，先排除 `backTriangles` 里的三角形索引，只统计前向面，否则误报 dV 很大。把 UV 审计脚本放在项目的 `tasks/audit_uv.mjs` 便于重跑。
  4. 目视最终预览 PNG：材质是否显示、木纹/砖缝方向、比例、有无明显破面/漏贴。
- 真实 SketchUp：不做常规门禁。仅当导出链/贴图能力尚未验证时做一次性开发验证（隔离 profile/端口、副本、不碰用户文档）。最终 `.skp` 是否在 SU 打开由用户接手验收；报告如实写「未在真实 SU 打开最终件，仅 OpenSKP/GLB 回读 + 预览验证」或实际结果。

### 阶段 F — 交付与用户验收
- 交付目录标准布局：
  - `deliverables/<Project>_v1.hew`（母版）
  - `deliverables/<Project>_v1.skp`（交付件，skp2020 容器）
  - `deliverables/<Project>_v1_preview.png`
  - `deliverables/验收报告-v1.md`
  - `materials/` 原始贴图；`work/spec.md`、`work/checkpoints/`、`work/component-gates.jsonl`、`work/audit-hew.json`、`work/audit-skp.json`、`work/uv-audit.json`、`work/extracted-textures/`；`tasks/` 可重跑脚本。
- 验收报告必须含：交付清单（大小/SHA-256）、规格与部件树、Hew 源实测、**组件化门禁时间线与逐次结果**、SKP 回读实测与结构体检逐项结果、几何/水密/包围盒/体积、材质贴图（像素/字节/物理 tile/来源授权/嵌入一致性）、UV 实测与预览目视、标签清单、**已知限制与偏差**、复现命令、用户如何接手手改。
- 给用户的验收引导：打开 `.skp` → 顶层应只有一个总成 → 进入应看到共享组件实例 → 改一个定义同款全变 → 标签可开关 → 真实贴图顺纹。通过后用户直接手改；若不通过，AI 改 spec/脚本重建 v2，不在用户手改文件上继续自动生成。

## 2. Hew 1.5.2 能力映射（实测）

| 规范项 | Hew 原生 | 备注 |
|---|---|---|
| 实体水密、布尔、测量 | 可 | `doc.health`、`query.measure`、`solid.union/subtract` 等 |
| 组件定义/共享实例/嵌套/命名 | 可 | `component.create/place/rebase`、`entity.rename`、`entity.move` |
| 标签/图层 | 可 | `tag.create` + 逐实例 `tag.assign` |
| 真实贴图 base color | 可 | `material.create` texture + paint；SKP 只保留 base color 等，不保留 PBR 金属度/粗糙度 |
| 显式 UV（方向/物理尺寸） | 可，必须手动指定 | `material.position_texture` 三角点 pins；默认投影对横梁木纹错向 |
| 多文档/无头批处理 | 可 | `hew-cli run/dispatch --file`；不依赖桌面打开/插件 |
| SKP raw Group=0 | **不可（导出器限制）** | 每个 solid Object 被包成命名叶子 Group 放在叶子 Component 内；Hew 源 groups=0；SKP 仅允许这一种命名载体 Group，并在报告声明 |
| SKP 版本兼容 | 可（选对格式） | 必须 `format:"skp2020"`；默认 26/27 容器在 SU2022 有版本警告 |
| PBR 参数保留 | 未验证/不交付 | 不把 PBR 写入验收范围；需要时单独验证 |

## 3. 验收硬指标（Hew 主线）

> §5 的 Enscape 渲染代理场景（小屋、地形等真实几何 + 多个代理组件）不强行套用下面“单一总成”的结构要求；其余几何、材质与诚实报告规则仍然适用。

**结构**
- **执行门禁优先**：`work/component-gates.jsonl` 必须显示每个已完成建模批次都有 `--stage part, ok:true`，导出前最后一条 `--stage final, ok:true` 且不早于最终母版。任何“先 raw 后补组件化”的 checkpoint 不得进入交付。
- Hew 源：`components = 叶子定义数 + 1`、`groups=0`、`objects=0`（全部折叠后）、顶层实例数=1、实例计数与 spec 一致、无自动名定义。
- SKP 回读：顶层唯一非 Group Component；共享计数正确；无空定义/未使用定义/自动名/根层游离几何；raw Group 仅限每个叶子定义恰好 1 个的命名载体（若出现其他 Group 或自动名 Group 即不通过）。结构体检 `no-raw-groups` 会报 warn，这是预期偏差，需在报告解释而非隐藏。
**几何**
- 每个实木件 `watertight=true`；`doc.health` 无 open/non-manifold；Hew bbox 与 spec 一致；OpenSKP 回读尺寸与 Hew 一致（注意 OpenSKP/glTF 输出是 Y-up，顺序会重排）；体积与按件计算一致。
**材质/贴图/UV**
- 必用真实贴图的部位逐项覆盖；无未登记纯色例外；嵌入贴图字节/哈希与源 PNG 一致或可正常加载；像素满足要求；物理 tile 与 world_size 一致。
- 所有带贴图叶子面 `position_texture` 生效（默认投影面数 0）；方向性纹理沿纹线 dU/ds=1/tile、dV/ds≈0；预览目视顺纹；端面基可说明。
**交付**
- `.skp` + `.hew` + preview + report + audit JSON + 可重跑脚本齐全；SKP 为 skp2020 容器；报告含偏差/限制/未验证项与 SHA-256。

## 4. 常见坑速查

- `position_texture.pins.u/v` 是角点，不是向量 → 斜纹/错向。
- 只 paint 不 position → 默认投影让横梁木纹竖走。
- `tag.assign` 不自动继承 → 逐实例赋值。
- `component.place` 的 translation 是绝对定义放置，不是相对移动；原实例移动用 `entity.move`。
- **组件化不是收尾步骤**：每建完一种零件就 `component.create`→改定义名→`rebase`→`component-gate --stage part`，同款只 `component.place`。等“全部形状做完再统一整理”会导致中途检查满屏 raw object、自动名 `Component 1`，是明令禁止的反模式；被检查到 raw objects 大于 0 就先修复再继续。
- 给 `component.create` 的 `members` 支持 object 和 instance，但最终每个叶子实心体必须是 Component，顶层不能拿 raw object 充当交付。
- `component.create` 返回两个 id：`cmp_…` 是**组件定义**，`ins_…` 是**实例**。`entity.rename` 必须两个都改：只改 `ins_…` 会在 `components` 列表留下 `Component 1` 自动定义名；门禁会失败。定义改名用 `cmp_…`，个别实例名不同才改 `ins_…`。
- 门禁脚本检查的是检查点 `.hew` 的顶层树；未保存/未折叠的中间修改不算。每次给用户看中间进度前，先保存并通过 `component-gate --stage part`。
- `material.paint` 用 definition scope 给全部实例；若只改单实例用 instance scope（但共享定义一般应全改）。
- Hew 文档 `instances` 汇总数可能只报顶层；总 placement 以 `query.occurrences` / OpenSKP 为准，报告写清楚口径。
- OpenSKP `Material.texture.width/height` 是物理 tile 尺寸（英寸），**不是像素尺寸**；像素读 PNG IHDR 的宽高。OpenSKP 的 `model.units` 对经典 skp2020 可能为 null，不要误报单位丢失，Hew 源与几何尺寸为准。
- OpenSKP `glbPrimitives.indices` 包含背面生成三角形（`backTriangles` 列出背面三角形序号）；UV 统计必须排除背面，否则得到假的 dV≠0。
- `hew-cli dispatch` 修改 `--file` 会写回；只读查询请用单独副本或确认不会改文件；导出后核对母版 SHA-256。
- 不要拿 SU 原生 benchmark 的「中文自动名 Group」当范例；那是性能样本不是交付规范样本。
- 最终交付件以用户能接手手改为先：实木件保持独立实体、定义名语义化、同款共享；不要为了视觉布尔融合牺牲可编辑性，除非 spec 明确要求。

## 5. Enscape 渲染代理路线（Hew 轻量代理 → SKP → Enscape 自动换高模）

适用：用户要 Hew 建模并交付 `.skp`，在 SketchUp 2026 + Enscape 中只显示轻量代理，渲染时由 Enscape 自动替换为素材库里的原始高模。**代理不是减面后的最终模型，不允许用低模冒充高模。** 本节规则优先于 §0/§3 中“单一总成”与纯实体交付要求在代理件上的应用。

### 5.1 识别契约：属性在定义上

- Enscape 代理识别键是 **ComponentDefinition（组件定义）** 的属性字典 `Enscape.Asset`，含 `Id`（素材 UUID）和 `Source`（在线库用 `REMOTE`，本地已注册资源用 `LOCAL`）。**放在实例、对象或组上的属性不会被 Enscape 识别。**
- 代理不需要材质或贴图也会被替换；定义名不是识别依据。低模几何可以很粗糙，但最外层实例必须恰好指向一个带 `Enscape.Asset` 的定义。
- Enscape 4.15.0.276 + SketchUp 2026 实测：`Source=REMOTE` 时 Enscape 会按 `Id` 下载/缓存原高模并替换生成高模，需联网；Id 必须在目标 Enscape 资源库里可解析。`E:\Enscape离线资源库` 只是旧格式的代理/预览元数据来源，里面的 glTF 缓冲是加密 `ENS_buffer`，**Enscape 新版不会直接把它当原高模读取，也不得尝试解密**。先用实际 Enscape 渲染确认该 Id 能替换（用户已验收的 Id 最稳）。离线素材库可提供名称、缩略图、包围盒和 `Outline` 低模，但不能据此声称“完全离线渲染高模”。
- 使用 `dsh-su-studio` 的 Enscape 工具链：`enscape_search` 找资产（读预览、尺寸、Outline 是否可用）→ `enscape_insert_proxy` 插入 → `enscape_export_skp` 导出。不要把原始 `hew.doc.export` 的 SKP 直接当作可替换交付件：Hew 把用户属性放在实例上，未经过定义级提升的 SKP 不会触发替换。

### 5.2 变换契约：位置、旋转、缩放必须在外层实例上

- 代理组件定义必须使用**原点附近的局部坐标、自然尺寸、无预旋转**。世界定位只通过外层组件实例的移动/旋转/缩放表达。
- **禁止**先按世界坐标建好/缩放/旋转代理几何，再 `hew.component.create`（或把世界坐标烘焙进 STL）后留下单位实例矩阵。这样在 Hew 预览和 SketchUp 低模里看起来正确，但 Enscape 替换时按实例（单位）pose 放置，所有高模会堆在原点并以原始尺寸显示——这是 0.10.0 初版实际发生过的严重缺陷，已由 `0.10.0` 修复。
- 正确顺序：在局部原点以自然尺寸生成低模 → 导入（多块 Outline 可同组）→ `hew.component.create {members}` → 对外层实例执行 `hew.entity.move`、`hew.entity.rotate`（绕该基点）、`hew.entity.scale`（锚点同基点）。`enscape_insert_proxy` 的默认 `shape:"outline"` 已按此实现；`shape:"box"`/缺 Outline 回退路径未验证 Enscape 替换定位，不要用于要验收的渲染代理，除非你确认其外层实例同样满足下面的姿态检查。也可用 `hew.component.rebase` 与 `hew.entity.move` 手写 canonical 定义。
- 一个资产的多个 Outline 碎面必须折成**一个**外层组件实例；不能逐个挂 Enscape 链接，否则每个碎片都会被替换成一份完整高模。只有外层实例需要挂 `Enscape.Asset` 链接和 `enscape.*` 元数据，子件保持局部几何、走普通材质/标签。
- 导出时由 `enscape_export_skp` / `library.exportSkp()` 将实例级 `Enscape.Asset` 提升到其引用的组件定义（写入 SKP 的 VFF 定义属性并做完整性检查）。这一步不可省略。该工具走 `hew.doc.export format:"skp"` 再由 OpenSKP 补定义属性，实测 SU 2026/Enscape 4.15 可读；若目标是 SU 2022 兼容则另行验证 `skp2020` 容器与后处理，不要悄悄换格式。

### 5.3 必做验证（只靠 Hew 预览不算）

1. **Hew 姿态**：`hew.query.occurrences` 查每个顶层代理实例的 `world_pose`/矩阵，确认不是单位变换：平移对应摆放基点，旋转、缩放正确，多个实例位置彼此不同。可再 `hew.view.snapshot` 检查低模位置。
2. **SKP 回读**：用 OpenSKP `parseSkp` 看根实例的 `matrix` 和 `attributeDictionaries['Enscape.Asset']`，并用 `definitions` 确认引用的组件定义也有 `Enscape.Asset{Id,Source}`。必须同时满足：所有代理外层实例矩阵非单位、命名位置与 spec 一致、`checkIntegrity` 通过、链接只在预期的顶层定义上。**如果根实例矩阵全是 identity，立即停止交付，按 5.2 修复。**
3. **真实渲染**：交付前必须（自己或用户实拍/截图）验证 Enscape 渲染里每个代理都已换成原高模且分别位于预定位置，而不只是显示低模/一个高模堆在原点。把“只做了结构校验，未实际 Enscape 渲染”如实写入验收报告。用户已确认替换正常后，才算通过。
4. 不要为了验收关闭或改动用户的真实 SketchUp/Enscape 工程；用独立测试文档/文件，必要时请用户打开交付副本反馈截图。若需要重导，用新文件名或先确认旧文件未被占用，避免用户误开旧的错误版本。

### 5.4 常见坑（本节专用）

- Hew 里代理位置正常 ≠ 导出后 Enscape 位置正常：先查 `world_pose` 与 SKP `matrix` 是否非单位。世界坐标烘进定义、identity 实例 = Enscape 全部堆到原点并恢复原始大小。
- 属性放在实例上 ≠ Enscape 识别：必须在导出的 SKP **definition** 上看到 `Enscape.Asset`。用 `enscape_export_skp`，不要只调 `hew.doc.export`。
- 一个 Outline 资产拆成多片时只给最外层组件挂链；否则 Enscape 会产生多份完整高模。
- `Outline` 是碰撞/轮廓近似壳体（甚至多片不水密），不是源精细模型；在报告里说清“代理为近似占位，高模由 Enscape 按 Id 在线替换”，不要宣称导出了原始高模。
