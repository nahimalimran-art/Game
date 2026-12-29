/**
 * Steep Rocky Mountain Climbing Ridge Trail.
 *
 * A rugged open Catmull-Rom dirt spur branching off the main paved lake loop
 * and climbing sharply up the eastern alpine ridge overlook (~38m+ elevation)
 * with switchback camber, PBR packed dirt/gravel textures, side embankments,
 * and timber trail stakes.
 */

import * as THREE from 'three';
import { WORLD_CONFIG } from '../config';
import { createDirtTrailTextures, type PBRTextureSet } from '../textures';

export interface TrailSample {
  point: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  bankAngle: number;
}

export interface TrailQueryResult {
  distance: number;
  surfaceHeight: number;
  bankAngle: number;
}

const CELL_SIZE = 16;

export class RidgeTrail {
  public readonly curve: THREE.CatmullRomCurve3;
  public readonly samples: TrailSample[] = [];
  public readonly group = new THREE.Group();

  private readonly spatialGrid = new Map<string, number[]>();
  private readonly textures: PBRTextureSet;
  private readonly disposables: Array<THREE.BufferGeometry | THREE.Material> = [];

  constructor(
    sampleBaseHeight: (x: number, z: number) => number,
    maxAnisotropy: number,
  ) {
    this.group.name = 'MountainRidgeTrail';

    // Branch smoothly off the main loop near (112, -56) and climb eastward
    // onto the high rocky ridge crest, then loop back down along the south flank.
    const waypointsXZ: Array<[number, number, number]> = [
      [108, -56, 1.5],
      [136, -68, 5.2],
      [168, -52, 11.5],
      [194, -18, 18.8],
      [206, 22, 24.0],
      [192, 62, 19.5],
      [164, 88, 12.2],
      [132, 92, 5.8],
      [104, 78, 1.6],
    ];

    const pts = waypointsXZ.map(([x, z, extraClimb]) => {
      const base = sampleBaseHeight(x, z);
      // Force steady exhilarating climb above water & base valley
      const y = Math.max(WORLD_CONFIG.waterLevel + 4.5, base + extraClimb * 0.45);
      return new THREE.Vector3(x, y, z);
    });

    this.curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
    const totalLen = this.curve.getLength();
    const count = 130;

    const rawPts: THREE.Vector3[] = [];
    let ys: number[] = [];
    for (let i = 0; i <= count; i++) {
      const p = this.curve.getPointAt(i / count);
      rawPts.push(p);
      ys.push(p.y);
    }

    // Light smoothing preserves steep climbs while removing sudden bumps
    for (let pass = 0; pass < 2; pass++) {
      const next = ys.slice();
      for (let i = 1; i < count; i++) {
        next[i] = ys[i - 1] * 0.25 + ys[i] * 0.5 + ys[i + 1] * 0.25;
      }
      ys = next;
    }

    for (let i = 0; i <= count; i++) {
      const p = rawPts[i].clone();
      p.y = ys[i];
      const prev = rawPts[Math.max(0, i - 1)];
      const next = rawPts[Math.min(count, i + 1)];
      const tan = new THREE.Vector3(next.x - prev.x, 0, next.z - prev.z).normalize();
      const right = new THREE.Vector3(-tan.z, 0, tan.x).normalize();

      // Subtle camber into switchbacks
      const tPrev = i > 1 ? this.samples[i - 1].tangent : tan;
      const crossY = tan.z * tPrev.x - tan.x * tPrev.z;
      const bank = THREE.MathUtils.clamp(crossY * 1.1, -0.14, 0.14);

      this.samples.push({ point: p, tangent: tan, right, bankAngle: bank });
      this.insertCell(i, p.x, p.z);
    }

    this.textures = createDirtTrailTextures(maxAnisotropy);
    this.buildMesh(totalLen, sampleBaseHeight);
    this.buildTrailStakes();
  }

  private insertCell(index: number, x: number, z: number): void {
    const cx = Math.floor(x / CELL_SIZE);
    const cz = Math.floor(z / CELL_SIZE);
    for (let dz = -2; dz <= 2; dz++) {
      for (let dx = -2; dx <= 2; dx++) {
        const key = `${cx + dx},${cz + dz}`;
        let list = this.spatialGrid.get(key);
        if (!list) {
          list = [];
          this.spatialGrid.set(key, list);
        }
        list.push(index);
      }
    }
  }

  public queryTrail(x: number, z: number): TrailQueryResult | null {
    const list = this.spatialGrid.get(`${Math.floor(x / CELL_SIZE)},${Math.floor(z / CELL_SIZE)}`);
    if (!list) return null;

    let bestDSq = Infinity;
    let bestI = -1;
    let bestP = 0;

    for (let k = 0; k < list.length; k++) {
      const i = list[k];
      if (i >= this.samples.length - 1) continue;
      const a = this.samples[i].point;
      const b = this.samples[i + 1].point;
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const lSq = abx * abx + abz * abz;
      const proj = lSq > 1e-6 ? Math.max(0, Math.min(1, ((x - a.x) * abx + (z - a.z) * abz) / lSq)) : 0;
      const px = a.x + abx * proj;
      const pz = a.z + abz * proj;
      const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
      if (dSq < bestDSq) {
        bestDSq = dSq;
        bestI = i;
        bestP = proj;
      }
    }
    if (bestI < 0) return null;

    const s0 = this.samples[bestI];
    const s1 = this.samples[bestI + 1];
    const cy = s0.point.y + (s1.point.y - s0.point.y) * bestP;
    const cx = s0.point.x + (s1.point.x - s0.point.x) * bestP;
    const cz = s0.point.z + (s1.point.z - s0.point.z) * bestP;
    const rx = s0.right.x + (s1.right.x - s0.right.x) * bestP;
    const rz = s0.right.z + (s1.right.z - s0.right.z) * bestP;
    const bank = s0.bankAngle + (s1.bankAngle - s0.bankAngle) * bestP;

    const lat = (x - cx) * rx + (z - cz) * rz;
    const clampedLat = THREE.MathUtils.clamp(lat, -WORLD_CONFIG.trailHalfWidth, WORLD_CONFIG.trailHalfWidth);
    const y = cy - Math.sin(bank) * clampedLat;

    return { distance: Math.sqrt(bestDSq), surfaceHeight: y, bankAngle: bank };
  }

  private buildMesh(totalLen: number, sampleBaseHeight: (x: number, z: number) => number): void {
    const hw = WORLD_CONFIG.trailHalfWidth;
    const offsets = [-1.25, -1.0, 0.0, 1.0, 1.25];
    const uvsX = [0.0, 0.08, 0.5, 0.92, 1.0];
    const cols = offsets.length;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const deckOffset = 0.08;

    for (let i = 0; i < this.samples.length; i++) {
      const s = this.samples[i];
      const v = (i / (this.samples.length - 1)) * (totalLen / 9.5);
      const sinB = Math.sin(s.bankAngle);

      for (let c = 0; c < cols; c++) {
        const lat = offsets[c] * hw;
        const wx = s.point.x + s.right.x * lat;
        const wz = s.point.z + s.right.z * lat;
        let wy: number;
        if (c === 0 || c === cols - 1) {
          const edgeY = s.point.y - sinB * (Math.sign(offsets[c]) * hw) + deckOffset;
          wy = Math.min(edgeY - 0.9, sampleBaseHeight(wx, wz) - 0.7);
        } else {
          wy = s.point.y - sinB * lat + deckOffset;
        }
        positions.push(wx, wy, wz);
        uvs.push(uvsX[c], v);
      }
    }

    for (let i = 0; i < this.samples.length - 1; i++) {
      for (let c = 0; c < cols - 1; c++) {
        const a = i * cols + c;
        const b = (i + 1) * cols + c;
        const d = (i + 1) * cols + (c + 1);
        const e = i * cols + (c + 1);
        indices.push(a, e, b, b, e, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      map: this.textures.albedo,
      roughnessMap: this.textures.roughness,
      bumpMap: this.textures.bump,
      bumpScale: 0.085,
      roughness: 0.94,
      metalness: 0.02,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    this.group.add(mesh);
    this.disposables.push(geo, mat);
  }

  private buildTrailStakes(): void {
    const stakeGeo = new THREE.BoxGeometry(0.11, 1.15, 0.11);
    stakeGeo.translate(0, 0.575, 0);
    const tipGeo = new THREE.BoxGeometry(0.13, 0.24, 0.13);
    tipGeo.translate(0, 1.05, 0);

    const woodMat = new THREE.MeshStandardMaterial({ color: 0x6b5139, roughness: 0.9 });
    const markerMat = new THREE.MeshStandardMaterial({
      color: 0xf97316,
      emissive: 0x7c2d12,
      emissiveIntensity: 0.28,
      roughness: 0.42,
    });

    const mats: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();
    for (let i = 4; i < this.samples.length - 4; i += 7) {
      const s = this.samples[i];
      const side = (i / 7) % 2 === 0 ? 1 : -1;
      const lat = side * (WORLD_CONFIG.trailHalfWidth + 0.6);
      dummy.position.set(
        s.point.x + s.right.x * lat,
        s.point.y - Math.sin(s.bankAngle) * (side * WORLD_CONFIG.trailHalfWidth),
        s.point.z + s.right.z * lat,
      );
      dummy.rotation.set(0, Math.atan2(s.tangent.x, s.tangent.z), 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mats.push(dummy.matrix.clone());
    }

    const stakes = new THREE.InstancedMesh(stakeGeo, woodMat, mats.length);
    const tips = new THREE.InstancedMesh(tipGeo, markerMat, mats.length);
    stakes.castShadow = true;
    mats.forEach((m, i) => {
      stakes.setMatrixAt(i, m);
      tips.setMatrixAt(i, m);
    });
    stakes.instanceMatrix.needsUpdate = true;
    tips.instanceMatrix.needsUpdate = true;
    stakes.computeBoundingSphere();
    tips.computeBoundingSphere();
    this.group.add(stakes, tips);

    this.disposables.push(stakeGeo, tipGeo, woodMat, markerMat);
  }

  public dispose(): void {
    this.textures.dispose();
    for (const d of this.disposables) d.dispose();
  }
}
