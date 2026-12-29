/**
 * Deterministic procedural terrain heightfield with Perlin fBm, ridged alpine
 * peaks, central lake basin carving, spline road + steep ridge trail grading,
 * jump ramp deck sampling, and biome splat weights (sand/dirt, grass, rock, snow).
 */

import * as THREE from 'three';
import { WORLD_CONFIG, type SurfaceType } from '../config';
import { PerlinNoise } from '../noise';
import type { JumpRampSystem } from '../road/jumpRamps';
import type { RidgeTrail } from '../road/ridgeTrail';
import type { RoadQueryResult, SplineRoad } from '../road/splineRoad';

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export class TerrainHeightfield {
  public readonly noise: PerlinNoise;
  public readonly warpNoise: PerlinNoise;
  private road: SplineRoad | null = null;
  private ridgeTrail: RidgeTrail | null = null;
  private ramps: JumpRampSystem | null = null;

  constructor(seed: number = WORLD_CONFIG.seed) {
    this.noise = new PerlinNoise(seed);
    this.warpNoise = new PerlinNoise(seed + 7919);
  }

  public attachRoad(road: SplineRoad): void {
    this.road = road;
  }

  public attachRidgeTrail(trail: RidgeTrail): void {
    this.ridgeTrail = trail;
  }

  public attachRamps(ramps: JumpRampSystem): void {
    this.ramps = ramps;
  }

  /**
   * Pure Perlin heightfield BEFORE road/trail grading. Used to lay out splines
   * without circular dependency.
   */
  public sampleBaseHeight(x: number, z: number): number {
    const warpX = this.warpNoise.fbm2D(x * 0.0022, z * 0.0022, 2) * 38.0;
    const warpZ = this.warpNoise.fbm2D(x * 0.0022 + 17.3, z * 0.0022 - 9.1, 2) * 38.0;
    const wx = x + warpX;
    const wz = z + warpZ;

    const hills = this.noise.fbm2D(wx * 0.0042, wz * 0.0042, 5, 2.04, 0.49) * 20.0;
    const detail = this.noise.fbm2D(wx * 0.018, wz * 0.018, 3, 2.1, 0.45) * 2.2;

    const r = Math.hypot(x, z);
    const lakeCarve = 1.0 - smoothstep(26, 92, r);
    const ridgeMask = smoothstep(132, 275, r);
    const mountainNoise = this.noise.ridged2D(wx * 0.0031, wz * 0.0031, 4, 2.12, 0.52);
    const outerPeaks = ridgeMask * mountainNoise * 84.0;

    // Secondary shallow cove for organic shoreline & water-spray splashing
    const coveDist = Math.hypot(x - 42, z + 30);
    const coveCarve = (1.0 - smoothstep(12, 54, coveDist)) * 5.2;

    let h = 4.2 + hills + detail + outerPeaks - lakeCarve * 14.5 - coveCarve;
    h += smoothstep(115, 210, r) * 6.8;
    return h;
  }

  /** Final terrain height WITH both main asphalt road and steep ridge trail grading. */
  public sampleHeight(x: number, z: number): number {
    let h = this.sampleBaseHeight(x, z);

    if (this.road) {
      const q = this.road.queryRoad(x, z);
      if (q) {
        const innerEdge = WORLD_CONFIG.roadHalfWidth + WORLD_CONFIG.roadShoulderWidth * 0.65;
        const outerEdge = innerEdge + WORLD_CONFIG.roadBlendWidth;
        if (q.distance < outerEdge) {
          const supportY = q.surfaceHeight - 0.14;
          h =
            q.distance <= innerEdge
              ? supportY
              : supportY + (h - supportY) * smoothstep(innerEdge, outerEdge, q.distance);
        }
      }
    }

    if (this.ridgeTrail) {
      const tq = this.ridgeTrail.queryTrail(x, z);
      if (tq) {
        const inner = WORLD_CONFIG.trailHalfWidth + 1.4;
        const outer = inner + 11.5;
        if (tq.distance < outer) {
          const supportY = tq.surfaceHeight - 0.14;
          h =
            tq.distance <= inner
              ? supportY
              : supportY + (h - supportY) * smoothstep(inner, outer, tq.distance);
        }
      }
    }

    return h;
  }

  /** Unified drivable surface query including asphalt road, rocky ridge trail, and jump ramps. */
  public sampleDriveSurface(x: number, z: number): {
    height: number;
    surface: SurfaceType;
    bankAngle: number;
    roadQuery: RoadQueryResult | null;
    rampSlope: number;
  } {
    const terrainY = this.sampleHeight(x, z);
    const rq = this.road ? this.road.queryRoad(x, z) : null;
    let bestY = terrainY;
    let surface: SurfaceType =
      terrainY < WORLD_CONFIG.waterLevel + 0.35
        ? 'shallow'
        : terrainY > 34.0
          ? 'snow'
          : terrainY > 20.0
            ? 'rock'
            : 'offroad';
    let bankAngle = 0;
    let rampSlope = 0;

    if (rq && rq.distance <= WORLD_CONFIG.roadHalfWidth + 0.35) {
      const ry = rq.surfaceHeight + 0.09;
      if (ry >= bestY - 0.25) {
        bestY = ry;
        surface = 'asphalt';
        bankAngle = rq.bankAngle;
      }
    }

    if (this.ridgeTrail) {
      const tq = this.ridgeTrail.queryTrail(x, z);
      if (tq && tq.distance <= WORLD_CONFIG.trailHalfWidth + 0.35) {
        const ty = tq.surfaceHeight + 0.08;
        if (ty >= bestY - 0.2) {
          bestY = ty;
          surface = 'dirt';
          bankAngle = tq.bankAngle;
        }
      }
    }

    if (this.ramps) {
      const ramp = this.ramps.queryRamp(x, z);
      if (ramp && ramp.height > bestY) {
        bestY = ramp.height;
        surface = 'ramp';
        rampSlope = ramp.slopeAngle;
      }
    }

    return { height: bestY, surface, bankAngle, roadQuery: rq, rampSlope };
  }

  public isNearAnyTrail(x: number, z: number, extraPad = 4.2): boolean {
    if (this.road) {
      const rq = this.road.queryRoad(x, z);
      if (rq && rq.distance < WORLD_CONFIG.roadHalfWidth + extraPad) return true;
    }
    if (this.ridgeTrail) {
      const tq = this.ridgeTrail.queryTrail(x, z);
      if (tq && tq.distance < WORLD_CONFIG.trailHalfWidth + extraPad) return true;
    }
    if (this.ramps && this.ramps.isNearRamp(x, z, extraPad + 3.0)) return true;
    return false;
  }

  /** Central-difference terrain normal for splat weights & slope scatter limits. */
  public sampleNormal(x: number, z: number, eps = 0.75, out?: THREE.Vector3): THREE.Vector3 {
    const hL = this.sampleHeight(x - eps, z);
    const hR = this.sampleHeight(x + eps, z);
    const hD = this.sampleHeight(x, z - eps);
    const hU = this.sampleHeight(x, z + eps);
    const vec = out ?? new THREE.Vector3();
    vec.set(hL - hR, 2.0 * eps, hD - hU).normalize();
    return vec;
  }

  /** Normalized biome splat weights (sand/dirt, meadow grass, granite rock, snow). */
  public computeSplatWeights(
    x: number,
    y: number,
    z: number,
    normalY: number,
    out: [number, number, number, number],
  ): void {
    const slope = 1.0 - Math.max(0, Math.min(1, normalY));
    const moistureNoise = this.noise.noise2D(x * 0.011, z * 0.011) * 0.5 + 0.5;
    const alt = y - WORLD_CONFIG.waterLevel;

    let sand = 1.0 - smoothstep(0.6, 3.8 + moistureNoise * 1.4, alt);

    if (this.road) {
      const q = this.road.queryRoad(x, z);
      if (q && q.distance < WORLD_CONFIG.roadHalfWidth + 6.5) {
        const roadShoulder = 1.0 - smoothstep(WORLD_CONFIG.roadHalfWidth, WORLD_CONFIG.roadHalfWidth + 6.2, q.distance);
        sand = Math.max(sand, roadShoulder * 0.88);
      }
    }
    if (this.ridgeTrail) {
      const tq = this.ridgeTrail.queryTrail(x, z);
      if (tq && tq.distance < WORLD_CONFIG.trailHalfWidth + 5.2) {
        const shoulder = 1.0 - smoothstep(WORLD_CONFIG.trailHalfWidth, WORLD_CONFIG.trailHalfWidth + 5.0, tq.distance);
        sand = Math.max(sand, shoulder * 0.92);
      }
    }

    let rock =
      smoothstep(0.15, 0.34, slope) * 0.98 +
      smoothstep(22, 40, alt) * smoothstep(0.08, 0.28, slope) * 0.52;

    const snowLine = 32.0 + (moistureNoise - 0.5) * 9.0;
    const snow = smoothstep(snowLine, snowLine + 14.0, alt) * (1.0 - smoothstep(0.32, 0.52, slope));

    let grass =
      smoothstep(1.2, 4.2, alt) *
      (1.0 - smoothstep(0.18, 0.36, slope)) *
      (1.0 - smoothstep(snowLine - 4.0, snowLine + 6.0, alt));

    grass = Math.max(0.0, grass * (1.0 - sand * 0.82));
    rock = Math.max(0.0, rock * (1.0 - snow * 0.72));

    const sum = sand + grass + rock + snow;
    if (sum < 1e-4) {
      out[0] = 0; out[1] = 1; out[2] = 0; out[3] = 0;
    } else {
      out[0] = sand / sum;
      out[1] = grass / sum;
      out[2] = rock / sum;
      out[3] = snow / sum;
    }
  }

  /** UnsignedByteType water depth texture (universal LinearFilter support). */
  public bakeHeightTexture(size = 256): THREE.DataTexture {
    const extent = WORLD_CONFIG.waterDepthExtent;
    const data = new Uint8Array(size * size * 4);
    const minDepth = -12.0;
    const maxDepth = 20.0;
    const invSpan = 1.0 / (maxDepth - minDepth);

    for (let z = 0; z < size; z++) {
      const wz = ((z / (size - 1)) * 2 - 1) * extent;
      for (let x = 0; x < size; x++) {
        const wx = ((x / (size - 1)) * 2 - 1) * extent;
        const h = this.sampleHeight(wx, wz);
        const depth = WORLD_CONFIG.waterLevel - h;
        const normD = Math.max(0, Math.min(1, (depth - minDepth) * invSpan));
        const normH = Math.max(0, Math.min(1, (h + 20.0) / 100.0));
        const idx = (z * size + x) * 4;
        data[idx] = Math.round(normD * 255);
        data[idx + 1] = Math.round(normH * 255);
        data[idx + 2] = 0;
        data[idx + 3] = 255;
      }
    }

    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return tex;
  }
}
