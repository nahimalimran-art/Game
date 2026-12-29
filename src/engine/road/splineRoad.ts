/**
 * Spline road generation with terrain conforming, curvature banking, and a
 * fast O(1) spatial hash index for chunk terrain carving and vehicle physics.
 *
 * The road forms a scenic closed loop around the central alpine lake basin,
 * climbing gentle switchbacks across meadows and banking naturally through
 * lakeside overlooks.
 */

import * as THREE from 'three';
import { WORLD_CONFIG } from '../config';
import { createRoadTextures, type PBRTextureSet } from '../textures';

export interface RoadSample {
  /** Normalized position around loop [0..1). */
  t: number;
  /** World-space centerline position. */
  point: THREE.Vector3;
  /** Forward unit tangent vector (projected horizontally). */
  tangent: THREE.Vector3;
  /** Horizontal right-hand unit vector perpendicular to tangent. */
  right: THREE.Vector3;
  /** Signed banking angle in radians (positive tilts right edge down). */
  bankAngle: number;
  /** Cumulative arc length in meters from loop start. */
  arcLength: number;
}

export interface RoadQueryResult {
  /** Horizontal distance from nearest centerline sample. */
  distance: number;
  /** Signed lateral offset (+right, -left) along road surface. */
  signedLateral: number;
  /** World Y height of the banked road surface at (x, z). */
  surfaceHeight: number;
  /** Centerline Y height (no lateral banking). */
  centerHeight: number;
  /** Banking angle in radians at nearest segment. */
  bankAngle: number;
  /** Forward unit tangent at nearest segment. */
  tangentX: number;
  tangentZ: number;
  /** Normalized spline parameter [0..1). */
  t: number;
}

interface SpatialCell {
  indices: number[];
}

const CELL_SIZE = 16;

export class SplineRoad {
  public readonly curve: THREE.CatmullRomCurve3;
  public readonly samples: RoadSample[] = [];
  public readonly totalLength: number;
  public readonly group = new THREE.Group();

  private readonly spatialGrid = new Map<string, SpatialCell>();
  private readonly textures: PBRTextureSet;
  private readonly roadMesh: THREE.Mesh;
  private readonly guardrailsMesh: THREE.InstancedMesh;
  private readonly chevronMesh: THREE.InstancedMesh;
  private readonly disposedObjects: Array<THREE.BufferGeometry | THREE.Material> = [];

  constructor(
    sampleBaseHeight: (x: number, z: number) => number,
    maxAnisotropy: number,
  ) {
    this.group.name = 'SplineRoadSystem';

    // Hand-tuned alpine loop waypoints surrounding the central lake basin.
    // Heights are pulled directly from the base Perlin terrain and gently
    // lifted/smoothed above water so bridges/shore embankments read cleanly.
    const waypointsXZ: Array<[number, number, number]> = [
      [0, -96, 1.2],
      [62, -92, 2.0],
      [112, -56, 3.2],
      [128, 12, 4.5],
      [104, 78, 3.8],
      [54, 114, 2.6],
      [-6, 108, 1.8],
      [-68, 116, 4.2],
      [-120, 74, 5.2],
      [-132, 6, 3.8],
      [-104, -64, 2.4],
      [-58, -104, 1.6],
    ];

    const controlPoints: THREE.Vector3[] = waypointsXZ.map(([x, z, lift]) => {
      const baseH = sampleBaseHeight(x, z);
      const y = Math.max(WORLD_CONFIG.waterLevel + 3.4, baseH + lift);
      return new THREE.Vector3(x, y, z);
    });

    // Centripetal Catmull-Rom prevents overshoots and cusps around tight bends.
    this.curve = new THREE.CatmullRomCurve3(controlPoints, true, 'centripetal', 0.5);
    this.totalLength = this.curve.getLength();

    // Sample densely for smooth banking transitions and crisp road ribbons.
    const sampleCount = 320;
    const rawPositions: THREE.Vector3[] = [];
    const rawHeights: number[] = [];

    for (let i = 0; i < sampleCount; i++) {
      const t = i / sampleCount;
      const p = this.curve.getPointAt(t);
      rawPositions.push(p);
      rawHeights.push(p.y);
    }

    // Two-pass circular Gaussian smoothing on road elevation avoids abrupt crests.
    let smoothY = rawHeights.slice();
    for (let pass = 0; pass < 3; pass++) {
      const next = new Array<number>(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        const prev = smoothY[(i - 1 + sampleCount) % sampleCount];
        const curr = smoothY[i];
        const after = smoothY[(i + 1) % sampleCount];
        next[i] = prev * 0.25 + curr * 0.5 + after * 0.25;
      }
      smoothY = next;
    }

    // Build tangent, right vector, and signed curvature for banking.
    const tangentsXZ: THREE.Vector3[] = [];
    for (let i = 0; i < sampleCount; i++) {
      const pPrev = rawPositions[(i - 1 + sampleCount) % sampleCount];
      const pNext = rawPositions[(i + 1) % sampleCount];
      const tan = new THREE.Vector3(pNext.x - pPrev.x, 0, pNext.z - pPrev.z).normalize();
      tangentsXZ.push(tan);
    }

    const rawBanks: number[] = [];
    const maxBank = THREE.MathUtils.degToRad(11.5);
    for (let i = 0; i < sampleCount; i++) {
      const tPrev = tangentsXZ[(i - 2 + sampleCount) % sampleCount];
      const tNext = tangentsXZ[(i + 2) % sampleCount];
      // Positive cross Y = left turn; tilt right edge upward (negative bank tilts left down).
      const crossY = tNext.z * tPrev.x - tNext.x * tPrev.z;
      const bank = THREE.MathUtils.clamp(crossY * 1.45, -maxBank, maxBank);
      rawBanks.push(bank);
    }

    // Smooth banking transitions along entry/exit spirals.
    let smoothBank = rawBanks.slice();
    for (let pass = 0; pass < 4; pass++) {
      const next = new Array<number>(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        const p2 = smoothBank[(i - 2 + sampleCount) % sampleCount];
        const p1 = smoothBank[(i - 1 + sampleCount) % sampleCount];
        const c = smoothBank[i];
        const n1 = smoothBank[(i + 1) % sampleCount];
        const n2 = smoothBank[(i + 2) % sampleCount];
        next[i] = (p2 + 2 * p1 + 4 * c + 2 * n1 + n2) / 10;
      }
      smoothBank = next;
    }

    let accumLen = 0;
    for (let i = 0; i < sampleCount; i++) {
      const t = i / sampleCount;
      const pt = rawPositions[i].clone();
      pt.y = smoothY[i];
      if (i > 0) {
        const prevPt = this.samples[i - 1].point;
        accumLen += Math.hypot(pt.x - prevPt.x, pt.z - prevPt.z);
      }

      const tangent = tangentsXZ[i].clone();
      const right = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();

      this.samples.push({
        t,
        point: pt,
        tangent,
        right,
        bankAngle: smoothBank[i],
        arcLength: accumLen,
      });

      this.insertSpatialIndex(i, pt.x, pt.z);
    }

    // Build procedural PBR road textures and ribbon mesh.
    this.textures = createRoadTextures(maxAnisotropy);
    this.roadMesh = this.buildRoadMesh(sampleBaseHeight);
    this.group.add(this.roadMesh);

    const { guardrails, chevrons } = this.buildRoadsideProps();
    this.guardrailsMesh = guardrails;
    this.chevronMesh = chevrons;
    this.group.add(this.guardrailsMesh);
    this.group.add(this.chevronMesh);
  }

  private insertSpatialIndex(index: number, x: number, z: number): void {
    const cx = Math.floor(x / CELL_SIZE);
    const cz = Math.floor(z / CELL_SIZE);
    // Register into a 3×3 neighborhood so queries within ~24m stay O(1).
    for (let dz = -2; dz <= 2; dz++) {
      for (let dx = -2; dx <= 2; dx++) {
        const key = `${cx + dx},${cz + dz}`;
        let cell = this.spatialGrid.get(key);
        if (!cell) {
          cell = { indices: [] };
          this.spatialGrid.set(key, cell);
        }
        cell.indices.push(index);
      }
    }
  }

  /**
   * Fast O(1) horizontal proximity query used by both chunk terrain carving
   * and per-wheel IK rover ground raycasts.
   */
  public queryRoad(x: number, z: number): RoadQueryResult | null {
    const cx = Math.floor(x / CELL_SIZE);
    const cz = Math.floor(z / CELL_SIZE);
    const cell = this.spatialGrid.get(`${cx},${cz}`);
    if (!cell) return null;

    let bestDistSq = Infinity;
    let bestIdx = -1;
    let bestProj = 0;

    const samples = this.samples;
    const count = samples.length;

    for (let k = 0; k < cell.indices.length; k++) {
      const i = cell.indices[k];
      const a = samples[i].point;
      const b = samples[(i + 1) % count].point;
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const lenSq = abx * abx + abz * abz;
      const proj =
        lenSq > 1e-6
          ? Math.max(0, Math.min(1, ((x - a.x) * abx + (z - a.z) * abz) / lenSq))
          : 0;
      const px = a.x + abx * proj;
      const pz = a.z + abz * proj;
      const dx = x - px;
      const dz = z - pz;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
        bestProj = proj;
      }
    }

    if (bestIdx < 0) return null;

    const s0 = samples[bestIdx];
    const s1 = samples[(bestIdx + 1) % count];
    const centerX = s0.point.x + (s1.point.x - s0.point.x) * bestProj;
    const centerY = s0.point.y + (s1.point.y - s0.point.y) * bestProj;
    const centerZ = s0.point.z + (s1.point.z - s0.point.z) * bestProj;
    const bank = s0.bankAngle + (s1.bankAngle - s0.bankAngle) * bestProj;

    const tanX = s0.tangent.x + (s1.tangent.x - s0.tangent.x) * bestProj;
    const tanZ = s0.tangent.z + (s1.tangent.z - s0.tangent.z) * bestProj;
    const tanLen = Math.hypot(tanX, tanZ) || 1;
    const nTanX = tanX / tanLen;
    const nTanZ = tanZ / tanLen;
    const rX = -nTanZ;
    const rZ = nTanX;

    const dx = x - centerX;
    const dz = z - centerZ;
    const signedLateral = dx * rX + dz * rZ;

    // Gentle parabolic road crown (+0.07m at center) plus banking tilt.
    const clampedLat = Math.max(
      -WORLD_CONFIG.roadHalfWidth,
      Math.min(WORLD_CONFIG.roadHalfWidth, signedLateral),
    );
    const normLat = clampedLat / WORLD_CONFIG.roadHalfWidth;
    const crown = (1.0 - normLat * normLat) * 0.065;
    const bankLift = -Math.sin(bank) * clampedLat;

    return {
      distance: Math.sqrt(bestDistSq),
      signedLateral,
      surfaceHeight: centerY + bankLift + crown,
      centerHeight: centerY,
      bankAngle: bank,
      tangentX: nTanX,
      tangentZ: nTanZ,
      t: ((bestIdx + bestProj) / count) % 1,
    };
  }

  /** Returns a safe starting spawn point and forward yaw right on the road loop. */
  public getSpawnPose(t = 0.06): { position: THREE.Vector3; yaw: number } {
    const idx = Math.floor(((t % 1) + 1) % 1 * this.samples.length);
    const s = this.samples[idx];
    const yaw = Math.atan2(s.tangent.x, s.tangent.z);
    return {
      position: new THREE.Vector3(s.point.x, s.point.y + 0.08, s.point.z),
      yaw,
    };
  }

  /** Samples centerline position/tangent/banking smoothly for auto-drive cruise. */
  public sampleAt(t: number): {
    point: THREE.Vector3;
    tangent: THREE.Vector3;
    right: THREE.Vector3;
    bankAngle: number;
  } {
    const n = this.samples.length;
    const ft = (((t % 1) + 1) % 1) * n;
    const i0 = Math.floor(ft) % n;
    const i1 = (i0 + 1) % n;
    const f = ft - Math.floor(ft);

    const a = this.samples[i0];
    const b = this.samples[i1];
    const point = new THREE.Vector3().lerpVectors(a.point, b.point, f);
    const tangent = new THREE.Vector3().lerpVectors(a.tangent, b.tangent, f).normalize();
    const right = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();
    const bankAngle = THREE.MathUtils.lerp(a.bankAngle, b.bankAngle, f);
    return { point, tangent, right, bankAngle };
  }

  /**
   * Builds the crowned, banked asphalt ribbon mesh with gravel shoulders and
   * downward retaining embankment skirts so steep terrain edges never gap.
   */
  private buildRoadMesh(
    sampleBaseHeight: (x: number, z: number) => number,
  ): THREE.Mesh {
    const n = this.samples.length;
    const halfW = WORLD_CONFIG.roadHalfWidth;
    const deckYOffset = 0.09; // Guarantees zero Z-fighting against flattened terrain

    // 7-vertex cross-section per ring:
    // 0: left skirt base (tucked into terrain)
    // 1: left asphalt edge
    // 2..4: crowned banked deck
    // 5: right asphalt edge
    // 6: right skirt base (tucked into terrain)
    const crossOffsets = [-1.18, -1.0, -0.5, 0.0, 0.5, 1.0, 1.18];
    const crossUVs = [0.0, 0.04, 0.27, 0.5, 0.73, 0.96, 1.0];
    const cols = crossOffsets.length;

    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i <= n; i++) {
      const s = this.samples[i % n];
      const vCoord = ((i / n) * this.totalLength) / 14.0;
      const sinB = Math.sin(s.bankAngle);

      for (let c = 0; c < cols; c++) {
        const latNorm = crossOffsets[c];
        const lat = latNorm * halfW;
        const wx = s.point.x + s.right.x * lat;
        const wz = s.point.z + s.right.z * lat;

        let wy: number;
        if (c === 0 || c === cols - 1) {
          // Outer retaining skirt plunges below terrain to eliminate floating edges.
          const edgeLat = Math.sign(latNorm) * halfW;
          const deckEdgeY = s.point.y - sinB * edgeLat + deckYOffset;
          const groundY = sampleBaseHeight(wx, wz);
          wy = Math.min(deckEdgeY - 0.85, groundY - 0.65);
        } else {
          const clamped = Math.max(-1, Math.min(1, latNorm));
          const crown = (1 - clamped * clamped) * 0.065;
          wy = s.point.y - sinB * lat + crown + deckYOffset;
        }

        positions.push(wx, wy, wz);
        uvs.push(crossUVs[c], vCoord);
      }
    }

    for (let i = 0; i < n; i++) {
      for (let c = 0; c < cols - 1; c++) {
        const a = i * cols + c;
        const b = (i + 1) * cols + c;
        const d = (i + 1) * cols + (c + 1);
        const e = i * cols + (c + 1);
        // Upward CCW winding
        indices.push(a, e, b);
        indices.push(b, e, d);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    const material = new THREE.MeshStandardMaterial({
      map: this.textures.albedo,
      roughnessMap: this.textures.roughness,
      bumpMap: this.textures.bump,
      bumpScale: 0.045,
      roughness: 0.86,
      metalness: 0.04,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.name = 'BankedSplineRoadMesh';

    this.disposedObjects.push(geometry, material);
    return mesh;
  }

  /**
   * Instanced wooden/steel delineator posts along the outer shoulder and
   * amber curve chevrons wherever banking exceeds ~4.2°.
   */
  private buildRoadsideProps(): {
    guardrails: THREE.InstancedMesh;
    chevrons: THREE.InstancedMesh;
  } {
    const postGeo = new THREE.CylinderGeometry(0.08, 0.1, 1.05, 6);
    postGeo.translate(0, 0.525, 0);
    const postMat = new THREE.MeshStandardMaterial({
      color: 0xd9dde2,
      roughness: 0.55,
      metalness: 0.35,
    });

    const chevronGeo = new THREE.BoxGeometry(0.14, 0.65, 0.58);
    chevronGeo.translate(0, 0.88, 0);
    const chevronMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0x5c3200,
      emissiveIntensity: 0.25,
      roughness: 0.42,
      metalness: 0.15,
    });

    const postMatrices: THREE.Matrix4[] = [];
    const chevronMatrices: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();
    const halfW = WORLD_CONFIG.roadHalfWidth;
    const sinOffset = 0.05;

    for (let i = 0; i < this.samples.length; i += 4) {
      const s = this.samples[i];
      const sinB = Math.sin(s.bankAngle);
      const yaw = Math.atan2(s.tangent.x, s.tangent.z);

      for (const side of [-1, 1]) {
        const lat = side * (halfW + 0.55);
        const px = s.point.x + s.right.x * lat;
        const pz = s.point.z + s.right.z * lat;
        const py = s.point.y - sinB * (side * halfW) + sinOffset;

        dummy.position.set(px, py, pz);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        postMatrices.push(dummy.matrix.clone());
      }

      // Place amber warning chevrons on the outside edge of banked bends.
      if (Math.abs(s.bankAngle) > THREE.MathUtils.degToRad(4.0) && i % 8 === 0) {
        const outsideSide = s.bankAngle > 0 ? -1 : 1;
        const lat = outsideSide * (halfW + 0.85);
        const cx = s.point.x + s.right.x * lat;
        const cz = s.point.z + s.right.z * lat;
        const cy = s.point.y - sinB * (outsideSide * halfW) + sinOffset;

        dummy.position.set(cx, cy, cz);
        dummy.rotation.set(0, yaw + Math.PI * 0.5, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        chevronMatrices.push(dummy.matrix.clone());
      }
    }

    const guardrails = new THREE.InstancedMesh(postGeo, postMat, postMatrices.length);
    guardrails.receiveShadow = true;
    guardrails.castShadow = true;
    postMatrices.forEach((m, i) => guardrails.setMatrixAt(i, m));
    guardrails.instanceMatrix.needsUpdate = true;
    guardrails.computeBoundingSphere();

    const chevrons = new THREE.InstancedMesh(
      chevronGeo,
      chevronMat,
      Math.max(1, chevronMatrices.length),
    );
    chevrons.castShadow = true;
    if (chevronMatrices.length === 0) {
      chevrons.visible = false;
    } else {
      chevronMatrices.forEach((m, i) => chevrons.setMatrixAt(i, m));
      chevrons.instanceMatrix.needsUpdate = true;
      chevrons.computeBoundingSphere();
    }

    this.disposedObjects.push(postGeo, postMat, chevronGeo, chevronMat);
    return { guardrails, chevrons };
  }

  public dispose(): void {
    this.textures.dispose();
    for (const obj of this.disposedObjects) {
      obj.dispose();
    }
  }
}
