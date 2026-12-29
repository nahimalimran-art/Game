/**
 * Zero-GC Ring-Buffered GPU Particle System for Dirt Roost, Snow Powder,
 * Mud/Water Spray, Exhaust Boost Sparks, and Heavy Landing Sparks.
 */

import * as THREE from 'three';
import type { ParticleEmitEvents } from '../vehicle/dirtBike';
import { createParticleSpriteTexture } from '../textures';

const MAX_DUST = 320;
const MAX_SPARK = 180;

interface ParticlePoolData {
  positions: Float32Array;
  velocities: Float32Array;
  colors: Float32Array;
  ages: Float32Array;
  lifetimes: Float32Array;
  sizes: Float32Array;
  cursor: number;
  geometry: THREE.BufferGeometry;
  points: THREE.Points;
}

export class RideParticleSystem {
  public readonly group = new THREE.Group();
  private readonly sprite: THREE.CanvasTexture;
  private readonly dust: ParticlePoolData;
  private readonly spark: ParticlePoolData;
  private dustSpawnAccum = 0;
  private sparkSpawnAccum = 0;

  constructor() {
    this.group.name = 'DirtBikeParticleTrails';
    this.sprite = createParticleSpriteTexture();
    this.dust = this.createPool(MAX_DUST, THREE.NormalBlending, 0.85, false);
    this.spark = this.createPool(MAX_SPARK, THREE.AdditiveBlending, 1.0, true);
    this.group.add(this.dust.points, this.spark.points);
  }

  private createPool(
    count: number,
    blending: THREE.Blending,
    opacity: number,
    glow: boolean,
  ): ParticlePoolData {
    const positions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const ages = new Float32Array(count);
    const lifetimes = new Float32Array(count);
    const sizes = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      positions[i * 3 + 1] = -9999; // parked underground until emitted
      ages[i] = 10;
      lifetimes[i] = 1;
      sizes[i] = 1;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(count), 1));

    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending,
      uniforms: {
        uMap: { value: this.sprite },
        uOpacity: { value: opacity },
        uGlow: { value: glow ? 2.6 : 1.0 },
      },
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aAlpha;
        attribute vec3 color;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = color;
          vAlpha = aAlpha;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * (340.0 / max(-mvPos.z, 0.5)), 0.0, 96.0);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform float uOpacity;
        uniform float uGlow;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec4 tex = texture2D(uMap, gl_PointCoord);
          float a = tex.a * vAlpha * uOpacity;
          if (a < 0.01) discard;
          gl_FragColor = vec4(vColor * uGlow, a);
        }
      `,
    });

    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;

    return { positions, velocities, colors, ages, lifetimes, sizes, cursor: 0, geometry, points };
  }

  private emit(
    pool: ParticlePoolData,
    maxCount: number,
    px: number, py: number, pz: number,
    vx: number, vy: number, vz: number,
    r: number, g: number, b: number,
    size: number,
    life: number,
  ): void {
    const i = pool.cursor;
    pool.cursor = (pool.cursor + 1) % maxCount;
    const i3 = i * 3;
    pool.positions[i3] = px;
    pool.positions[i3 + 1] = py;
    pool.positions[i3 + 2] = pz;
    pool.velocities[i3] = vx;
    pool.velocities[i3 + 1] = vy;
    pool.velocities[i3 + 2] = vz;
    pool.colors[i3] = r;
    pool.colors[i3 + 1] = g;
    pool.colors[i3 + 2] = b;
    pool.sizes[i] = size;
    pool.ages[i] = 0;
    pool.lifetimes[i] = life;
  }

  public update(dt: number, events: ParticleEmitEvents, densityScale = 1.0): void {
    const safeDt = Math.min(dt, 0.05);

    // ── Tire Dust / Mud / Water Spray / Snow Powder Roost ──
    if (events.roostActive) {
      this.dustSpawnAccum += safeDt * events.roostIntensity * 58.0 * densityScale;
      while (this.dustSpawnAccum >= 1) {
        this.dustSpawnAccum -= 1;
        let r = 0.62, g = 0.52, b = 0.39; // Warm dirt dust default
        let size = 0.55 + Math.random() * 0.65;
        if (events.surface === 'asphalt') {
          r = 0.65; g = 0.66; b = 0.68;
          size = 0.35 + Math.random() * 0.35;
        } else if (events.surface === 'shallow') {
          r = 0.72; g = 0.86; b = 0.94;
          size = 0.6 + Math.random() * 0.75;
        } else if (events.surface === 'snow') {
          r = 0.90; g = 0.94; b = 0.99;
          size = 0.65 + Math.random() * 0.8;
        } else if (events.surface === 'rock') {
          r = 0.52; g = 0.51; b = 0.49;
        }
        this.emit(
          this.dust,
          MAX_DUST,
          events.roostPos.x + (Math.random() - 0.5) * 0.25,
          events.roostPos.y + Math.random() * 0.14,
          events.roostPos.z + (Math.random() - 0.5) * 0.25,
          events.roostVel.x + (Math.random() - 0.5) * 2.2,
          events.roostVel.y + Math.random() * 1.4,
          events.roostVel.z + (Math.random() - 0.5) * 2.2,
          r, g, b,
          size,
          0.45 + Math.random() * 0.55,
        );
      }
    }

    // ── Exhaust Boost Sparks / Backfire Embers ──
    if (events.exhaustBoost) {
      this.sparkSpawnAccum += safeDt * 42.0 * densityScale;
      while (this.sparkSpawnAccum >= 1) {
        this.sparkSpawnAccum -= 1;
        this.emit(
          this.spark,
          MAX_SPARK,
          events.exhaustPos.x,
          events.exhaustPos.y,
          events.exhaustPos.z,
          events.exhaustDir.x * (5.0 + Math.random() * 3.5) + (Math.random() - 0.5) * 1.4,
          events.exhaustDir.y * 2.5 + (Math.random() - 0.5) * 1.2,
          events.exhaustDir.z * (5.0 + Math.random() * 3.5) + (Math.random() - 0.5) * 1.4,
          0.95, 0.55 + Math.random() * 0.4, 0.18,
          0.16 + Math.random() * 0.14,
          0.16 + Math.random() * 0.18,
        );
      }
    }

    // ── Heavy Ramp Landing Spark Burst ──
    if (events.landingImpact > 0.05) {
      const burstCount = Math.floor(events.landingImpact * 28 * densityScale);
      for (let i = 0; i < burstCount; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 2.5 + Math.random() * 5.5;
        this.emit(
          this.spark,
          MAX_SPARK,
          events.landingPos.x + (Math.random() - 0.5) * 0.35,
          events.landingPos.y,
          events.landingPos.z + (Math.random() - 0.5) * 0.35,
          Math.cos(ang) * spd,
          2.2 + Math.random() * 4.5,
          Math.sin(ang) * spd,
          1.0, 0.72, 0.25,
          0.18 + Math.random() * 0.18,
          0.26 + Math.random() * 0.32,
        );
      }
    }

    this.stepPool(this.dust, MAX_DUST, safeDt, 1.4, 1.8, -0.5);
    this.stepPool(this.spark, MAX_SPARK, safeDt, 2.2, 0.9, 13.5);
  }

  private stepPool(
    pool: ParticlePoolData,
    count: number,
    dt: number,
    drag: number,
    growRate: number,
    gravity: number,
  ): void {
    const alphaAttr = pool.geometry.getAttribute('aAlpha') as THREE.BufferAttribute;
    const posAttr = pool.geometry.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = pool.geometry.getAttribute('color') as THREE.BufferAttribute;
    const sizeAttr = pool.geometry.getAttribute('aSize') as THREE.BufferAttribute;
    const alphas = alphaAttr.array as Float32Array;
    const damp = Math.exp(-drag * dt);

    for (let i = 0; i < count; i++) {
      if (pool.ages[i] >= pool.lifetimes[i]) {
        alphas[i] = 0;
        continue;
      }
      pool.ages[i] += dt;
      const t = pool.ages[i] / pool.lifetimes[i];
      if (t >= 1) {
        pool.positions[i * 3 + 1] = -9999;
        alphas[i] = 0;
        continue;
      }

      const i3 = i * 3;
      pool.velocities[i3] *= damp;
      pool.velocities[i3 + 1] = pool.velocities[i3 + 1] * damp - gravity * dt;
      pool.velocities[i3 + 2] *= damp;

      pool.positions[i3] += pool.velocities[i3] * dt;
      pool.positions[i3 + 1] += pool.velocities[i3 + 1] * dt;
      pool.positions[i3 + 2] += pool.velocities[i3 + 2] * dt;

      pool.sizes[i] *= 1 + growRate * dt * 0.4;
      alphas[i] = Math.sin(t * Math.PI) * (1 - t * 0.6);
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    sizeAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;
  }

  public dispose(): void {
    this.sprite.dispose();
    this.dust.geometry.dispose();
    (this.dust.points.material as THREE.Material).dispose();
    this.spark.geometry.dispose();
    (this.spark.points.material as THREE.Material).dispose();
  }
}
