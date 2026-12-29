import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  previewRootOf, frameablePreviewBox, batchOpaqueInstances,
  viewerCameraLimits, viewerClipPlanes, anchoredZoomPose, viewerWheelZoomFactor,
  createInteractionPreview, setInteractionPreviewWireframe, disposeInteractionPreview,
} from '../src/preview-scene.js';

function boxMesh(x, material = new THREE.MeshBasicMaterial()) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
  mesh.position.x = x;
  mesh.updateMatrixWorld(true);
  return mesh;
}

test('previewRootOf unwraps a single generated root', () => {
  const model = new THREE.Group();
  const wrapper = new THREE.Group();
  const content = new THREE.Group();
  model.add(wrapper);
  wrapper.add(content);
  assert.equal(previewRootOf(model), wrapper);
  assert.equal(previewRootOf(content), content);
});

test('frameablePreviewBox recovers a 100x misplaced branch only when justified', () => {
  const model = new THREE.Group();
  const near = boxMesh(0);
  const neighbour = boxMesh(1.5);
  const outlier = boxMesh(400);
  model.add(near, neighbour, outlier);
  const placement = frameablePreviewBox(model);
  assert.equal(placement.normalized, 1);
  assert.equal(placement.omitted, 0);
  assert.ok(Math.abs(outlier.position.x - 4) < 1e-9);
  assert.equal(near.position.x, 0);
  assert.equal(neighbour.position.x, 1.5);
  assert.ok(Math.abs(placement.box.max.x - 4.5) < 1e-6);
});

test('frameablePreviewBox leaves a plausible compact layout untouched', () => {
  const model = new THREE.Group();
  model.add(boxMesh(0), boxMesh(1.5), boxMesh(3.5));
  const placement = frameablePreviewBox(model);
  assert.equal(placement.normalized, 0);
  assert.equal(placement.omitted, 0);
  assert.ok(Math.abs(placement.box.max.x - 4) < 1e-6);
});

test('frameablePreviewBox leaves an unrecoverable branch in place but out of the camera fit', () => {
  const model = new THREE.Group();
  model.add(boxMesh(0), boxMesh(1.5), boxMesh(10000));
  const placement = frameablePreviewBox(model);
  assert.equal(placement.normalized, 0);
  assert.equal(placement.omitted, 1);
  assert.equal(model.children[2].position.x, 10000, 'failed recovery is rolled back');
  assert.ok(Math.abs(placement.box.max.x - 2) < 1e-6);
});

test('batchOpaqueInstances folds shared opaque meshes and preserves transforms', () => {
  const model = new THREE.Group();
  const wrapper = new THREE.Group();
  wrapper.position.x = 5;
  model.add(wrapper);
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const material = new THREE.MeshBasicMaterial();
  const transparent = new THREE.MeshBasicMaterial({ transparent: true });
  const ownMaterial = new THREE.MeshBasicMaterial();
  const first = new THREE.Mesh(geometry, material);
  const second = new THREE.Mesh(geometry, material);
  second.position.x = 2;
  const clear = new THREE.Mesh(geometry, transparent);
  clear.position.x = -2;
  const single = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), ownMaterial);
  single.position.y = 3;
  wrapper.add(first, second, clear, single);

  const stats = batchOpaqueInstances(model);
  assert.deepEqual(stats, { sourceMeshes: 3, batches: 1, batchedMeshes: 2, triangles: 24 });
  const batches = [];
  model.traverse((object) => { if (object.isInstancedMesh) batches.push(object); });
  assert.equal(batches.length, 1);
  assert.equal(batches[0].count, 2);
  assert.equal(batches[0].parent, model);
  const matrix = new THREE.Matrix4();
  batches[0].getMatrixAt(0, matrix);
  assert.ok(Math.abs(matrix.elements[12] - 5) < 1e-6);
  batches[0].getMatrixAt(1, matrix);
  assert.ok(Math.abs(matrix.elements[12] - 7) < 1e-6);
  assert.ok(batches[0].boundingBox);
  assert.ok(Math.abs(batches[0].boundingBox.min.x - 4.5) < 1e-6);
  assert.ok(Math.abs(batches[0].boundingBox.max.x - 7.5) < 1e-6);
  wrapper.updateMatrixWorld(true);
  const remaining = [];
  wrapper.traverse((object) => { if (object.isMesh && !object.isInstancedMesh) remaining.push(object); });
  assert.deepEqual(remaining, [clear, single], 'transparent and single-use meshes are never batched');
});

test('viewerCameraLimits allow close inspection proportionally at every model scale', () => {
  const site = viewerCameraLimits(1800);
  const chair = viewerCameraLimits(1);
  assert.ok(Math.abs(site.minDistance - 0.9) < 1e-9);
  assert.ok(Math.abs(chair.minDistance - 0.0005) < 1e-12);
  assert.ok(site.minDistance < 1800 * 0.12 / 100, 'site model can zoom at least 100x closer than the old fixed limit');
  assert.ok(Math.abs(site.maxDistance - 25200) < 1e-9);
  assert.ok(Math.abs(chair.maxDistance - 14) < 1e-12);
  assert.ok(viewerCameraLimits(0.001).minDistance >= 1e-5, 'degenerately tiny scenes retain a positive finite limit');
  assert.equal(viewerCameraLimits(NaN).minDistance, viewerCameraLimits(1).minDistance);
});

test('viewerClipPlanes follow close zoom without clipping the target or sacrificing fit-scale depth', () => {
  const radius = 1800;
  const fit = viewerClipPlanes(radius, 5600);
  const limits = viewerCameraLimits(radius);
  const closest = viewerClipPlanes(radius, limits.minDistance);
  assert.ok(Math.abs(fit.near - 9) < 1e-9);
  assert.ok(Math.abs(fit.far - 14600) < 1e-9);
  assert.ok(closest.near < limits.minDistance * 0.05, 'near plane stays well in front of the orbit target');
  assert.ok(closest.far >= limits.minDistance + radius, 'the complete model stays inside the far plane');
  assert.ok(closest.far / closest.near < 1e6, 'depth-buffer ratio remains bounded at macro scale');
  assert.ok(Math.abs(closest.far - (limits.minDistance + radius * 5)) < 1e-6);
  const farthest = viewerClipPlanes(radius, limits.maxDistance);
  assert.ok(farthest.near >= fit.near, 'near plane never grows beyond the original fit near');
  assert.ok(farthest.far >= limits.maxDistance + radius);
});

test('anchoredZoomPose keeps the camera direction and the picked point fixed on screen', () => {
  const camera = new THREE.PerspectiveCamera(38, 1.5, 0.01, 10000);
  const target = new THREE.Vector3(4, -2, 7);
  camera.position.set(18, 11, 24);
  camera.lookAt(target);
  camera.updateMatrixWorld(true);
  const anchor = new THREE.Vector3(1.2, 0.5, 2.4);
  const before = anchor.clone().project(camera);
  const directionBefore = target.clone().sub(camera.position).normalize();
  const targetDistanceBefore = camera.position.distanceTo(target);
  const anchorDistanceBefore = camera.position.distanceTo(anchor);
  const pose = anchoredZoomPose(camera.position, target, anchor, 0.4, 0.5, 500);
  assert.ok(pose);
  camera.position.copy(pose.position);
  camera.lookAt(pose.target);
  camera.updateMatrixWorld(true);
  const after = anchor.clone().project(camera);
  assert.ok(Math.abs(after.x - before.x) < 1e-9);
  assert.ok(Math.abs(after.y - before.y) < 1e-9);
  const directionAfter = pose.target.clone().sub(pose.position).normalize();
  assert.ok(directionBefore.distanceTo(directionAfter) < 1e-9, 'view axis must not turn');
  assert.ok(Math.abs(pose.position.distanceTo(pose.target) - targetDistanceBefore * 0.4) < 1e-6);
  assert.ok(Math.abs(pose.position.distanceTo(anchor) - anchorDistanceBefore * 0.4) < 1e-6);
  assert.ok(pose.position.distanceTo(anchor) < anchorDistanceBefore);
});

test('anchoredZoomPose respects zoom limits and rejects invalid input', () => {
  const camera = new THREE.Vector3(10, 0, 0);
  const target = new THREE.Vector3(0, 0, 0);
  const anchor = new THREE.Vector3(0, 0, 2);
  const anchorDistance = camera.distanceTo(anchor);
  const closest = anchoredZoomPose(camera, target, anchor, 0.0001, 2, 50);
  assert.ok(Math.abs(closest.position.distanceTo(closest.target) - 2) < 1e-9);
  assert.ok(Math.abs(closest.position.distanceTo(anchor) - anchorDistance * 0.2) < 1e-9, 'camera stops short of the anchor');
  assert.ok(closest.position.distanceTo(anchor) > 0);
  const farthest = anchoredZoomPose(camera, target, anchor, 1000, 2, 50);
  assert.ok(Math.abs(farthest.position.distanceTo(farthest.target) - 50) < 1e-9);
  assert.equal(anchoredZoomPose(camera, target, anchor, 0, 2, 50), null);
  assert.equal(anchoredZoomPose(camera, target, anchor, NaN, 2, 50), null);
  assert.equal(anchoredZoomPose(camera, camera, anchor, 0.5, 2, 50), null);
});

test('viewerWheelZoomFactor zooms in for negative wheel delta and out for positive delta', () => {
  const zoomIn = viewerWheelZoomFactor(-300, 1.8);
  const zoomOut = viewerWheelZoomFactor(300, 1.8);
  assert.ok(zoomIn < 1);
  assert.ok(zoomOut > 1);
  assert.ok(Math.abs(zoomIn * zoomOut - 1) < 1e-12);
  assert.ok(Math.abs(zoomIn - Math.pow(0.95, 1.8 * 3)) < 1e-12);
  assert.equal(viewerWheelZoomFactor(0, 1.8), 1);
  assert.equal(viewerWheelZoomFactor(NaN, 1.8), 1);
});

test('createInteractionPreview thins complete instances and keeps connected geometry', () => {
  const model = new THREE.Group();
  const wrapper = new THREE.Group();
  wrapper.position.set(5, -2, 3);
  wrapper.rotation.y = 0.4;
  model.add(wrapper);
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const material = new THREE.MeshBasicMaterial({ wireframe: false });
  const clear = new THREE.MeshBasicMaterial({ transparent: true });
  const instanced = new THREE.InstancedMesh(geometry, material, 4);
  for (let i = 0; i < 4; i += 1) {
    instanced.setMatrixAt(i, new THREE.Matrix4().makeTranslation(i * 2, 0, 0));
    instanced.setColorAt(i, new THREE.Color(i / 3, 0, 0));
  }
  instanced.position.set(1, 2, 0);
  wrapper.add(instanced);
  const glass = new THREE.InstancedMesh(geometry, clear, 20);
  for (let i = 0; i < 20; i += 1) glass.setMatrixAt(i, new THREE.Matrix4());
  wrapper.add(glass);
  model.updateMatrixWorld(true);

  const preview = createInteractionPreview(model, { budgetTriangles: 24, minimumSourceTriangles: 1 });
  assert.ok(preview);
  assert.equal(preview.stats.sourceTriangles, 48, 'transparent geometry does not enter the interaction budget');
  assert.equal(preview.stats.proxyTriangles, 24);
  assert.equal(preview.stats.sourceInstances, 4);
  assert.equal(preview.stats.proxyInstances, 2);
  assert.equal(preview.stats.sourceMeshes, 1);
  assert.equal(preview.stats.proxyMeshes, 1);
  assert.equal(preview.stats.skippedMeshes, 1);
  assert.equal(preview.stats.skippedTriangles, 240);
  const proxy = preview.root.children[0];
  assert.ok(proxy.isInstancedMesh);
  assert.equal(proxy.count, 2);
  assert.equal(proxy.geometry, geometry, 'the complete connected geometry stays intact');
  assert.equal(proxy.geometry.attributes.position.count, 24);
  assert.equal(proxy.geometry.index.count, 36);
  assert.notEqual(proxy.instanceMatrix, instanced.instanceMatrix);
  const matrix = new THREE.Matrix4();
  proxy.getMatrixAt(0, matrix);
  assert.equal(Math.round(matrix.elements[12]), 2, 'an evenly spaced subset of placements is copied');
  proxy.getMatrixAt(1, matrix);
  assert.equal(Math.round(matrix.elements[12]), 6);
  instanced.getMatrixAt(0, matrix);
  assert.equal(Math.round(matrix.elements[12]), 0, 'the source placement buffer is untouched');
  assert.notEqual(proxy.instanceColor, instanced.instanceColor);
  assert.ok(Math.abs(proxy.instanceColor.getX(0) - 1 / 3) < 1e-6);
  assert.ok(Math.abs(proxy.instanceColor.getX(1) - 1) < 1e-6);
  assert.ok(proxy.matrix.equals(instanced.matrixWorld), 'the complete world transform, including parent transforms, is kept');
  assert.ok(Math.abs(proxy.matrix.elements[12] - (5 + Math.cos(0.4))) < 1e-6);
  assert.equal(preview.root.visible, false);
  assert.equal(instanced.geometry.attributes.position.count, 24, 'the original indexed geometry is never replaced');
  assert.equal(instanced.geometry.index.count, 36);
  assert.equal(material.wireframe, false);
  setInteractionPreviewWireframe(preview, true);
  assert.equal(material.wireframe, true);
  assert.equal(clear.wireframe, false);
  setInteractionPreviewWireframe(preview, false);
  assert.equal(material.wireframe, false);
  let disposed = false;
  geometry.addEventListener('dispose', () => { disposed = true; });
  disposeInteractionPreview(preview);
  assert.equal(disposed, false, 'original geometry is never disposed with the preview');
});

test('createInteractionPreview skips meshes whose complete geometry exceeds the budget', () => {
  const model = new THREE.Group();
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const material = new THREE.MeshBasicMaterial();
  const instanced = new THREE.InstancedMesh(geometry, material, 4);
  for (let i = 0; i < 4; i += 1) instanced.setMatrixAt(i, new THREE.Matrix4().makeTranslation(i * 2, 0, 0));
  model.add(instanced);
  model.updateMatrixWorld(true);

  assert.equal(
    createInteractionPreview(model, { budgetTriangles: 6, minimumSourceTriangles: 1 }),
    null,
    'one connected copy of the box already needs 12 triangles, so no wireframe proxy is built',
  );
});

test('createInteractionPreview leaves modest, empty, and invalid scenes on the full model', () => {
  const model = new THREE.Group();
  const material = new THREE.MeshBasicMaterial();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
  model.add(mesh);
  assert.equal(createInteractionPreview(model), null, 'a small model needs no preview');
  assert.equal(createInteractionPreview(model, { budgetTriangles: 12, minimumSourceTriangles: 1 }), null, 'a source that already fits the budget stays on the full model');
  const invalid = new THREE.Group();
  invalid.add(new THREE.Mesh(new THREE.BufferGeometry(), material));
  assert.equal(createInteractionPreview(invalid, { budgetTriangles: 1, minimumSourceTriangles: 1 }), null);
});
