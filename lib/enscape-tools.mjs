/**
 * DSH tools for the offline Enscape proxy catalog.
 * The catalog lives beside the SKP/Hew host plugin so the same agent that
 * edits a Hew document can search, look at a preview, and place a proxy block.
 */

const OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
};

function errorValue(error) {
  return {
    ok: false,
    error: {
      code: error?.code || 'tool_failed',
      message: error?.message || String(error),
    },
  };
}

async function runTool(fn) {
  try {
    return await fn();
  } catch (error) {
    return errorValue(error);
  }
}

export const ENSCAPE_TOOL_NAMES = Object.freeze({
  status: 'enscape_status',
  search: 'enscape_search',
  get: 'enscape_get_asset',
  insert: 'enscape_insert_proxy',
  export: 'enscape_export_skp',
});

/**
 * Register five global tools. Returns one disposer that unregisters all of
 * them. Safe to call with a minimal mock tools service in unit tests.
 */
export function registerEnscapeTools(tools, library, { logger = console } = {}) {
  if (!tools || typeof tools.register !== 'function') {
    logger?.warn?.('[enscape] DSH tools service is unavailable; proxy tools were not registered');
    return () => {};
  }
  const disposers = [];
  const register = (definition) => {
    const dispose = tools.register(definition);
    if (typeof dispose === 'function') disposers.push(dispose);
  };
  try {
    register({
      name: ENSCAPE_TOOL_NAMES.status,
      description: '查看离线 Enscape 资源库代理目录状态：资源库路径、已索引资产数、可用的缩略图、轮廓低模和包围盒数量。只读，不修改模型；第一次索引大资源库时可能需要几十秒。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      output: OUTPUT,
      timeoutMs: 300000,
      isConcurrencySafe: () => true,
      execute: () => runTool(async () => ({ ok: true, ...(await library.status()) })),
    });

    register({
      name: ENSCAPE_TOOL_NAMES.search,
      description: '搜索离线的 Enscape 资源库（默认 E:\\Enscape离线资源库）。支持中文/英文名称、标签、描述关键词，可按中文分类筛选。返回 assetId、名称、分类、尺寸（米，宽×高×深）、源预览图路径 previewPath（可交给 read_image 看实物缩略图）以及 Outline 轮廓的点/面数量。默认代理是由 Outline 重建的低模轮廓（非源精细网格）；资源库的 ENS_buffer 仍加密，不会解密原始模型。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string', description: '关键词；空格分隔表示同时包含，留空则按分类浏览' },
          category: { type: 'string', description: '中文分类名（例如：植物、家具、人物、车辆），子串匹配' },
          limit: { type: 'integer', minimum: 1, maximum: 20, description: '返回条数，默认 8' },
          offset: { type: 'integer', minimum: 0, description: '分页偏移，默认 0' },
          refresh: { type: 'boolean', description: '资源库内容变动后重建索引，默认 false' },
        },
      },
      output: OUTPUT,
      timeoutMs: 300000,
      isConcurrencySafe: () => true,
      execute: (args) => runTool(async () => ({ ok: true, ...(await library.search(args || {})) })),
    });

    register({
      name: ENSCAPE_TOOL_NAMES.get,
      description: '按 assetId 获取一个离线 Enscape 资产的代理元数据：名称、分类、标签、包围盒尺寸（米）、Outline 低模轮廓规模、默认 proxyKind 和缩略图 previewPath。若需要知道实际外观，请用 read_image 打开 previewPath。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['assetId'],
        properties: {
          assetId: { type: 'string', description: 'enscape_search 返回的 UUID' },
        },
      },
      output: OUTPUT,
      timeoutMs: 30000,
      isConcurrencySafe: () => true,
      execute: (args) => runTool(async () => {
        const asset = await library.getAsset(args?.assetId);
        if (!asset) {
          return { ok: false, error: { code: 'unknown_asset', message: `资源库中没有这个 assetId：${args?.assetId}` } };
        }
        return { ok: true, asset };
      }),
    });

    register({
      name: ENSCAPE_TOOL_NAMES.insert,
      description: '把一个离线 Enscape 资产作为近似代理插入当前打开的 Hew 文档。默认 shape=outline：从资产元数据的低模 Outline 重建可辨识的大概轮廓（米制、按包围盒居中落地，可缩放/绕 Z 旋转），用缩略图代表色上色并打 Enscape代理 标签；比纯方块更像原物，但不是解密的源精细网格。多块轮廓会装进同一个组件实例，且只有最外层实例带 Enscape.Asset，避免导出后被重复替换成多份高模；导入与分组上色是两个撤销步骤。若资产没有可用 Outline，或显式 shape=box，则生成单个按 glTF 包围盒的实心方块（一步事务）。对象同时带上 Enscape.Asset 的 Id/Source 属性；对包含这些代理的 Hew 文档调用 enscape_export_skp 导出 SKP 后，Enscape 会用该资产的在线高模替换低模轮廓。先用 enscape_search 找 assetId、用 read_image 看 previewPath；插入后可用 Hew 查询/快照检查。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['assetId'],
        properties: {
          assetId: { type: 'string', description: '要插入的资产 UUID（来自 enscape_search）' },
          position: {
            type: 'array',
            items: { type: 'number' },
            minItems: 3,
            maxItems: 3,
            description: 'Hew 世界坐标 [x,y,z]（米）；z 是代理底面高度，默认 [0,0,0]',
          },
          scale: { type: 'number', minimum: 0.001, maximum: 100, description: '尺寸倍率，默认 1' },
          rotationDeg: { type: 'number', description: '绕竖直 Z 轴旋转角度（度），默认 0' },
          shape: {
            type: 'string',
            enum: ['outline', 'box'],
            description: 'outline=默认，元数据 Outline 重建的低模轮廓代理（不是源精细网格）；box=按 glTF 包围盒的单块实心方块',
          },
          appearance: {
            type: 'string',
            enum: ['preview', 'color', 'plain'],
            description: 'color=缩略图提取的代表色（默认，干净的体块）；preview=把缩略图包成材质（保留图案但会拉伸/重复）；plain=中性灰',
          },
          document: { type: 'string', description: '可选：目标 Hew 文档 id/路径/标题；不填则用前台打开的文档' },
          zoom: { type: 'boolean', description: '插入后是否缩放视图以显示全部可见几何，默认 true' },
        },
      },
      output: OUTPUT,
      timeoutMs: 180000,
      isConcurrencySafe: () => false,
      execute: (args, exec) => runTool(async () => {
        const payload = { ...(args || {}) };
        if (payload.zoom === undefined) payload.zoom = true;
        const inserted = await library.insertProxy(payload, { signal: exec?.signal });
        return inserted;
      }),
    });

    register({
      name: ENSCAPE_TOOL_NAMES.export,
      description: '把当前 Hew 文档通过 hew.doc.export 导出为 SKP，并自动把代理外层实例上的 Enscape.Asset(Id, Source=REMOTE) 提升写入其组件定义，使 Enscape 能识别这些低模轮廓并用同一资产的高模替换。只推荐用于包含 enscape_insert_proxy 插入的代理的文档；普通文档也会正常导出但不会发生属性改写。path 须为绝对 .skp 路径；默认不覆盖已有文件。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['path'],
        properties: {
          path: { type: 'string', description: '要写入的绝对 SKP 路径（必须以 .skp 结尾）' },
          overwrite: { type: 'boolean', description: '目标已存在时是否允许覆盖，默认 false' },
          document: { type: 'string', description: '可选：要导出的 Hew 文档 id/路径/标题；不填则用前台打开的文档' },
        },
      },
      output: OUTPUT,
      timeoutMs: 180000,
      isConcurrencySafe: () => false,
      execute: (args, exec) => runTool(async () => await library.exportSkp(args || {}, { signal: exec?.signal })),
    });
  } catch (error) {
    for (const dispose of disposers.reverse()) {
      try { dispose(); } catch { /* best effort */ }
    }
    throw error;
  }
  return () => {
    for (const dispose of disposers.reverse()) {
      try { dispose(); } catch { /* best effort */ }
    }
    disposers.length = 0;
  };
}
