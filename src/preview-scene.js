/**
 * Presentation-only scene fixes for preview GLBs. Nothing here changes the
 * bytes on disk or the structure audit: both helpers only edit the in-memory
 * three.js graph created for rendering.
 */
import * as THREE from 'three';

function positiveRadius(radius) {
  return Number.isFinite(radius) && radius > 0 ? radius : 1;
}

/**
 * OrbitControls works in scene units, so fixed metre limits cannot serve both
 * a chair and a 2 km site. Let close inspection reach 1/2000th of the fitted
 * bounding sphere while retaining the existing 14x zoom-out allowance.
 */
export function viewerCameraLimits(radius) {
  const r = positiveRadius(radius);
  return {
    minDistance: Math.max(r * 0.0005, 1e-5),
    maxDistance: Math.max(r * 14, 0.01),
  };
}

/**
 * Keep the near plane proportionally in front of the camera as it approaches
 * a surface. A fixed near plane at the original fit distance would clip the
 * model exactly when the new close-zoom range becomes useful. Far and near
 * stay proportional to the visible scale to preserve depth-buffer precision.
 */
export function viewerClipPlanes(radius, targetDistance) {
  const r = positiveRadius(radius);
  const distance = Number.isFinite(targetDistance) && targetDistance > 0 ? targetDistance : r;
  const fitNear = Math.max(r * 0.005, 0.0001);
  const near = Math.min(Math.max(distance * 0.02, r * 0.000015), fitNear);
  const far = Math.max(distance + r * 5, 1e-4);
  return { near, far };
}

/**
 * Zoom toward a point on the model without turning the camera. Scaling the
 * camera and orbit target by the same factor about the picked point keeps the
 * camera-to-target direction (and therefore the view orientation) unchanged,
 * while the picked point keeps its screen position. Unlike a raycast dolly,
 * the camera can approach the anchor but never move past it, even when the
 * picked surface is much shallower than the original camera-to-target distance.
 * Distance limits are applied before scaling so both points stay in sync.
 */
export function anchoredZoomPose(cameraPosition, target, anchor, factor, minDistance, maxDistance) {
  if (!(Number.isFinite(factor) && factor > 0)) return null;
  const distance = cameraPosition.distanceTo(target);
  if (!(Number.isFinite(distance) && distance > 1e-12)) return null;
  const min = Number.isFinite(minDistance) && minDistance > 0 ? minDistance : Number.MIN_VALUE;
  const max = Number.isFinite(maxDistance) && maxDistance > min ? maxDistance : Math.max(min, distance * 14);
  const scale = Math.min(max, Math.max(min, distance * factor)) / distance;
  return {
    position: cameraPosition.clone().sub(anchor).multiplyScalar(scale).add(anchor),
    target: target.clone().sub(anchor).multiplyScalar(scale).add(anchor),
  };
}

/** Match OrbitControls' wheel sensitivity, including its zoom-in/zoom-out direction. */
export function viewerWheelZoomFactor(deltaY, zoomSpeed = 1.8) {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 1;
  const speed = Number.isFinite(zoomSpeed) && zoomSpeed > 0 ? zoomSpeed : 1;
  const step = Math.pow(0.95, speed * Math.abs(deltaY) * 0.01);
  return deltaY < 0 ? step : 1 / step;
}

export function previewRootOf(modelRoot) {
  if (modelRoot.children.length === 1 && modelRoot.children[0].children.length > 0) return modelRoot.children[0];
  return modelRoot;
}

/**
 * Keep the camera on something a person can actually see.
 *
 * Some SketchUp placements arrive with a translation that is roughly 100× too
 * large: the component itself is normal-sized, but sits hundreds of metres
 * away from an otherwise compact model. Fitting the union of all geometry then
 * turns every building into a sub-pixel speck. Only recover a single, strongly
 * isolated branch when the 1/100 translation correction brings it back beside
 * the rest of the model; otherwise leave it alone and merely exclude an
 * implausible outlier from the camera fit. This changes the preview scene
 * graph only, never the bytes on disk.
 */
export function frameablePreviewBox(modelRoot) {
  modelRoot.updateMatrixWorld(true);
  const root = previewRootOf(modelRoot);
  const records = [];
  for (const object of root.children) {
    const box = new THREE.Box3().setFromObject(object);
    if (box.isEmpty()) continue;
    const diagonal = box.getSize(new THREE.Vector3()).length();
    if (Number.isFinite(diagonal) && diagonal > 0) records.push({ object, box, diagonal });
  }
  const whole = new THREE.Box3().setFromObject(modelRoot);
  const wholeDiagonal = whole.getSize(new THREE.Vector3()).length();
  let normalized = 0;
  if (records.length >= 3 && Number.isFinite(wholeDiagonal) && wholeDiagonal > 0) {
    for (let i = 0; i < records.length; i += 1) {
      const candidate = records[i];
      const others = new THREE.Box3();
      for (let j = 0; j < records.length; j += 1) if (j !== i) others.union(records[j].box);
      if (others.isEmpty()) continue;
      const othersDiagonal = others.getSize(new THREE.Vector3()).length();
      const gap = candidate.box.getCenter(new THREE.Vector3()).distanceTo(others.getCenter(new THREE.Vector3()));
      if (!Number.isFinite(gap) || gap <= 10 * Math.max(othersDiagonal, candidate.diagonal)) continue;
      if (!candidate.object.position.toArray().every(Number.isFinite) || candidate.object.position.lengthSq() === 0) continue;
      const originalPosition = candidate.object.position.clone();
      candidate.object.position.multiplyScalar(0.01);
      candidate.object.updateMatrixWorld(true);
      const moved = new THREE.Box3().setFromObject(candidate.object);
      const movedGap = moved.getCenter(new THREE.Vector3()).distanceTo(others.getCenter(new THREE.Vector3()));
      const combinedDiagonal = others.clone().union(moved).getSize(new THREE.Vector3()).length();
      const recovered = Number.isFinite(combinedDiagonal)
        && movedGap <= 1.5 * Math.max(othersDiagonal, candidate.diagonal)
        && combinedDiagonal <= wholeDiagonal * 0.25;
      if (recovered) {
        normalized = 1;
        break;
      }
      candidate.object.position.copy(originalPosition);
      candidate.object.updateMatrixWorld(true);
    }
  }
  modelRoot.updateMatrixWorld(true);

  // If recovery was not justified, still avoid framing outside a lone distant
  // branch. Genuine multi-building layouts have neighbours, so none of their
  // branches qualify as isolated.
  const framed = new THREE.Box3().setFromObject(modelRoot);
  let omitted = 0;
  if (records.length >= 3) {
    const kept = [];
    for (let i = 0; i < records.length; i += 1) {
      const candidate = records[i];
      const box = new THREE.Box3().setFromObject(candidate.object);
      const others = new THREE.Box3();
      for (let j = 0; j < records.length; j += 1) if (j !== i) others.union(new THREE.Box3().setFromObject(records[j].object));
      if (others.isEmpty()) { kept.push(box); continue; }
      const gap = box.getCenter(new THREE.Vector3()).distanceTo(others.getCenter(new THREE.Vector3()));
      const scale = Math.max(others.getSize(new THREE.Vector3()).length(), candidate.diagonal);
      if (gap > 12 * scale) omitted += 1;
      else kept.push(box);
    }
    if (omitted > 0 && kept.length > 0) {
      framed.makeEmpty();
      for (const box of kept) framed.union(box);
    }
  }
  return { box: framed, normalized, omitted };
}

/**
 * GLTFLoader represents every node × primitive as its own Mesh, even though
 * OpenSKP's instanced GLB shares one geometry per definition. A typical model
 * with a few thousand repeated components therefore costs thousands of draw
 * calls. Fold opaque, single-material duplicates into THREE.InstancedMesh
 * batches; transparent draws stay untouched because their ordering is
 * depth-sensitive.
 */
export function batchOpaqueInstances(modelRoot) {
  modelRoot.updateMatrixWorld(true);
  const rootInverse = new THREE.Matrix4().copy(modelRoot.matrixWorld).invert();
  const groups = new Map();
  let sourceMeshes = 0;
  let triangles = 0;
  modelRoot.traverse((object) => {
    if (!object.isMesh || object.isInstancedMesh || object.isSkinnedMesh) return;
    if (!object.geometry || !object.material || Array.isArray(object.material)) return;
    if (!object.geometry.attributes || !object.geometry.attributes.position) return;
    if (object.morphTargetInfluences && object.morphTargetInfluences.length > 0) return;
    if (object.renderOrder !== 0) return;
    for (let ancestor = object; ancestor && ancestor !== modelRoot.parent; ancestor = ancestor.parent) {
      if (ancestor.visible === false) return;
    }
    const material = object.material;
    if (material.transparent || material.opacity < 1 || material.depthWrite === false) return;
    const key = `${object.geometry.uuid}\u0000${material.uuid}`;
    let group = groups.get(key);
    if (!group) {
      group = { geometry: object.geometry, material, entries: [] };
      groups.set(key, group);
    }
    sourceMeshes += 1;
    group.entries.push({ object, matrix: new THREE.Matrix4().copy(object.matrixWorld) });
  });
  let batches = 0;
  let batchedMeshes = 0;
  for (const group of groups.values()) {
    if (group.entries.length < 2) continue;
    const count = group.entries.length;
    let batch;
    try {
      batch = new THREE.InstancedMesh(group.geometry, group.material, count);
    } catch {
      continue;
    }
    for (let i = 0; i < count; i += 1) {
      const matrix = group.entries[i].matrix.premultiply(rootInverse);
      batch.setMatrixAt(i, matrix);
    }
    batch.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    batch.instanceMatrix.needsUpdate = true;
    batch.frustumCulled = true;
    batch.name = `skp-instanced-batch-${batches}`;
    batch.matrixAutoUpdate = false;
    batch.matrix.identity();
    batch.updateMatrix();
    batch.computeBoundingBox();
    batch.computeBoundingSphere();
    const vertexCount = group.geometry.index ? group.geometry.index.count : group.geometry.attributes.position.count;
    triangles += Math.round(vertexCount / 3) * count;
    for (const entry of group.entries) {
      entry.object.removeFromParent();
    }
    modelRoot.add(batch);
    batches += 1;
    batchedMeshes += count;
  }
  modelRoot.updateMatrixWorld(true);
  return { sourceMeshes, batches, batchedMeshes, triangles };
}

function geometryTriangleCount(geometry) {
  const position = geometry && geometry.attributes && geometry.attributes.position;
  if (!position) return 0;
  const count = geometry.index ? geometry.index.count : position.count;
  return Math.floor(count / 3);
}

function isInteractionMaterial(material) {
  return Boolean(
    material
    && !Array.isArray(material)
    && material.visible !== false
    && !material.transparent
    && material.opacity >= 1
    && material.depthWrite !== false
    && 'wireframe' in material,
  );
}

/**
 * Build a presentation-only wireframe LOD for orbiting a very large model.
 *
 * Only complete placements are kept, so every wireframe component stays
 * connected. If even one copy of each mesh exceeds the budget, no preview is
 * built and the caller keeps showing the full model. The result is never
 * written to disk or used for picking, measuring, or export.
 */
export function createInteractionPreview(modelRoot, options = {}) {
  const budgetTriangles = Math.max(1, Math.floor(Number.isFinite(options.budgetTriangles) ? options.budgetTriangles : 4000000));
  const minimumSourceTriangles = Math.max(1, Number.isFinite(options.minimumSourceTriangles) ? options.minimumSourceTriangles : 2000000);
  const candidates = [];
  let sourceTriangles = 0;
  let skippedMeshes = 0;
  let skippedTriangles = 0;
  modelRoot.updateMatrixWorld(true);
  modelRoot.traverse((object) => {
    if (!object.isMesh || object.isSkinnedMesh) return;
    if (!object.geometry || !object.geometry.attributes || !object.geometry.attributes.position) return;
    if (object.morphTargetInfluences && object.morphTargetInfluences.length > 0) return;
    for (let ancestor = object; ancestor && ancestor !== modelRoot.parent; ancestor = ancestor.parent) {
      if (ancestor.visible === false) return;
    }
    const triangles = geometryTriangleCount(object.geometry);
    if (!(triangles > 0)) return;
    const count = object.isInstancedMesh ? Math.max(0, Math.floor(object.count)) : 1;
    if (count === 0) return;
    const placedTriangles = triangles * count;
    if (!isInteractionMaterial(object.material)) {
      skippedMeshes += 1;
      skippedTriangles += placedTriangles;
      return;
    }
    candidates.push({ object, geometry: object.geometry, material: object.material, triangles, count, placedTriangles });
    sourceTriangles += placedTriangles;
  });
  if (candidates.length === 0 || sourceTriangles < minimumSourceTriangles || sourceTriangles <= budgetTriangles) return null;
  const uniqueTriangles = candidates.reduce((sum, candidate) => sum + candidate.triangles, 0);
  if (uniqueTriangles > budgetTriangles) return null;

  const root = new THREE.Group();
  root.name = 'skp-interaction-preview';
  root.visible = false;
  const originalWireframe = new Map();
  let proxyTriangles = 0;
  let proxyMeshes = 0;
  let proxyInstances = 0;
  const sourceInstances = candidates.reduce((sum, candidate) => sum + candidate.count, 0);
  // Many architectural models repeat a small set of detailed components.
  // Thin complete placements so every displayed copy keeps its connected
  // geometry and its original material and placement colors.
  const extraInstanceRatio = sourceTriangles > uniqueTriangles
    ? (budgetTriangles - uniqueTriangles) / (sourceTriangles - uniqueTriangles)
    : 1;
  for (const candidate of candidates) {
    const keep = Math.max(1, Math.min(candidate.count, 1 + Math.floor(extraInstanceRatio * (candidate.count - 1))));
    let proxy;
    if (candidate.object.isInstancedMesh) {
      proxy = new THREE.InstancedMesh(candidate.geometry, candidate.material, keep);
      if (keep === candidate.count) {
        proxy.instanceMatrix = candidate.object.instanceMatrix;
        if (candidate.object.instanceColor) proxy.instanceColor = candidate.object.instanceColor;
      } else {
        const source = candidate.object.instanceMatrix;
        const matrices = new Float32Array(keep * 16);
        for (let instance = 0; instance < keep; instance += 1) {
          const sourceIndex = Math.floor((instance + 0.5) * candidate.count / keep);
          matrices.set(source.array.subarray(sourceIndex * 16, sourceIndex * 16 + 16), instance * 16);
        }
        proxy.instanceMatrix = new THREE.InstancedBufferAttribute(matrices, 16);
        if (candidate.object.instanceColor) {
          const color = candidate.object.instanceColor;
          const colors = new color.array.constructor(keep * color.itemSize);
          for (let instance = 0; instance < keep; instance += 1) {
            const sourceIndex = Math.floor((instance + 0.5) * candidate.count / keep);
            for (let component = 0; component < color.itemSize; component += 1) {
              colors[instance * color.itemSize + component] = color.array[sourceIndex * color.itemSize + component];
            }
          }
          proxy.instanceColor = new THREE.InstancedBufferAttribute(colors, color.itemSize, color.normalized === true);
        }
      }
      proxy.computeBoundingBox();
      proxy.computeBoundingSphere();
    } else {
      proxy = new THREE.Mesh(candidate.geometry, candidate.material);
    }
    proxy.name = `skp-interaction-preview-${proxyMeshes}`;
    proxy.matrixAutoUpdate = false;
    proxy.matrix.copy(candidate.object.matrixWorld);
    proxy.matrixWorldNeedsUpdate = true;
    proxy.frustumCulled = true;
    root.add(proxy);
    proxyMeshes += 1;
    proxyInstances += keep;
    proxyTriangles += candidate.triangles * keep;
    if (!originalWireframe.has(candidate.material)) originalWireframe.set(candidate.material, candidate.material.wireframe === true);
  }
  root.updateMatrixWorld(true);
  return {
    root,
    originalWireframe,
    stats: {
      sourceMeshes: candidates.length,
      sourceTriangles,
      sourceInstances,
      proxyMeshes,
      proxyInstances,
      proxyTriangles,
      budgetTriangles,
      skippedMeshes,
      skippedTriangles,
    },
  };
}

export function setInteractionPreviewWireframe(preview, active) {
  if (!preview) return;
  for (const [material, originalValue] of preview.originalWireframe) {
    if ('wireframe' in material) material.wireframe = active ? true : originalValue;
  }
}

export function disposeInteractionPreview(preview) {
  if (!preview) return;
  if (preview.root && preview.root.parent) preview.root.parent.remove(preview.root);
  setInteractionPreviewWireframe(preview, false);
}
