/**
 * Procedural Terrain Chunk Streaming Manager.
 *
 * Streams square terrain chunks around the rover with:
 *   - Distance-based LOD (LOD0 near high detail, LOD1 far lower detail)
 *   - Edge Skirts extending downward below chunk borders to hide cracks/seams
 *   - Time-sliced incremental build budget so driving never causes frame hitches
 *   - Pooled shared terrain material & Poisson-scattered instanced flora/boulders
 *   - Explicit GPU geometry disposal on chunk eviction
 *   - Optional Chunk Boundary Debug Grid wireframe
 */

import * as THREE from 'three';
import { WORLD_CONFIG, type QualityPreset } from '../config';
import type { SplineRoad } from '../road/splineRoad';
import { buildChunkScatterGroup, ScatterAssetPool } from '../scatter/poissonScatter';
import type { TerrainShaderMaterial } from '../shaders/terrainShader';
import type { WindUniforms } from '../shaders/windShader';
import type { TerrainHeightfield } from './heightfield';

interface TerrainChunk {
  key: string;
  cx: number;
  cz: number;
  segments: number;
  isNear: boolean;
  group: THREE.Group;
  terrainMesh: THREE.Mesh;
  terrainGeo: THREE.BufferGeometry;
  scatterGroup: THREE.Group;
  borderLine: THREE.LineLoop;
}

interface PendingChunk {
  key: string;
  cx: number;
  cz: number;
  distSq: number;
  segments: number;
  isNear: boolean;
}

function chunkKey(cx: number, cz: number): string {
  return `${cx},${cz}`;
}

export class ChunkManager {
  public readonly group = new THREE.Group();
  public activeCount = 0;
  public queuedCount = 0;

  private readonly chunks = new Map<string, TerrainChunk>();
  private readonly pendingQueue: PendingChunk[] = [];
  private readonly heightfield: TerrainHeightfield;
  private readonly road: SplineRoad;
  private readonly terrainMaterial: TerrainShaderMaterial;
  private readonly scatterPool: ScatterAssetPool;
  private readonly borderLineMat: THREE.LineBasicMaterial;

  private preset: QualityPreset;
  private lastCenterCX = Number.NaN;
  private lastCenterCZ = Number.NaN;
  private showChunkGrid = false;

  constructor(
    heightfield: TerrainHeightfield,
    road: SplineRoad,
    terrainMaterial: TerrainShaderMaterial,
    windUniforms: WindUniforms,
    initialPreset: QualityPreset,
  ) {
    this.group.name = 'ChunkStreamingWorld';
    this.heightfield = heightfield;
    this.road = road;
    this.terrainMaterial = terrainMaterial;
    this.preset = initialPreset;
    this.scatterPool = new ScatterAssetPool(windUniforms);
    this.borderLineMat = new THREE.LineBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.65,
    });
  }

  public setPreset(next: QualityPreset, playerPos: THREE.Vector3): void {
    const needsRebuild =
      next.nearSegments !== this.preset.nearSegments ||
      next.farSegments !== this.preset.farSegments ||
      next.lodSwitchChunks !== this.preset.lodSwitchChunks ||
      next.scatterDensity !== this.preset.scatterDensity;

    this.preset = next;
    if (needsRebuild) {
      this.clearAll();
      this.lastCenterCX = Number.NaN;
      this.lastCenterCZ = Number.NaN;
      this.update(playerPos, true);
    } else {
      this.update(playerPos, false);
    }
  }

  public setShowChunkGrid(show: boolean): void {
    this.showChunkGrid = show;
    for (const c of this.chunks.values()) {
      c.borderLine.visible = show;
    }
  }

  /** Streams chunks around `playerPos`. Pass `buildAllImmediately` on boot. */
  public update(playerPos: THREE.Vector3, buildAllImmediately = false): void {
    const size = WORLD_CONFIG.chunkSize;
    const cx = Math.floor(playerPos.x / size);
    const cz = Math.floor(playerPos.z / size);

    if (cx !== this.lastCenterCX || cz !== this.lastCenterCZ || buildAllImmediately) {
      this.lastCenterCX = cx;
      this.lastCenterCZ = cz;
      this.reconcileChunkWindow(cx, cz);
    }

    const budget = buildAllImmediately
      ? this.pendingQueue.length
      : this.preset.maxChunkBuildsPerFrame;

    for (let i = 0; i < budget && this.pendingQueue.length > 0; i++) {
      const next = this.pendingQueue.shift()!;
      if (!this.chunks.has(next.key)) {
        const built = this.createChunk(next.cx, next.cz, next.segments, next.isNear);
        this.chunks.set(next.key, built);
        this.group.add(built.group);
      }
    }

    this.activeCount = this.chunks.size;
    this.queuedCount = this.pendingQueue.length;
  }

  private reconcileChunkWindow(centerCX: number, centerCZ: number): void {
    const radius = this.preset.chunkRadius;
    const evictRadius = radius + 1;

    // 1. Evict chunks outside (viewRadius + 1) to free GPU memory promptly.
    for (const [key, chunk] of this.chunks) {
      if (
        Math.abs(chunk.cx - centerCX) > evictRadius ||
        Math.abs(chunk.cz - centerCZ) > evictRadius
      ) {
        this.disposeChunk(chunk);
        this.chunks.delete(key);
      }
    }

    // 2. Gather missing or LOD-mismatched chunks inside active square ring.
    this.pendingQueue.length = 0;
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const tcx = centerCX + dx;
        const tcz = centerCZ + dz;
        const chebDist = Math.max(Math.abs(dx), Math.abs(dz));
        const isNear = chebDist <= this.preset.lodSwitchChunks;
        const targetSegs = isNear ? this.preset.nearSegments : this.preset.farSegments;
        const key = chunkKey(tcx, tcz);

        const existing = this.chunks.get(key);
        if (existing) {
          // If chunk crossed LOD threshold, refresh it cleanly.
          if (existing.segments !== targetSegs || existing.isNear !== isNear) {
            this.disposeChunk(existing);
            this.chunks.delete(key);
            this.pendingQueue.push({
              key,
              cx: tcx,
              cz: tcz,
              distSq: dx * dx + dz * dz,
              segments: targetSegs,
              isNear,
            });
          }
          continue;
        }

        this.pendingQueue.push({
          key,
          cx: tcx,
          cz: tcz,
          distSq: dx * dx + dz * dz,
          segments: targetSegs,
          isNear,
        });
      }
    }

    // Prioritize closest chunks right around the player first.
    this.pendingQueue.sort((a, b) => a.distSq - b.distSq);
  }

  private createChunk(
    cx: number,
    cz: number,
    segments: number,
    isNear: boolean,
  ): TerrainChunk {
    const size = WORLD_CONFIG.chunkSize;
    const terrainGeo = this.buildChunkGeometry(cx, cz, segments);
    const terrainMesh = new THREE.Mesh(terrainGeo, this.terrainMaterial);
    terrainMesh.receiveShadow = true;
    terrainMesh.castShadow = false;
    terrainMesh.name = `Terrain_${cx}_${cz}`;

    const scatterGroup = buildChunkScatterGroup(
      cx,
      cz,
      this.preset.scatterDensity,
      isNear,
      this.heightfield,
      this.road,
      this.scatterPool,
    );

    // Optional amber chunk boundary debug loop tracing the chunk perimeter height
    const ox = cx * size;
    const oz = cz * size;
    const edgePts: THREE.Vector3[] = [];
    const steps = 12;
    for (let i = 0; i < steps; i++) {
      const wx = ox + (i / steps) * size;
      edgePts.push(new THREE.Vector3(wx, this.heightfield.sampleHeight(wx, oz) + 0.55, oz));
    }
    for (let i = 0; i < steps; i++) {
      const wz = oz + (i / steps) * size;
      edgePts.push(
        new THREE.Vector3(ox + size, this.heightfield.sampleHeight(ox + size, wz) + 0.55, wz),
      );
    }
    for (let i = 0; i < steps; i++) {
      const wx = ox + size - (i / steps) * size;
      edgePts.push(
        new THREE.Vector3(wx, this.heightfield.sampleHeight(wx, oz + size) + 0.55, oz + size),
      );
    }
    for (let i = 0; i < steps; i++) {
      const wz = oz + size - (i / steps) * size;
      edgePts.push(new THREE.Vector3(ox, this.heightfield.sampleHeight(ox, wz) + 0.55, wz));
    }
    const borderGeo = new THREE.BufferGeometry().setFromPoints(edgePts);
    const borderLine = new THREE.LineLoop(borderGeo, this.borderLineMat);
    borderLine.visible = this.showChunkGrid;

    const group = new THREE.Group();
    group.name = `Chunk_${cx}_${cz}`;
    group.add(terrainMesh, scatterGroup, borderLine);

    return {
      key: chunkKey(cx, cz),
      cx,
      cz,
      segments,
      isNear,
      group,
      terrainMesh,
      terrainGeo,
      scatterGroup,
      borderLine,
    };
  }

  /**
   * Generates indexed terrain grid with exact analytical normals, biome splat
   * attribute `aSplat`, and downward edge skirts to eliminate seam cracks across
   * adjacent LOD boundaries.
   */
  private buildChunkGeometry(
    cx: number,
    cz: number,
    segments: number,
  ): THREE.BufferGeometry {
    const size = WORLD_CONFIG.chunkSize;
    const ox = cx * size;
    const oz = cz * size;
    const vertsPerSide = segments + 1;
    const topVertCount = vertsPerSide * vertsPerSide;
    const skirtVertCount = vertsPerSide * 4;
    const totalVerts = topVertCount + skirtVertCount;

    const positions = new Float32Array(totalVerts * 3);
    const normals = new Float32Array(totalVerts * 3);
    const splats = new Float32Array(totalVerts * 4);
    const nVec = new THREE.Vector3();
    const sVec: [number, number, number, number] = [0, 0, 0, 0];

    // Top surface grid
    for (let iz = 0; iz <= segments; iz++) {
      const wz = oz + (iz / segments) * size;
      for (let ix = 0; ix <= segments; ix++) {
        const wx = ox + (ix / segments) * size;
        const wy = this.heightfield.sampleHeight(wx, wz);
        this.heightfield.sampleNormal(wx, wz, 0.72, nVec);
        this.heightfield.computeSplatWeights(wx, wy, wz, nVec.y, sVec);

        const idx = iz * vertsPerSide + ix;
        positions[idx * 3] = wx;
        positions[idx * 3 + 1] = wy;
        positions[idx * 3 + 2] = wz;

        normals[idx * 3] = nVec.x;
        normals[idx * 3 + 1] = nVec.y;
        normals[idx * 3 + 2] = nVec.z;

        splats[idx * 4] = sVec[0];
        splats[idx * 4 + 1] = sVec[1];
        splats[idx * 4 + 2] = sVec[2];
        splats[idx * 4 + 3] = sVec[3];
      }
    }

    const indices: number[] = [];
    for (let iz = 0; iz < segments; iz++) {
      for (let ix = 0; ix < segments; ix++) {
        const a = iz * vertsPerSide + ix;
        const b = a + 1;
        const c = a + vertsPerSide;
        const d = c + 1;
        indices.push(a, c, b);
        indices.push(b, c, d);
      }
    }

    // 4 Edge Skirts dropping downward so LOD seams never leak sky pixels.
    let sCursor = topVertCount;
    const drop = WORLD_CONFIG.chunkSkirtDepth;
    const copySkirtVert = (srcIdx: number): number => {
      const dst = sCursor++;
      positions[dst * 3] = positions[srcIdx * 3];
      positions[dst * 3 + 1] = positions[srcIdx * 3 + 1] - drop;
      positions[dst * 3 + 2] = positions[srcIdx * 3 + 2];
      normals[dst * 3] = normals[srcIdx * 3];
      normals[dst * 3 + 1] = normals[srcIdx * 3 + 1];
      normals[dst * 3 + 2] = normals[srcIdx * 3 + 2];
      splats[dst * 4] = splats[srcIdx * 4];
      splats[dst * 4 + 1] = splats[srcIdx * 4 + 1];
      splats[dst * 4 + 2] = splats[srcIdx * 4 + 2];
      splats[dst * 4 + 3] = splats[srcIdx * 4 + 3];
      return dst;
    };

    const addSkirtEdge = (getSrc: (i: number) => number, flip: boolean) => {
      const skirtIds: number[] = [];
      for (let i = 0; i <= segments; i++) {
        skirtIds.push(copySkirtVert(getSrc(i)));
      }
      for (let i = 0; i < segments; i++) {
        const t0 = getSrc(i);
        const t1 = getSrc(i + 1);
        const b0 = skirtIds[i];
        const b1 = skirtIds[i + 1];
        if (flip) {
          indices.push(t0, t1, b0, b0, t1, b1);
        } else {
          indices.push(t0, b0, t1, b0, b1, t1);
        }
      }
    };

    addSkirtEdge((i) => i, false); // North (-Z)
    addSkirtEdge((i) => segments * vertsPerSide + i, true); // South (+Z)
    addSkirtEdge((i) => i * vertsPerSide, true); // West (-X)
    addSkirtEdge((i) => i * vertsPerSide + segments, false); // East (+X)

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('aSplat', new THREE.BufferAttribute(splats, 4));
    geometry.setIndex(indices);
    geometry.computeBoundingSphere();
    return geometry;
  }

  private disposeChunk(chunk: TerrainChunk): void {
    this.group.remove(chunk.group);
    chunk.terrainGeo.dispose();
    chunk.borderLine.geometry.dispose();
    // Scatter geometries/materials are pooled — only release per-chunk InstancedMesh buffers
    chunk.scatterGroup.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) {
        obj.dispose();
      }
    });
  }

  public clearAll(): void {
    for (const chunk of this.chunks.values()) {
      this.disposeChunk(chunk);
    }
    this.chunks.clear();
    this.pendingQueue.length = 0;
    this.activeCount = 0;
    this.queuedCount = 0;
  }

  public dispose(): void {
    this.clearAll();
    this.scatterPool.dispose();
    this.borderLineMat.dispose();
  }
}
