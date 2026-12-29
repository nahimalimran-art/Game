/**
 * Deterministic Bridson's Poisson-Disk Sampling & Multi-Part Instanced Scatter.
 *
 * Generates natural blue-noise distributions of conifer trees, alpine shrubs,
 * granite boulders, and wind-swept grass tufts per chunk. Shared geometries
 * and wind-enabled PBR materials are pooled once at startup so chunk streaming
 * creates minimal draw calls and disposes zero shared GPU resources.
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { WORLD_CONFIG } from '../config';
import { createSeededRng, PerlinNoise } from '../noise';
import type { SplineRoad } from '../road/splineRoad';
import { attachWindShader, type WindUniforms } from '../shaders/windShader';
import type { TerrainHeightfield } from '../terrain/heightfield';

interface Point2D {
  x: number;
  z: number;
}

/**
 * Bridson's fast O(N) Poisson-disk sampling inside a [size x size] square.
 * Guarantees no two sampled points are closer than `minDist`.
 */
export function samplePoissonDisk(
  size: number,
  minDist: number,
  maxPoints: number,
  rng: () => number,
  k = 14,
): Point2D[] {
  if (minDist <= 0.05 || maxPoints <= 0) return [];
  const cellSize = minDist / Math.SQRT2;
  const gridW = Math.ceil(size / cellSize);
  const grid = new Int32Array(gridW * gridW).fill(-1);

  const points: Point2D[] = [];
  const active: number[] = [];

  const addPoint = (x: number, z: number) => {
    const idx = points.length;
    points.push({ x, z });
    active.push(idx);
    const gx = Math.floor(x / cellSize);
    const gz = Math.floor(z / cellSize);
    if (gx >= 0 && gx < gridW && gz >= 0 && gz < gridW) {
      grid[gz * gridW + gx] = idx;
    }
  };

  addPoint(rng() * size, rng() * size);

  while (active.length > 0 && points.length < maxPoints) {
    const activeIdx = Math.floor(rng() * active.length);
    const base = points[active[activeIdx]];
    let found = false;

    for (let i = 0; i < k; i++) {
      const angle = rng() * Math.PI * 2;
      const radius = minDist * (1.0 + rng());
      const nx = base.x + Math.cos(angle) * radius;
      const nz = base.z + Math.sin(angle) * radius;

      if (nx < 0 || nx >= size || nz < 0 || nz >= size) continue;

      const gx = Math.floor(nx / cellSize);
      const gz = Math.floor(nz / cellSize);
      let tooClose = false;

      for (let dz = -2; dz <= 2 && !tooClose; dz++) {
        const cz = gz + dz;
        if (cz < 0 || cz >= gridW) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const cx = gx + dx;
          if (cx < 0 || cx >= gridW) continue;
          const neighbor = grid[cz * gridW + cx];
          if (neighbor !== -1) {
            const p = points[neighbor];
            const distSq = (nx - p.x) * (nx - p.x) + (nz - p.z) * (nz - p.z);
            if (distSq < minDist * minDist) {
              tooClose = true;
              break;
            }
          }
        }
      }

      if (!tooClose) {
        addPoint(nx, nz);
        found = true;
        break;
      }
    }

    if (!found) {
      active[activeIdx] = active[active.length - 1];
      active.pop();
    }
  }

  return points;
}

/** Normalizes BufferGeometry into non-indexed form with matching pos/normal attrs. */
function prepForMerge(raw: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = raw.index ? raw.toNonIndexed() : raw.clone();
  g.deleteAttribute('uv');
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}

export class ScatterAssetPool {
  public readonly treeTrunkGeo: THREE.BufferGeometry;
  public readonly treeCanopyGeo: THREE.BufferGeometry;
  public readonly bushGeo: THREE.BufferGeometry;
  public readonly rockGeo: THREE.BufferGeometry;
  public readonly grassGeo: THREE.BufferGeometry;

  public readonly trunkMat: THREE.MeshStandardMaterial;
  public readonly canopyMat: THREE.MeshStandardMaterial;
  public readonly bushMat: THREE.MeshStandardMaterial;
  public readonly rockMat: THREE.MeshStandardMaterial;
  public readonly grassMat: THREE.MeshStandardMaterial;

  constructor(windUniforms: WindUniforms) {
    // ── Conifer Pine Trunk (tapered organic bottom-center pivot) ──
    const trunk = new THREE.CylinderGeometry(0.14, 0.34, 4.4, 6);
    trunk.translate(0, 2.2, 0);
    this.treeTrunkGeo = prepForMerge(trunk);
    trunk.dispose();

    // ── Conifer Pine Canopy (3 stacked irregular tiers for crisp silhouette) ──
    const tier1 = new THREE.ConeGeometry(2.35, 3.6, 7);
    tier1.translate(0, 3.8, 0);
    const tier2 = new THREE.ConeGeometry(1.82, 3.3, 7);
    tier2.rotateY(0.45);
    tier2.translate(0, 5.7, 0);
    const tier3 = new THREE.ConeGeometry(1.18, 2.8, 6);
    tier3.rotateY(0.9);
    tier3.translate(0, 7.55, 0);
    const mergedCanopy = mergeGeometries([
      prepForMerge(tier1),
      prepForMerge(tier2),
      prepForMerge(tier3),
    ])!;
    // Slight vertex perturbation breaks sterile geometric cones.
    const cPos = mergedCanopy.attributes.position;
    for (let i = 0; i < cPos.count; i++) {
      const vx = cPos.getX(i);
      const vy = cPos.getY(i);
      const vz = cPos.getZ(i);
      if (Math.hypot(vx, vz) > 0.2) {
        const wobble = 1.0 + Math.sin(vx * 3.1 + vy * 2.2 + vz * 2.7) * 0.08;
        cPos.setXYZ(i, vx * wobble, vy, vz * wobble);
      }
    }
    mergedCanopy.computeVertexNormals();
    this.treeCanopyGeo = mergedCanopy;
    tier1.dispose();
    tier2.dispose();
    tier3.dispose();

    // ── Alpine Shrub (3-lobe organic cluster) ──
    const b1 = new THREE.DodecahedronGeometry(0.68, 0);
    b1.scale(1.15, 0.72, 1.0);
    b1.translate(0, 0.36, 0);
    const b2 = new THREE.DodecahedronGeometry(0.5, 0);
    b2.translate(0.42, 0.28, 0.18);
    const b3 = new THREE.DodecahedronGeometry(0.46, 0);
    b3.translate(-0.38, 0.26, -0.22);
    this.bushGeo = mergeGeometries([
      prepForMerge(b1),
      prepForMerge(b2),
      prepForMerge(b3),
    ])!;
    this.bushGeo.computeVertexNormals();
    b1.dispose();
    b2.dispose();
    b3.dispose();

    // ── Faceted Granite Boulder (flat base buried slightly into slope) ──
    const rGeo = new THREE.IcosahedronGeometry(0.95, 1);
    const rPos = rGeo.attributes.position;
    for (let i = 0; i < rPos.count; i++) {
      const vx = rPos.getX(i);
      const vy = rPos.getY(i);
      const vz = rPos.getZ(i);
      const facet =
        1.0 +
        Math.sin(vx * 2.7 + vz * 1.9) * 0.18 +
        Math.cos(vy * 3.1 - vx * 1.5) * 0.12;
      rPos.setXYZ(i, vx * facet * 1.12, vy * facet * 0.76, vz * facet);
    }
    rGeo.translate(0, 0.32, 0);
    rGeo.computeVertexNormals();
    this.rockGeo = rGeo;

    // ── Crossed Curved Tall Grass Tuft (3 blades fanning outward) ──
    const blades: THREE.BufferGeometry[] = [];
    for (let b = 0; b < 3; b++) {
      const angle = (b / 3) * Math.PI + 0.2;
      const blade = new THREE.BufferGeometry();
      const hw = 0.085;
      const h = 0.72 + (b === 1 ? 0.14 : 0);
      const lean = 0.14;
      const verts = new Float32Array([
        -hw, 0, 0,
        hw, 0, 0,
        hw * 0.6, h * 0.52, lean * 0.4,
        -hw, 0, 0,
        hw * 0.6, h * 0.52, lean * 0.4,
        -hw * 0.6, h * 0.52, lean * 0.4,
        -hw * 0.6, h * 0.52, lean * 0.4,
        hw * 0.6, h * 0.52, lean * 0.4,
        0, h, lean,
      ]);
      blade.setAttribute('position', new THREE.BufferAttribute(verts, 3));
      blade.rotateY(angle);
      blade.computeVertexNormals();
      blades.push(blade);
    }
    this.grassGeo = mergeGeometries(blades)!;
    blades.forEach((g) => g.dispose());

    // ── Shared PBR Materials (distinct roughness contrast across bark/needles/rock) ──
    this.trunkMat = new THREE.MeshStandardMaterial({
      color: 0x5c4331,
      roughness: 0.94,
      metalness: 0.0,
    });
    attachWindShader(this.trunkMat, windUniforms, {
      swayAmount: 0.22,
      heightScale: 6.5,
      flutterAmount: 0.0,
    });

    this.canopyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, // Tinted per-instance with rich alpine spruce/pine greens
      roughness: 0.78,
      metalness: 0.0,
    });
    attachWindShader(this.canopyMat, windUniforms, {
      swayAmount: 0.34,
      heightScale: 7.2,
      flutterAmount: 0.055,
    });

    this.bushMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.82,
      metalness: 0.0,
    });
    attachWindShader(this.bushMat, windUniforms, {
      swayAmount: 0.14,
      heightScale: 1.0,
      flutterAmount: 0.035,
    });

    this.rockMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.92,
      metalness: 0.04,
      flatShading: true,
    });

    this.grassMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.74,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    attachWindShader(this.grassMat, windUniforms, {
      swayAmount: 0.26,
      heightScale: 0.8,
      flutterAmount: 0.075,
    });
  }

  public dispose(): void {
    this.treeTrunkGeo.dispose();
    this.treeCanopyGeo.dispose();
    this.bushGeo.dispose();
    this.rockGeo.dispose();
    this.grassGeo.dispose();
    this.trunkMat.dispose();
    this.canopyMat.dispose();
    this.bushMat.dispose();
    this.rockMat.dispose();
    this.grassMat.dispose();
  }
}

const _dummy = new THREE.Object3D();
const _norm = new THREE.Vector3();
const _color = new THREE.Color();

/**
 * Generates all Poisson-scattered instanced meshes belonging to a single chunk.
 * Uses chunk-local seeded RNG so re-streaming chunks recreates identical forests.
 */
export function buildChunkScatterGroup(
  cx: number,
  cz: number,
  density: number,
  isNearChunk: boolean,
  heightfield: TerrainHeightfield,
  road: SplineRoad,
  pool: ScatterAssetPool,
): THREE.Group {
  const size = WORLD_CONFIG.chunkSize;
  const originX = cx * size;
  const originZ = cz * size;
  const group = new THREE.Group();
  group.name = `Scatter_${cx}_${cz}`;

  const seedHash = Math.floor(PerlinNoise.hash2(cx, cz, WORLD_CONFIG.seed) * 1e9);
  const rng = createSeededRng(seedHash);

  // ── 1. Conifer Pine Trees (Poisson min spacing ~9.5m) ──
  const treePts = samplePoissonDisk(
    size,
    9.2 / Math.sqrt(Math.max(0.35, density)),
    Math.ceil(30 * density),
    rng,
  );
  const treeMatrices: THREE.Matrix4[] = [];
  const treeColors: THREE.Color[] = [];

  for (const pt of treePts) {
    const wx = originX + pt.x;
    const wz = originZ + pt.z;
    const h = heightfield.sampleHeight(wx, wz);
    if (h < WORLD_CONFIG.waterLevel + 1.6 || h > 34.0) continue;

    if (heightfield.isNearAnyTrail(wx, wz, 4.3)) continue;

    heightfield.sampleNormal(wx, wz, 0.9, _norm);
    if (_norm.y < 0.80) continue;

    // Subtle forest clumping driven by Perlin moisture noise
    const groveMask = heightfield.noise.noise2D(wx * 0.015, wz * 0.015);
    if (groveMask < -0.24) continue;

    const scaleY = 0.78 + rng() * 0.56;
    const scaleXZ = scaleY * (0.88 + rng() * 0.24);
    _dummy.position.set(wx, h - 0.15, wz);
    _dummy.rotation.set((rng() - 0.5) * 0.05, rng() * Math.PI * 2, (rng() - 0.5) * 0.05);
    _dummy.scale.set(scaleXZ, scaleY, scaleXZ);
    _dummy.updateMatrix();
    treeMatrices.push(_dummy.matrix.clone());

    // Natural spruce-to-pine hue/value variation
    const tint = new THREE.Color().setHSL(
      0.30 + (rng() - 0.5) * 0.06,
      0.40 + rng() * 0.14,
      0.20 + rng() * 0.11,
    );
    treeColors.push(tint);
  }

  if (treeMatrices.length > 0) {
    const trunks = new THREE.InstancedMesh(pool.treeTrunkGeo, pool.trunkMat, treeMatrices.length);
    const canopies = new THREE.InstancedMesh(pool.treeCanopyGeo, pool.canopyMat, treeMatrices.length);
    trunks.castShadow = isNearChunk;
    trunks.receiveShadow = true;
    canopies.castShadow = isNearChunk;
    canopies.receiveShadow = true;

    for (let i = 0; i < treeMatrices.length; i++) {
      trunks.setMatrixAt(i, treeMatrices[i]);
      canopies.setMatrixAt(i, treeMatrices[i]);
      canopies.setColorAt(i, treeColors[i]);
    }
    trunks.instanceMatrix.needsUpdate = true;
    canopies.instanceMatrix.needsUpdate = true;
    if (canopies.instanceColor) canopies.instanceColor.needsUpdate = true;
    trunks.computeBoundingSphere();
    canopies.computeBoundingSphere();
    group.add(trunks, canopies);
  }

  // ── 2. Alpine Granite Boulders ──
  const rockPts = samplePoissonDisk(
    size,
    13.0 / Math.sqrt(Math.max(0.35, density)),
    Math.ceil(16 * density),
    rng,
  );
  const rockMatrices: THREE.Matrix4[] = [];
  const rockColors: THREE.Color[] = [];

  for (const pt of rockPts) {
    const wx = originX + pt.x;
    const wz = originZ + pt.z;
    const h = heightfield.sampleHeight(wx, wz);
    if (h < WORLD_CONFIG.waterLevel - 0.4) continue;

    if (heightfield.isNearAnyTrail(wx, wz, 3.0)) continue;

    const s = 0.55 + rng() * 1.15;
    _dummy.position.set(wx, h - s * 0.22, wz);
    _dummy.rotation.set(rng() * 0.6, rng() * Math.PI * 2, rng() * 0.6);
    _dummy.scale.set(s * (0.85 + rng() * 0.4), s * (0.65 + rng() * 0.45), s * (0.85 + rng() * 0.35));
    _dummy.updateMatrix();
    rockMatrices.push(_dummy.matrix.clone());

    const g = 0.38 + rng() * 0.20;
    rockColors.push(new THREE.Color(g + 0.02, g + 0.01, g - 0.01));
  }

  if (rockMatrices.length > 0) {
    const rocks = new THREE.InstancedMesh(pool.rockGeo, pool.rockMat, rockMatrices.length);
    rocks.castShadow = isNearChunk;
    rocks.receiveShadow = true;
    for (let i = 0; i < rockMatrices.length; i++) {
      rocks.setMatrixAt(i, rockMatrices[i]);
      rocks.setColorAt(i, rockColors[i]);
    }
    rocks.instanceMatrix.needsUpdate = true;
    if (rocks.instanceColor) rocks.instanceColor.needsUpdate = true;
    rocks.computeBoundingSphere();
    group.add(rocks);
  }

  // ── 3. Bushes & Tall Meadow Grass (near chunks for crisp mid-range FPS) ──
  if (isNearChunk) {
    const bushPts = samplePoissonDisk(
      size,
      8.0 / Math.sqrt(Math.max(0.35, density)),
      Math.ceil(22 * density),
      rng,
    );
    const bushMatrices: THREE.Matrix4[] = [];
    const bushColors: THREE.Color[] = [];

    for (const pt of bushPts) {
      const wx = originX + pt.x;
      const wz = originZ + pt.z;
      const h = heightfield.sampleHeight(wx, wz);
      if (h < WORLD_CONFIG.waterLevel + 1.0 || h > 26.0) continue;
      if (heightfield.isNearAnyTrail(wx, wz, 2.8)) continue;
      heightfield.sampleNormal(wx, wz, 0.9, _norm);
      if (_norm.y < 0.78) continue;

      const s = 0.65 + rng() * 0.65;
      _dummy.position.set(wx, h - 0.08, wz);
      _dummy.rotation.set(0, rng() * Math.PI * 2, 0);
      _dummy.scale.set(s, s * (0.8 + rng() * 0.35), s);
      _dummy.updateMatrix();
      bushMatrices.push(_dummy.matrix.clone());

      bushColors.push(
        new THREE.Color().setHSL(0.25 + (rng() - 0.5) * 0.07, 0.38 + rng() * 0.14, 0.25 + rng() * 0.10),
      );
    }

    if (bushMatrices.length > 0) {
      const bushes = new THREE.InstancedMesh(pool.bushGeo, pool.bushMat, bushMatrices.length);
      bushes.receiveShadow = true;
      for (let i = 0; i < bushMatrices.length; i++) {
        bushes.setMatrixAt(i, bushMatrices[i]);
        bushes.setColorAt(i, bushColors[i]);
      }
      bushes.instanceMatrix.needsUpdate = true;
      if (bushes.instanceColor) bushes.instanceColor.needsUpdate = true;
      bushes.computeBoundingSphere();
      group.add(bushes);
    }

    // Wind-rippled grass tufts around meadows
    const grassPts = samplePoissonDisk(
      size,
      4.1 / Math.sqrt(Math.max(0.4, density)),
      Math.ceil(110 * density),
      rng,
      10,
    );
    const grassMatrices: THREE.Matrix4[] = [];
    const grassColors: THREE.Color[] = [];

    for (const pt of grassPts) {
      const wx = originX + pt.x;
      const wz = originZ + pt.z;
      const h = heightfield.sampleHeight(wx, wz);
      if (h < WORLD_CONFIG.waterLevel + 1.2 || h > 24.0) continue;
      if (heightfield.isNearAnyTrail(wx, wz, 2.0)) continue;
      heightfield.sampleNormal(wx, wz, 0.75, _norm);
      if (_norm.y < 0.84) continue;

      const s = 0.7 + rng() * 0.7;
      _dummy.position.set(wx, h - 0.04, wz);
      _dummy.rotation.set(0, rng() * Math.PI * 2, 0);
      _dummy.scale.set(s, s * (0.75 + rng() * 0.5), s);
      _dummy.updateMatrix();
      grassMatrices.push(_dummy.matrix.clone());

      _color.setHSL(0.24 + (rng() - 0.5) * 0.06, 0.42 + rng() * 0.14, 0.30 + rng() * 0.13);
      grassColors.push(_color.clone());
    }

    if (grassMatrices.length > 0) {
      const grass = new THREE.InstancedMesh(pool.grassGeo, pool.grassMat, grassMatrices.length);
      for (let i = 0; i < grassMatrices.length; i++) {
        grass.setMatrixAt(i, grassMatrices[i]);
        grass.setColorAt(i, grassColors[i]);
      }
      grass.instanceMatrix.needsUpdate = true;
      if (grass.instanceColor) grass.instanceColor.needsUpdate = true;
      grass.computeBoundingSphere();
      group.add(grass);
    }
  }

  return group;
}
