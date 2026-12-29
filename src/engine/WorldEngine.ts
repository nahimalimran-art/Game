/**
 * WorldEngine — Main Three.js Open-World Dirt Bike Orchestrator.
 *
 * Connects all subsystems cleanly:
 *   Perlin Noise -> Banked Spline Road + Steep Ridge Trail + Jump Ramps
 *   -> Heightfield -> Chunk Streaming & Poisson Scatter
 *   -> Splat Terrain, Gerstner Water, Wind Foliage, Sky & Volumetric Clouds
 *   -> High-Detail Procedural Dirt Bike & 4-Limb IK Rider
 *   -> Dust/Spray/Spark Particle Trails -> EffectComposer (Bloom + Speed FX + Grading)
 *   -> Chase / First-Person Helmet / Orbit Cameras -> Live Motorsport HUD
 */

import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  DEFAULT_WORLD_SETTINGS,
  QUALITY_PRESETS,
  WORLD_CONFIG,
  type CameraMode,
  type DebugTelemetry,
  type WorldSettings,
} from './config';
import { SoundEngine } from './audio/soundEngine';
import { RideParticleSystem } from './effects/particleSystem';
import { PostProcessingPipeline } from './effects/postProcessing';
import { JumpRampSystem } from './road/jumpRamps';
import { RidgeTrail } from './road/ridgeTrail';
import { SplineRoad } from './road/splineRoad';
import { createAtmosphereMaterial, type AtmosphereMaterial } from './shaders/atmosphereShader';
import { createVolumetricCloudMaterial, type VolumetricCloudMaterial } from './shaders/cloudShader';
import { createTerrainShaderMaterial, type TerrainShaderMaterial } from './shaders/terrainShader';
import { createWaterShaderMaterial, type WaterShaderMaterial } from './shaders/waterShader';
import type { WindUniforms } from './shaders/windShader';
import { ChunkManager } from './terrain/chunkManager';
import { TerrainHeightfield } from './terrain/heightfield';
import { DirtBike, type BikeInputState } from './vehicle/dirtBike';

function detectSoftwareGl(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

export class WorldEngine {
  private readonly container: HTMLElement;
  private readonly onTelemetry: (t: DebugTelemetry) => void;
  private readonly onContextLost: (lost: boolean) => void;
  private readonly onToggleHudHotkey: () => void;
  private readonly onCycleCameraHotkey: (mode: CameraMode) => void;
  private readonly onToggleSoundHotkey: () => void;

  public readonly isSoftwareGl: boolean;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private composer: PostProcessingPipeline | null = null;
  private useComposer = false;

  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly rimLight: THREE.DirectionalLight;
  private readonly fog: THREE.FogExp2;

  private readonly heightfield: TerrainHeightfield;
  private readonly road: SplineRoad;
  private readonly ridgeTrail: RidgeTrail;
  private readonly jumpRamps: JumpRampSystem;
  private readonly chunkManager: ChunkManager;
  private readonly bike: DirtBike;
  private readonly particles: RideParticleSystem;
  private readonly sound = new SoundEngine();

  private readonly skyMesh: THREE.Mesh;
  private readonly skyMat: AtmosphereMaterial;
  private readonly cloudMesh: THREE.Mesh;
  private readonly cloudMat: VolumetricCloudMaterial;
  private readonly terrainMat: TerrainShaderMaterial;
  private readonly waterMat: WaterShaderMaterial;
  private waterMesh: THREE.Mesh;
  private readonly waterDepthTex: THREE.DataTexture;

  private readonly windUniforms: WindUniforms = {
    uTime: { value: 0 },
    uWindStrength: { value: DEFAULT_WORLD_SETTINGS.windStrength },
    uWindDir: { value: new THREE.Vector2(0.84, 0.54).normalize() },
  };

  private readonly sunDir = new THREE.Vector3();
  private settings: WorldSettings = { ...DEFAULT_WORLD_SETTINGS };
  private goldenHourAmt = 0.65;

  private readonly input: BikeInputState = {
    forward: false,
    backward: false,
    left: false,
    right: false,
    boost: false,
    jumpWheelie: false,
  };

  // Camera rig state
  private orbitYaw = 0;
  private orbitPitch = 0.24;
  private orbitDist = 6.2;
  private targetOrbitYaw = 0;
  private targetOrbitPitch = 0.24;
  private targetOrbitDist = 6.2;
  private userDragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private timeSinceManualOrbit = 5.0;
  private readonly camTarget = new THREE.Vector3();
  private readonly desiredCamPos = new THREE.Vector3();
  private readonly helmetPos = new THREE.Vector3();
  private readonly helmetLook = new THREE.Vector3();

  private frameId = 0;
  private disposed = false;
  private lastFrameTs = 0;
  private elapsedTime = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private lastTelemetryTs = 0;
  private currentFps = 60;
  private currentFrameMs = 16.6;
  private speedFxSmoothed = 0;
  private boostFxSmoothed = 0;

  constructor(
    container: HTMLElement,
    onTelemetry: (t: DebugTelemetry) => void,
    onContextLost: (lost: boolean) => void,
    onToggleHudHotkey: () => void,
    onCycleCameraHotkey: (mode: CameraMode) => void,
    onToggleSoundHotkey: () => void,
  ) {
    this.container = container;
    this.onTelemetry = onTelemetry;
    this.onContextLost = onContextLost;
    this.onToggleHudHotkey = onToggleHudHotkey;
    this.onCycleCameraHotkey = onCycleCameraHotkey;
    this.onToggleSoundHotkey = onToggleSoundHotkey;
    this.isSoftwareGl = detectSoftwareGl();

    const preset = QUALITY_PRESETS[this.settings.quality];
    const w = container.clientWidth || window.innerWidth;
    const h = Math.max(1, container.clientHeight || window.innerHeight);

    // ── Renderer (ACES Filmic + sRGB + PCFSoftShadowMap) ──
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    const dpr = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, preset.maxPixelRatio);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl && preset.enableShadows;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.cursor = 'grab';
    container.appendChild(this.renderer.domElement);

    const maxAnisotropy = this.renderer.capabilities.getMaxAnisotropy();

    // ── Scene, Exponential Fog & PMREM RoomEnvironment Reflections ──
    this.scene = new THREE.Scene();
    this.fog = new THREE.FogExp2(0x9fb0c2, 0.0024);
    this.scene.fog = this.fog;

    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    pmremGenerator.dispose();

    // ── Camera ──
    this.camera = new THREE.PerspectiveCamera(60, w / h, 0.14, 1450);

    // ── Golden-Hour Directional Sun + Hemisphere Sky Bounce + Cool Rim ──
    this.hemiLight = new THREE.HemisphereLight(0x8ec0f2, 0x61503c, 0.92);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xffdfb0, 2.8);
    this.sunLight.castShadow = !this.isSoftwareGl && preset.enableShadows;
    this.sunLight.shadow.mapSize.set(preset.shadowMapSize, preset.shadowMapSize);
    const sd = 42;
    this.sunLight.shadow.camera.left = -sd;
    this.sunLight.shadow.camera.right = sd;
    this.sunLight.shadow.camera.top = sd;
    this.sunLight.shadow.camera.bottom = -sd;
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 220;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.028;
    this.sunLight.shadow.radius = 2.5;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.rimLight = new THREE.DirectionalLight(0x7fb4e8, 0.55);
    this.rimLight.position.set(-40, 28, -60);
    this.scene.add(this.rimLight);

    // Compute sun direction BEFORE creating shaders that read it
    this.computeSunDirectionVector();

    // ── Atmospheric Scattering Sky Dome & Volumetric Clouds ──
    this.skyMat = createAtmosphereMaterial(this.sunDir);
    this.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(1020, 32, 20), this.skyMat);
    this.skyMesh.frustumCulled = false;
    this.scene.add(this.skyMesh);

    this.cloudMat = createVolumetricCloudMaterial(this.sunDir, preset.cloudSteps);
    this.cloudMesh = new THREE.Mesh(new THREE.SphereGeometry(940, 32, 20), this.cloudMat);
    this.cloudMesh.frustumCulled = false;
    this.scene.add(this.cloudMesh);

    // ── Terrain Heightfield, Banked Road Loop, Steep Ridge Trail & Jump Ramps ──
    this.heightfield = new TerrainHeightfield(WORLD_CONFIG.seed);
    const sampleBase = (x: number, z: number) => this.heightfield.sampleBaseHeight(x, z);

    this.road = new SplineRoad(sampleBase, maxAnisotropy);
    this.heightfield.attachRoad(this.road);
    this.scene.add(this.road.group);

    this.ridgeTrail = new RidgeTrail(sampleBase, maxAnisotropy);
    this.heightfield.attachRidgeTrail(this.ridgeTrail);
    this.scene.add(this.ridgeTrail.group);

    this.jumpRamps = new JumpRampSystem(this.road, this.ridgeTrail, maxAnisotropy);
    this.heightfield.attachRamps(this.jumpRamps);
    this.scene.add(this.jumpRamps.group);

    // ── Pre-baked Water Depth Map & Gerstner Wave Lake ──
    this.waterDepthTex = this.heightfield.bakeHeightTexture(256);
    this.waterMat = createWaterShaderMaterial(this.sunDir, this.waterDepthTex);
    this.waterMesh = this.createWaterMesh(preset.waterSegments);
    this.scene.add(this.waterMesh);

    // ── Splat-Mapped Terrain & Chunk Streaming Manager ──
    this.terrainMat = createTerrainShaderMaterial(this.sunDir, WORLD_CONFIG.waterLevel);
    this.chunkManager = new ChunkManager(
      this.heightfield,
      this.road,
      this.terrainMat,
      this.windUniforms,
      preset,
    );
    this.scene.add(this.chunkManager.group);

    // Now sync lighting, fog, and all shader uniforms
    this.updateSunDirection();

    // ── High-Detail Procedural Dirt Bike + 4-Limb IK Rider + Particle Trails ──
    this.bike = new DirtBike(maxAnisotropy);
    this.scene.add(this.bike.root);
    this.particles = new RideParticleSystem();
    this.scene.add(this.particles.group);
    this.sound.setEnabled(this.settings.soundEnabled);
    this.sound.setVolume(this.settings.soundVolume);

    this.resetBikeToRoad();
    this.chunkManager.update(this.bike.position, true);
    this.bike.update(0.016, this.input, false, this.heightfield, this.road);
    this.applyCameraImmediate(this.settings.cameraMode);

    // ── Post-Processing Pipeline (GPU Only, Disabled on Low & Software WebGL) ──
    this.configureComposer(preset.enablePostProcessing, preset.bloomStrength, w, h);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.attachEvents();
    this.lastFrameTs = performance.now();
    this.scheduleNextFrame();
  }

  private configureComposer(enable: boolean, bloomStrength: number, w: number, h: number): void {
    const want = !this.isSoftwareGl && enable;
    this.useComposer = want;
    const directFlag = want ? 0.0 : 1.0;

    // Shaders emit linear HDR for OutputPass when composer is active,
    // or apply ACES + sRGB directly when bypassing composer.
    this.skyMat.uniforms.uDirectOutput.value = directFlag;
    this.cloudMat.uniforms.uDirectOutput.value = directFlag;
    this.terrainMat.uniforms.uDirectOutput.value = directFlag;
    this.waterMat.uniforms.uDirectOutput.value = directFlag;

    if (want) {
      if (!this.composer) {
        this.composer = new PostProcessingPipeline(
          this.renderer,
          this.scene,
          this.camera,
          w,
          h,
          bloomStrength,
        );
      } else {
        this.composer.setSize(w, h);
        this.composer.bloomPass.strength = bloomStrength;
      }
    }
  }

  private createWaterMesh(segments: number): THREE.Mesh {
    const size = WORLD_CONFIG.waterDepthExtent * 2.0;
    const geo = new THREE.PlaneGeometry(size, size, segments, segments);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, this.waterMat);
    mesh.position.y = WORLD_CONFIG.waterLevel;
    mesh.renderOrder = 2;
    mesh.name = 'AlpineLakeWater';
    return mesh;
  }

  public applySettings(next: WorldSettings): void {
    const prev = this.settings;
    this.settings = { ...next };

    if (prev.quality !== next.quality) {
      const p = QUALITY_PRESETS[next.quality];
      const w = this.container.clientWidth || window.innerWidth;
      const h = Math.max(1, this.container.clientHeight || window.innerHeight);

      this.renderer.setPixelRatio(
        this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, p.maxPixelRatio),
      );
      const useShadows = !this.isSoftwareGl && p.enableShadows;
      this.renderer.shadowMap.enabled = useShadows;
      this.sunLight.castShadow = useShadows;
      if (this.sunLight.shadow.mapSize.x !== p.shadowMapSize) {
        this.sunLight.shadow.mapSize.set(p.shadowMapSize, p.shadowMapSize);
        this.sunLight.shadow.map?.dispose();
        this.sunLight.shadow.map = null;
      }

      this.cloudMat.uniforms.uSteps.value = p.cloudSteps;
      this.configureComposer(p.enablePostProcessing, p.bloomStrength, w, h);

      this.scene.remove(this.waterMesh);
      this.waterMesh.geometry.dispose();
      this.waterMesh = this.createWaterMesh(p.waterSegments);
      this.scene.add(this.waterMesh);

      this.chunkManager.setPreset(p, this.bike.position);
    }

    if (prev.timeOfDay !== next.timeOfDay) {
      this.updateSunDirection();
    }

    if (prev.windStrength !== next.windStrength) {
      this.windUniforms.uWindStrength.value = next.windStrength;
      this.waterMat.uniforms.uWindSpeed.value = next.windStrength;
      this.cloudMat.uniforms.uWindSpeed.value = next.windStrength;
    }

    if (prev.showIkDebug !== next.showIkDebug) {
      this.bike.setDebugVisible(next.showIkDebug);
    }

    if (prev.showWireframe !== next.showWireframe) {
      this.terrainMat.wireframe = next.showWireframe;
    }

    if (prev.showChunkGrid !== next.showChunkGrid) {
      this.chunkManager.setShowChunkGrid(next.showChunkGrid);
    }

    if (prev.cameraMode !== next.cameraMode) {
      this.applyCameraModeTarget(next.cameraMode);
      this.sound.playUiTick();
    }

    if (prev.soundEnabled !== next.soundEnabled) {
      this.sound.setEnabled(next.soundEnabled);
    }

    if (prev.soundVolume !== next.soundVolume) {
      this.sound.setVolume(next.soundVolume);
    }
  }

  public resetBikeToRoad(): void {
    const pose = this.road.getSpawnPose(0.055);
    this.bike.spawnAt(pose.position, pose.yaw, this.heightfield, 0.055);
    this.targetOrbitYaw = pose.yaw + Math.PI;
    this.orbitYaw = this.targetOrbitYaw;
    this.timeSinceManualOrbit = 5.0;
  }

  private applyCameraModeTarget(mode: CameraMode): void {
    this.bike.setHelmetVisible(mode !== 'helmet');
    this.timeSinceManualOrbit = 5.0;
    if (mode === 'orbit') {
      this.targetOrbitDist = 4.6;
      this.targetOrbitPitch = 0.22;
      this.targetOrbitYaw = this.bike.yaw + Math.PI * 0.65;
    } else if (mode === 'chase') {
      this.targetOrbitDist = 6.2;
      this.targetOrbitPitch = 0.24;
      this.targetOrbitYaw = this.bike.yaw + Math.PI;
    }
  }

  private applyCameraImmediate(mode: CameraMode): void {
    this.applyCameraModeTarget(mode);
    this.orbitYaw = this.targetOrbitYaw;
    this.orbitPitch = this.targetOrbitPitch;
    this.orbitDist = this.targetOrbitDist;
    this.camTarget.copy(this.bike.position).add(new THREE.Vector3(0, 1.3, 0));
    this.updateCamera(0.016);
  }

  private computeSunDirectionVector(): void {
    const t = (this.settings.timeOfDay - 6.0) / 14.0;
    const elevation = Math.sin(Math.max(0.03, Math.min(0.99, t)) * Math.PI) * 0.88 + 0.02;
    const azimuth = (t - 0.5) * 2.2 + 0.55;
    this.sunDir.set(
      Math.cos(elevation) * Math.sin(azimuth),
      Math.sin(elevation),
      Math.cos(elevation) * Math.cos(azimuth),
    ).normalize();
  }

  private updateSunDirection(): void {
    this.computeSunDirectionVector();
    this.skyMat.uniforms.uSunDir.value.copy(this.sunDir);
    this.cloudMat.uniforms.uSunDir.value.copy(this.sunDir);
    this.terrainMat.uniforms.uSunDir.value.copy(this.sunDir);
    this.waterMat.uniforms.uSunDir.value.copy(this.sunDir);

    const dayAmt = THREE.MathUtils.smoothstep(this.sunDir.y, -0.05, 0.28);
    const goldenAmt =
      THREE.MathUtils.smoothstep(this.sunDir.y, -0.06, 0.12) *
      (1.0 - THREE.MathUtils.smoothstep(this.sunDir.y, 0.16, 0.48));
    this.goldenHourAmt = goldenAmt;

    this.sunLight.color
      .setRGB(0.45, 0.48, 0.62)
      .lerp(new THREE.Color(0xfff1d4), dayAmt)
      .lerp(new THREE.Color(0xff9b54), goldenAmt * 0.82);
    this.sunLight.intensity = THREE.MathUtils.lerp(0.55, 2.95, dayAmt);

    this.hemiLight.color
      .setRGB(0.18, 0.24, 0.40)
      .lerp(new THREE.Color(0x8ec0f2), dayAmt);
    this.hemiLight.groundColor
      .setRGB(0.14, 0.13, 0.15)
      .lerp(new THREE.Color(0x695540), dayAmt);
    this.hemiLight.intensity = THREE.MathUtils.lerp(0.45, 0.96, dayAmt);

    this.fog.color
      .setRGB(0.12, 0.16, 0.26)
      .lerp(new THREE.Color(0x8cb4d4), dayAmt)
      .lerp(new THREE.Color(0xdc8d5f), goldenAmt * 0.72);
    this.fog.density = THREE.MathUtils.lerp(0.0034, 0.0022, dayAmt);
    this.terrainMat.uniforms.uFogDensity.value = this.fog.density;
    this.waterMat.uniforms.uFogDensity.value = this.fog.density;
  }

  private updateCamera(dt: number): void {
    this.timeSinceManualOrbit += dt;
    const speedRatio = THREE.MathUtils.clamp(Math.abs(this.bike.speed) / 34.0, 0, 1);

    // Subtle velocity + impact shake
    const shakeMag = this.bike.cameraShake * 0.14;
    const shakeX = (Math.sin(this.elapsedTime * 57) + Math.cos(this.elapsedTime * 41)) * 0.5 * shakeMag;
    const shakeY = (Math.sin(this.elapsedTime * 63) + Math.cos(this.elapsedTime * 37)) * 0.5 * shakeMag;

    if (this.settings.cameraMode === 'helmet') {
      // First-person helmet view looking over moving bars, fork crown & trail ahead
      this.bike.getHelmetCameraWorld(this.helmetPos, this.helmetLook);
      this.camera.position.set(
        this.helmetPos.x + shakeX * 0.4,
        this.helmetPos.y + shakeY * 0.4,
        this.helmetPos.z,
      );
      this.camera.lookAt(this.helmetLook);
      // Slight horizon lean roll keeps helmet cam exhilarating yet readable
      this.camera.rotateZ(-this.bike.leanRoll * 0.48);

      const fpvFov = 74 + speedRatio * 14 + (this.bike.isBoosting ? 7 : 0);
      this.camera.fov = THREE.MathUtils.damp(this.camera.fov, fpvFov, 7.0, dt);
      this.camera.updateProjectionMatrix();
    } else {
      // Chase auto-align vs free Orbit inspection
      if (
        this.settings.cameraMode === 'chase' &&
        !this.userDragging &&
        this.timeSinceManualOrbit > 1.4
      ) {
        const desiredYaw = this.bike.yaw + Math.PI;
        let diff = desiredYaw - this.targetOrbitYaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        this.targetOrbitYaw += diff * (1 - Math.exp(-3.4 * dt));
        this.targetOrbitDist = 6.2 + speedRatio * 2.2 + (this.bike.isBoosting ? 0.85 : 0);
        this.targetOrbitPitch = 0.24 - (this.bike.isAirborne ? 0.05 : 0);
      }

      this.orbitYaw = THREE.MathUtils.damp(this.orbitYaw, this.targetOrbitYaw, 10.0, dt);
      this.orbitPitch = THREE.MathUtils.damp(this.orbitPitch, this.targetOrbitPitch, 10.0, dt);
      this.orbitDist = THREE.MathUtils.damp(this.orbitDist, this.targetOrbitDist, 8.5, dt);

      this.camTarget.x = THREE.MathUtils.damp(this.camTarget.x, this.bike.position.x, 12.0, dt);
      this.camTarget.y = THREE.MathUtils.damp(this.camTarget.y, this.bike.position.y + 1.28, 10.0, dt);
      this.camTarget.z = THREE.MathUtils.damp(this.camTarget.z, this.bike.position.z, 12.0, dt);

      const cosP = Math.cos(this.orbitPitch);
      const sinP = Math.sin(this.orbitPitch);
      this.desiredCamPos.set(
        this.camTarget.x + Math.sin(this.orbitYaw) * cosP * this.orbitDist + shakeX,
        this.camTarget.y + sinP * this.orbitDist + shakeY,
        this.camTarget.z + Math.cos(this.orbitYaw) * cosP * this.orbitDist,
      );

      const minGround = Math.max(
        this.heightfield.sampleHeight(this.desiredCamPos.x, this.desiredCamPos.z),
        WORLD_CONFIG.waterLevel + 0.35,
      );
      if (this.desiredCamPos.y < minGround + 0.85) {
        this.desiredCamPos.y = minGround + 0.85;
      }

      this.camera.position.copy(this.desiredCamPos);
      this.camera.lookAt(this.camTarget);
      if (this.settings.cameraMode === 'chase') {
        this.camera.rotateZ(-this.bike.leanRoll * 0.14);
      }

      // Dynamic velocity-based FOV pull-back & widening
      const targetFov = 60 + speedRatio * 14 + (this.bike.isBoosting ? 6.5 : 0);
      if (Math.abs(this.camera.fov - targetFov) > 0.05) {
        this.camera.fov = THREE.MathUtils.damp(this.camera.fov, targetFov, 6.0, dt);
        this.camera.updateProjectionMatrix();
      }
    }

    this.skyMesh.position.copy(this.camera.position);
    this.cloudMesh.position.copy(this.camera.position);
  }

  private tick = (): void => {
    if (this.disposed) return;

    const now = performance.now();
    const rawDt = Math.max(0.001, (now - this.lastFrameTs) * 0.001);
    const dt = Math.min(rawDt, 0.05);
    this.lastFrameTs = now;
    this.elapsedTime += dt;

    this.windUniforms.uTime.value = this.elapsedTime;
    this.skyMat.uniforms.uTime.value = this.elapsedTime;
    this.cloudMat.uniforms.uTime.value = this.elapsedTime;
    this.terrainMat.uniforms.uTime.value = this.elapsedTime;
    this.waterMat.uniforms.uTime.value = this.elapsedTime;

    // Step Dirt Bike Physics & 4-Limb Rider IK
    this.bike.update(dt, this.input, this.settings.autoDrive, this.heightfield, this.road);
    this.terrainMat.uniforms.uVehiclePos.value.copy(this.bike.position);

    // Emit & step dust / mud / snow / exhaust / landing spark particles
    const preset = QUALITY_PRESETS[this.settings.quality];
    this.particles.update(dt, this.bike.events, preset.particleScale);

    // Update procedural Web Audio sound engine from live bike physics
    this.sound.update(dt, {
      rpm: this.bike.rpm,
      speedKmh: Math.abs(this.bike.speed) * 3.6,
      throttleActive: this.input.forward || (this.settings.autoDrive && Math.abs(this.bike.speed) > 1),
      braking: this.input.backward && this.bike.speed > 1.8,
      isBoosting: this.bike.isBoosting,
      isAirborne: this.bike.isAirborne,
      gear: this.bike.gear,
      surface: this.bike.currentSurface,
      roostIntensity: this.bike.events.roostIntensity,
      driftSlip: this.bike.driftSlip,
      landingImpact: this.bike.events.landingImpact,
      windStrength: this.settings.windStrength,
      isHelmetCam: this.settings.cameraMode === 'helmet',
    });

    // Follow bike with directional soft shadow frustum
    this.sunLight.position.copy(this.bike.position).addScaledVector(this.sunDir, 85);
    this.sunLight.target.position.copy(this.bike.position);
    this.sunLight.target.updateMatrixWorld();

    this.chunkManager.update(this.bike.position, false);
    this.updateCamera(dt);

    // Smooth post-processing motion blur / radial speed lines drivers
    const speedNorm = THREE.MathUtils.clamp((Math.abs(this.bike.speed) - 10) / 26.0, 0, 1);
    this.speedFxSmoothed = THREE.MathUtils.damp(this.speedFxSmoothed, speedNorm, 6.0, dt);
    this.boostFxSmoothed = THREE.MathUtils.damp(this.boostFxSmoothed, this.bike.isBoosting ? 1 : 0, 7.0, dt);

    if (this.useComposer && this.composer) {
      this.composer.updateUniforms(
        this.elapsedTime,
        this.speedFxSmoothed,
        this.boostFxSmoothed,
        this.goldenHourAmt,
        preset.bloomStrength,
      );
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }

    // Throttled HUD telemetry snapshot
    this.fpsAccum += rawDt;
    this.fpsFrames++;
    if (now - this.lastTelemetryTs > 90) {
      this.currentFrameMs = (this.fpsAccum / Math.max(1, this.fpsFrames)) * 1000;
      this.currentFps = this.currentFrameMs > 0 ? 1000 / this.currentFrameMs : 60;
      this.fpsAccum = 0;
      this.fpsFrames = 0;
      this.lastTelemetryTs = now;

      this.onTelemetry({
        fps: Math.round(this.currentFps),
        frameMs: Math.round(this.currentFrameMs * 10) / 10,
        activeChunks: this.chunkManager.activeCount,
        queuedChunks: this.chunkManager.queuedCount,
        drawCalls: this.renderer.info.render.calls,
        triangles: this.renderer.info.render.triangles,
        speedKmh: Math.round(Math.abs(this.bike.speed) * 3.6),
        rpm: Math.round(this.bike.rpm),
        gear: this.bike.gear,
        leanDeg: Math.round(THREE.MathUtils.radToDeg(-this.bike.leanRoll)),
        pitchDeg: Math.round(THREE.MathUtils.radToDeg(-this.bike.visualPitch)),
        elevationM: Math.round(this.bike.position.y),
        boostPct: Math.round(this.bike.boostCharge * 100),
        isBoosting: this.bike.isBoosting,
        isAirborne: this.bike.isAirborne,
        roadSurface: this.bike.currentSurface,
        bankDeg: Math.round(THREE.MathUtils.radToDeg(this.bike.currentBankAngle) * 10) / 10,
        playerX: Math.round(this.bike.position.x),
        playerY: Math.round(this.bike.position.y * 10) / 10,
        playerZ: Math.round(this.bike.position.z),
        sunElevationDeg: Math.round(THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(this.sunDir.y, -1, 1)))),
        autoDrive: this.settings.autoDrive,
        cameraMode: this.settings.cameraMode,
        isSoftwareGl: this.isSoftwareGl,
      });
    }

    this.scheduleNextFrame();
  };

  private scheduleNextFrame(): void {
    if (this.disposed) return;
    if (this.isSoftwareGl) {
      const gl = this.renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      const poll = () => {
        if (this.disposed) return;
        const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.ALREADY_SIGNALED;
        if (sync && state === gl.UNSIGNALED) {
          this.frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          this.frameId = window.setTimeout(this.tick, 80);
        }
      };
      this.frameId = window.setTimeout(poll, 5);
    } else {
      this.frameId = window.requestAnimationFrame(this.tick);
    }
  }

  private readonly handleResize = () => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    if (this.composer) {
      this.composer.setSize(w, h);
    }
  };

  private readonly handleKeyDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (this.settings.soundEnabled) {
      this.sound.unlock();
    }
    switch (e.code) {
      case 'KeyW':
      case 'ArrowUp':
        this.input.forward = true;
        break;
      case 'KeyS':
      case 'ArrowDown':
        this.input.backward = true;
        break;
      case 'KeyA':
      case 'ArrowLeft':
        this.input.left = true;
        break;
      case 'KeyD':
      case 'ArrowRight':
        this.input.right = true;
        break;
      case 'ShiftLeft':
      case 'ShiftRight':
        this.input.boost = true;
        break;
      case 'Space':
        e.preventDefault();
        this.input.jumpWheelie = true;
        break;
      case 'KeyC': {
        const order: CameraMode[] = ['chase', 'helmet', 'orbit'];
        const nextMode = order[(order.indexOf(this.settings.cameraMode) + 1) % order.length];
        this.settings.cameraMode = nextMode;
        this.applyCameraModeTarget(nextMode);
        this.sound.playUiTick();
        this.onCycleCameraHotkey(nextMode);
        break;
      }
      case 'KeyM': {
        const nextEnabled = !this.settings.soundEnabled;
        this.settings.soundEnabled = nextEnabled;
        this.sound.setEnabled(nextEnabled);
        this.onToggleSoundHotkey();
        break;
      }
      case 'KeyR':
        this.resetBikeToRoad();
        break;
      case 'KeyH':
        this.onToggleHudHotkey();
        break;
    }
  };

  private readonly handleKeyUp = (e: KeyboardEvent) => {
    switch (e.code) {
      case 'KeyW':
      case 'ArrowUp':
        this.input.forward = false;
        break;
      case 'KeyS':
      case 'ArrowDown':
        this.input.backward = false;
        break;
      case 'KeyA':
      case 'ArrowLeft':
        this.input.left = false;
        break;
      case 'KeyD':
      case 'ArrowRight':
        this.input.right = false;
        break;
      case 'ShiftLeft':
      case 'ShiftRight':
        this.input.boost = false;
        break;
      case 'Space':
        this.input.jumpWheelie = false;
        break;
    }
  };

  private readonly handlePointerDown = (e: PointerEvent) => {
    if (this.settings.soundEnabled) {
      this.sound.unlock();
    }
    if (e.button !== 0 && e.button !== 2) return;
    this.userDragging = true;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.timeSinceManualOrbit = 0;
    this.renderer.domElement.style.cursor = 'grabbing';
    this.renderer.domElement.setPointerCapture(e.pointerId);
  };

  private readonly handlePointerMove = (e: PointerEvent) => {
    if (!this.userDragging) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.timeSinceManualOrbit = 0;
    this.targetOrbitYaw -= dx * 0.0068;
    this.targetOrbitPitch = THREE.MathUtils.clamp(this.targetOrbitPitch + dy * 0.0055, 0.05, 1.28);
  };

  private readonly handlePointerUp = (e: PointerEvent) => {
    if (!this.userDragging) return;
    this.userDragging = false;
    this.renderer.domElement.style.cursor = 'grab';
    if (this.renderer.domElement.hasPointerCapture(e.pointerId)) {
      this.renderer.domElement.releasePointerCapture(e.pointerId);
    }
  };

  private readonly handleWheel = (e: WheelEvent) => {
    e.preventDefault();
    this.timeSinceManualOrbit = 0;
    this.targetOrbitDist = THREE.MathUtils.clamp(this.targetOrbitDist + e.deltaY * 0.012, 2.8, 36.0);
  };

  private readonly handleContextLost = (e: Event) => {
    e.preventDefault();
    this.onContextLost(true);
  };

  private readonly handleContextRestored = () => {
    this.onContextLost(false);
  };

  private attachEvents(): void {
    const dom = this.renderer.domElement;
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    dom.addEventListener('pointerdown', this.handlePointerDown);
    dom.addEventListener('pointermove', this.handlePointerMove);
    dom.addEventListener('pointerup', this.handlePointerUp);
    dom.addEventListener('pointercancel', this.handlePointerUp);
    dom.addEventListener('wheel', this.handleWheel, { passive: false });
    dom.addEventListener('webglcontextlost', this.handleContextLost);
    dom.addEventListener('webglcontextrestored', this.handleContextRestored);
  }

  public dispose(): void {
    this.disposed = true;
    window.cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);

    const dom = this.renderer.domElement;
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    dom.removeEventListener('pointerdown', this.handlePointerDown);
    dom.removeEventListener('pointermove', this.handlePointerMove);
    dom.removeEventListener('pointerup', this.handlePointerUp);
    dom.removeEventListener('pointercancel', this.handlePointerUp);
    dom.removeEventListener('wheel', this.handleWheel);
    dom.removeEventListener('webglcontextlost', this.handleContextLost);
    dom.removeEventListener('webglcontextrestored', this.handleContextRestored);

    this.composer?.dispose();
    this.sound.dispose();
    this.particles.dispose();
    this.chunkManager.dispose();
    this.jumpRamps.dispose();
    this.ridgeTrail.dispose();
    this.road.dispose();
    this.bike.dispose();

    this.skyMesh.geometry.dispose();
    this.skyMat.dispose();
    this.cloudMesh.geometry.dispose();
    this.cloudMat.dispose();
    this.terrainMat.dispose();
    this.waterMesh.geometry.dispose();
    this.waterMat.dispose();
    this.waterDepthTex.dispose();

    this.scene.environment?.dispose();
    this.renderer.dispose();
    if (dom.parentElement === this.container) {
      this.container.removeChild(dom);
    }
  }
}
