// OpenSKP's instanced builder materialises one rich scene-hierarchy object for
// every placed component.  A 468 MB building can contain half a million of
// those nodes even though the viewer only needs one batch per mesh resource.
// This local augmentation adds an opt-in compact collector and exposes the
// existing texture resolver so the preview exporter can consume the builder's
// scene directly, without a second 650+ MB GLB.  The original builder path is
// left untouched.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MARKER = '/* dsh-su-studio compact instancing v1 */';
const require = createRequire(import.meta.url);
let packageMain;
try {
  packageMain = require.resolve('openskp');
} catch (error) {
  console.error('patch-openskp: install dependencies before running this script');
  throw error;
}
const dist = path.dirname(packageMain);
const target = path.join(dist, 'index.mjs');
if (!fs.existsSync(target)) {
  console.error(`patch-openskp: ${target} is missing; no OpenSKP ESM entry to augment`);
  process.exitCode = 1;
} else {
  let source = fs.readFileSync(target, 'utf8');
  const originalSource = source;
  if (!source.includes(MARKER)) {
    const startMarker = '  function walk2(defId, currentMatrix, parentLayer, inheritedMaterial) {';
    const endCall = '  const rootChildren = walk2("ROOT", identityMat, "Layer0", void 0);';
    const boundsMarker = '  accumulate(sceneHierarchy, [...IDENTITY_GLTF]);';
    const rootOriginMarker = '  const rootCurveResourceId = curveResourceFor("ROOT", "Layer0", rootMeshOrigin);';
    const returnMarker = '    pages: buildPagesFromRaw(parsed)\n  };\n}\n\n// src/thumbnail.ts';
    for (const marker of [startMarker, endCall, boundsMarker, rootOriginMarker, returnMarker, 'export {\n  ALTITUDE_MODES,']) {
      if (!source.includes(marker)) {
        console.error(`patch-openskp: expected OpenSKP source marker not found: ${marker}`);
        process.exitCode = 1;
      }
    }
    if (!process.exitCode) {
      const compactCode = `
  // compactInstances keeps the original rich hierarchy path intact but lets
  // callers skip it.  The single traversal still resolves inherited layers,
  // materials, mesh variants, cycle detection and exact full matrices.
  const compactInstanceBatches = options?.compactInstances ? /* @__PURE__ */ new Map() : null;
  function walkCompact(defId, currentMatrix, parentLayer, inheritedMaterial) {
    const d = defsDict.get(defId);
    if (!d) return;
    for (const inst of d.builder.instances) {
      const refIdx = inst.refIdx;
      const newMatrix = multiplyMatrices(currentMatrix, inst.matrix);
      let lName = parentLayer;
      let instMaterial = inheritedMaterial;
      if (inst.layerId !== null && inst.layerId !== void 0) {
        const ownLayer = layerIdToName.get(inst.layerId);
        lName = ownLayer || parentLayer;
      }
      if (inst.materialId !== null && inst.materialId !== void 0) {
        const matName = materialIdToName.get(inst.materialId);
        if (matName !== void 0) {
          const mat = materialsMap.get(matName) ?? materialsByFolder.get(matName);
          if (mat) instMaterial = mat;
        }
      }
      instanceCounter.count++;
      if (instanceCounter.count % PROGRESS_INTERVAL === 0) {
        emitProgress(options, "build_scene", instanceCounter.count, instanceCounter.count);
        emitLog(options, "debug", \`Processed \${instanceCounter.count} placed instances\`);
      }
      if (activeDefinitions.has(refIdx)) {
        throw new SkpParseError("Recursive component definition", { stage: "build_scene", definitionId: refIdx });
      }
      activeDefinitions.add(refIdx);
      walkCompact(refIdx, newMatrix, lName, instMaterial);
      activeDefinitions.delete(refIdx);
      const meshRid = meshResourceFor(refIdx, instMaterial, lName);
      if (meshRid !== void 0) {
        const meshOrigin = resourceOriginById.get(meshRid) ?? [0, 0, 0];
        let nodeMatrix = toGltfMatrix(newMatrix);
        if (hasOrigin(meshOrigin)) nodeMatrix = mul4(nodeMatrix, translation4(meshOrigin));
        let bucket = compactInstanceBatches.get(meshRid);
        if (!bucket) { bucket = []; compactInstanceBatches.set(meshRid, bucket); }
        for (let entry = 0; entry < 16; entry++) bucket.push(nodeMatrix[entry]);
      }
    }
  }
`;
      source = source.replace(startMarker, `${compactCode}${startMarker}`);
      source = source.replace(endCall, `  if (compactInstanceBatches) walkCompact("ROOT", identityMat, "Layer0", void 0);\n  const rootChildren = compactInstanceBatches ? [] : walk2("ROOT", identityMat, "Layer0", void 0);`);
      source = source.replace(rootOriginMarker, `${rootOriginMarker}\n  if (compactInstanceBatches && rootMeshResourceId !== void 0) {\n    const rootMatrix = hasOrigin(rootMeshOrigin) ? translation4(rootMeshOrigin) : [...IDENTITY_GLTF];\n    let bucket = compactInstanceBatches.get(rootMeshResourceId);\n    if (!bucket) { bucket = []; compactInstanceBatches.set(rootMeshResourceId, bucket); }\n    for (let entry = 0; entry < 16; entry++) bucket.push(rootMatrix[entry]);\n  }`);
      source = source.replace(boundsMarker, `  if (compactInstanceBatches) {\n    for (const [resourceId, matrices] of compactInstanceBatches) {\n      const box = localBox(resourceId);\n      if (!box) continue;\n      for (let m = 0; m < matrices.length; m += 16) {\n        for (let c = 0; c < 8; c++) {\n          const x = c & 1 ? box.max[0] : box.min[0];\n          const y = c & 2 ? box.max[1] : box.min[1];\n          const z = c & 4 ? box.max[2] : box.min[2];\n          const wx = matrices[m] * x + matrices[m + 4] * y + matrices[m + 8] * z + matrices[m + 12];\n          const wy = matrices[m + 1] * x + matrices[m + 5] * y + matrices[m + 9] * z + matrices[m + 13];\n          const wz = matrices[m + 2] * x + matrices[m + 6] * y + matrices[m + 10] * z + matrices[m + 14];\n          if (wx < bMin[0]) bMin[0] = wx;\n          if (wy < bMin[1]) bMin[1] = wy;\n          if (wz < bMin[2]) bMin[2] = wz;\n          if (wx > bMax[0]) bMax[0] = wx;\n          if (wy > bMax[1]) bMax[1] = wy;\n          if (wz > bMax[2]) bMax[2] = wz;\n        }\n      }\n    }\n  } else accumulate(sceneHierarchy, [...IDENTITY_GLTF]);`);
      source = source.replace(returnMarker, `    pages: buildPagesFromRaw(parsed),\n    ...(compactInstanceBatches ? { instanceBatches: compactInstanceBatches } : {})\n  };\n}\n\n// src/thumbnail.ts`);
      source = source.replace('export {\n  ALTITUDE_MODES,', 'export {\n  ALTITUDE_MODES,\n  resolveGltfTextures,');
      source = `${MARKER}\n${source}`;
    }
  }
  if (!process.exitCode) {
    const bakeCall = `  const bakedSceneTextures = bakeSceneTextures(
    textures,
    gltfMaterials,
    options?.onLog,
    options?.imageCodec
  );`;
    const deferredBakeCall = `  const bakedSceneTextures = options?.deferTextureBake ? { textures, materials: gltfMaterials } : bakeSceneTextures(
    textures,
    gltfMaterials,
    options?.onLog,
    options?.imageCodec
  );`;
    if (source.includes(bakeCall)) {
      source = source.replaceAll(bakeCall, deferredBakeCall);
    } else if (!source.includes('const bakedSceneTextures = options?.deferTextureBake')) {
      console.error('patch-openskp: expected instanced-scene texture bake call not found');
      process.exitCode = 1;
    }
  }
  if (!process.exitCode && !source.includes('\n  colorizeImageU8,')) {
    const exportMarker = 'export {\n  ALTITUDE_MODES,\n  resolveGltfTextures,';
    if (!source.includes(exportMarker)) {
      console.error('patch-openskp: expected helper export list not found');
      process.exitCode = 1;
    } else {
      source = source.replace(exportMarker, `${exportMarker}\n  colorizeImageU8,\n  decodePngRgba,`);
    }
  }
  if (!process.exitCode && !source.includes('...(tex.previewTint ? { previewTint: tex.previewTint } : {})')) {
    const plainPush = '    outTextures.push({ data: bytes, mimeType: tex.mimeType, filename: tex.filename });';
    if (!source.includes(plainPush)) {
      console.error('patch-openskp: expected resolved-texture copy not found');
      process.exitCode = 1;
    } else {
      source = source.replace(plainPush, '    outTextures.push({ data: bytes, mimeType: tex.mimeType, filename: tex.filename, ...(tex.previewTint ? { previewTint: tex.previewTint } : {}) });');
    }
  }
  if (!process.exitCode) {
    if (source !== originalSource) {
      fs.writeFileSync(target, source);
      console.log(`patch-openskp: augmented ${target}`);
    } else {
      console.log('patch-openskp: already applied');
    }
  }
}
