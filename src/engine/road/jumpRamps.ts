/**
 * Curved Timber & Steel Jump Ramps placed along the alpine road loop and
 * steep ridge climbing trail.
 *
 * Each ramp provides both a detailed composite 3D launch deck (curved timber
 * slats, orange launch chevrons, steel truss side beams, and embedded earth
 * footings) and an exact mathematical height/normal query so the dirt bike's
 * front and rear tires track every kicker lip smoothly into mid-air.
 */

import * as THREE from 'three';
import type { SplineRoad } from './splineRoad';
import type { RidgeTrail } from './ridgeTrail';
import { createRampDeckTextures, type PBRTextureSet } from '../textures';

interface RampDef {
  center: THREE.Vector3;
  yaw: number;
  width: number;
  length: number;
  height: number;
  cosY: number;
  sinY: number;
}

export interface RampQueryResult {
  height: number;
  distance: number;
  slopeAngle: number;
}

export class JumpRampSystem {
  public readonly group = new THREE.Group();
  private readonly ramps: RampDef[] = [];
  private readonly deckTextures: PBRTextureSet;
  private readonly disposables: Array<THREE.BufferGeometry | THREE.Material> = [];

  constructor(road: SplineRoad, ridge: RidgeTrail, maxAnisotropy: number) {
    this.group.name = 'JumpRampsSystem';
    this.deckTextures = createRampDeckTextures(maxAnisotropy);

    // Place 4 exciting jump kickers right on the main road loop (starting with
    // one cleanly visible just ahead of the launch overlook!).
    const roadFracs = [0.095, 0.31, 0.56, 0.80];
    for (const t of roadFracs) {
      const s = road.sampleAt(t);
      const yaw = Math.atan2(s.tangent.x, s.tangent.z);
      const center = s.point.clone();
      center.y += 0.08;
      this.addRamp(center, yaw, 4.6, 11.5, 2.55);
    }

    // Place 2 dramatic kicker ramps along the steep ridge climb for huge valley views!
    const ridgeIndices = [
      Math.floor(ridge.samples.length * 0.42),
      Math.floor(ridge.samples.length * 0.68),
    ];
    for (const idx of ridgeIndices) {
      const s = ridge.samples[idx];
      if (!s) continue;
      const yaw = Math.atan2(s.tangent.x, s.tangent.z);
      const center = s.point.clone();
      center.y += 0.07;
      this.addRamp(center, yaw, 3.8, 9.8, 2.25);
    }
  }

  private addRamp(
    center: THREE.Vector3,
    yaw: number,
    width: number,
    length: number,
    height: number,
  ): void {
    const def: RampDef = {
      center,
      yaw,
      width,
      length,
      height,
      cosY: Math.cos(yaw),
      sinY: Math.sin(yaw),
    };
    this.ramps.push(def);

    const rampGroup = new THREE.Group();
    rampGroup.position.copy(center);
    rampGroup.rotation.y = yaw;

    // ── Curved Launch Profile Extrusion (smooth quarter-pipe kicker curve) ──
    const segs = 14;
    const hw = width * 0.5;
    const hl = length * 0.5;
    const profileY = (u: number): number => Math.pow(u, 1.55) * height;

    // Side structural frame extruded with steel beam look
    const sideShape = new THREE.Shape();
    sideShape.moveTo(-hl, -0.5);
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      sideShape.lineTo(-hl + u * length, profileY(u));
    }
    sideShape.lineTo(hl, -0.5);
    sideShape.closePath();

    const sideGeo = new THREE.ExtrudeGeometry(sideShape, {
      depth: 0.24,
      bevelEnabled: true,
      bevelSize: 0.03,
      bevelThickness: 0.03,
      bevelSegments: 1,
    });
    sideGeo.rotateY(-Math.PI / 2); // Align profile +X along local +Z launch direction
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0x262e38,
      roughness: 0.45,
      metalness: 0.72,
    });

    const leftBeam = new THREE.Mesh(sideGeo, steelMat);
    leftBeam.position.x = -hw + 0.12;
    leftBeam.castShadow = true;
    leftBeam.receiveShadow = true;
    const rightBeam = new THREE.Mesh(sideGeo, steelMat);
    rightBeam.position.x = hw + 0.12;
    rightBeam.castShadow = true;
    rightBeam.receiveShadow = true;
    rampGroup.add(leftBeam, rightBeam);

    // ── Curved Timber Plank Riding Deck ──
    const pos: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const z = -hl + u * length;
      const y = profileY(u) + 0.02;
      pos.push(-hw, y, z, hw, y, z);
      uv.push(0, u * 1.0, 1, u * 1.0);
    }
    for (let i = 0; i < segs; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      idx.push(a, b, c, b, d, c);
    }
    const deckGeo = new THREE.BufferGeometry();
    deckGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    deckGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    deckGeo.setIndex(idx);
    deckGeo.computeVertexNormals();

    const deckMat = new THREE.MeshStandardMaterial({
      map: this.deckTextures.albedo,
      roughnessMap: this.deckTextures.roughness,
      bumpMap: this.deckTextures.bump,
      bumpScale: 0.055,
      roughness: 0.84,
      metalness: 0.05,
    });
    const deckMesh = new THREE.Mesh(deckGeo, deckMat);
    deckMesh.castShadow = true;
    deckMesh.receiveShadow = true;
    rampGroup.add(deckMesh);

    // Emissive orange edge lip strip for crisp takeoff readability (subtle bloom!)
    const lipGeo = new THREE.BoxGeometry(width + 0.24, 0.12, 0.16);
    const lipMat = new THREE.MeshStandardMaterial({
      color: 0xff8c1a,
      emissive: 0xff6a00,
      emissiveIntensity: 1.45,
      roughness: 0.28,
    });
    const lip = new THREE.Mesh(lipGeo, lipMat);
    lip.position.set(0, height - 0.02, hl);
    rampGroup.add(lip);

    // Dark rear backing face closing off the drop-off cleanly
    const backGeo = new THREE.BoxGeometry(width, height + 0.5, 0.2);
    const backMesh = new THREE.Mesh(backGeo, steelMat);
    backMesh.position.set(0, (height - 0.5) * 0.5, hl - 0.08);
    backMesh.castShadow = true;
    rampGroup.add(backMesh);

    this.group.add(rampGroup);
    this.disposables.push(sideGeo, steelMat, deckGeo, deckMat, lipGeo, lipMat, backGeo);
  }

  /** Returns exact curved deck height if world point `(x, z)` lies on a ramp. */
  public queryRamp(x: number, z: number): RampQueryResult | null {
    for (let i = 0; i < this.ramps.length; i++) {
      const r = this.ramps[i];
      const dx = x - r.center.x;
      const dz = z - r.center.z;

      // Transform into ramp local space (forward = +Z, right = +X)
      const localZ = dx * r.sinY + dz * r.cosY;
      const localX = dx * r.cosY - dz * r.sinY;

      const hw = r.width * 0.5 + 0.2;
      const hl = r.length * 0.5;
      if (Math.abs(localX) <= hw && localZ >= -hl && localZ <= hl + 0.15) {
        const u = Math.max(0, Math.min(1, (localZ + hl) / r.length));
        const h = r.center.y + Math.pow(u, 1.55) * r.height + 0.03;
        // Analytical derivative dY/dZ for launch slope angle
        const dydz = (1.55 * Math.pow(Math.max(u, 0.01), 0.55) * r.height) / r.length;
        return {
          height: h,
          distance: 0,
          slopeAngle: Math.atan(dydz),
        };
      }
    }
    return null;
  }

  /** Returns true if `(x, z)` is near a ramp launch/landing zone (for scatter clearance). */
  public isNearRamp(x: number, z: number, pad = 6.0): boolean {
    for (let i = 0; i < this.ramps.length; i++) {
      const r = this.ramps[i];
      const dist = Math.hypot(x - r.center.x, z - r.center.z);
      if (dist < r.length * 0.5 + pad) return true;
    }
    return false;
  }

  public dispose(): void {
    this.deckTextures.dispose();
    for (const d of this.disposables) d.dispose();
  }
}
