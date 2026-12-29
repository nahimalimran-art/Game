/**
 * Shared world configuration, quality presets (Low / Medium / High / Ultra),
 * and live telemetry/settings interfaces.
 */

export type QualityPresetId = 'low' | 'medium' | 'high' | 'ultra';
export type CameraMode = 'chase' | 'helmet' | 'orbit';

export interface QualityPreset {
  id: QualityPresetId;
  label: string;
  /** Chunk streaming radius around player (grid width = radius * 2 + 1). */
  chunkRadius: number;
  /** Vertex grid segments per edge for near-camera LOD0 chunks. */
  nearSegments: number;
  /** Vertex grid segments per edge for distant LOD1 chunks. */
  farSegments: number;
  /** Distance in chunks at which chunks drop to LOD1. */
  lodSwitchChunks: number;
  /** Volumetric cloud raymarch iteration count. */
  cloudSteps: number;
  /** Multiplier for Poisson scatter counts (trees, bushes, rocks, grass). */
  scatterDensity: number;
  /** Device pixel ratio cap on GPU hardware. */
  maxPixelRatio: number;
  /** Directional shadow map resolution when shadows are enabled. */
  shadowMapSize: number;
  /** Enables real-time directional sun shadows on capable GPUs. */
  enableShadows: boolean;
  /** Enables EffectComposer post-processing (Bloom, Speed Blur, Vignette, Grading). */
  enablePostProcessing: boolean;
  /** Bloom intensity multiplier when post-processing is active. */
  bloomStrength: number;
  /** Subdivision segments per edge for the Gerstner water mesh. */
  waterSegments: number;
  /** Maximum chunk builds allowed per animation frame to avoid hitching. */
  maxChunkBuildsPerFrame: number;
  /** Particle spawn multiplier for dust/mud/spark trails. */
  particleScale: number;
}

export const QUALITY_PRESETS: Record<QualityPresetId, QualityPreset> = {
  low: {
    id: 'low',
    label: 'Low',
    chunkRadius: 2,
    nearSegments: 24,
    farSegments: 14,
    lodSwitchChunks: 1,
    cloudSteps: 12,
    scatterDensity: 0.45,
    maxPixelRatio: 1.0,
    shadowMapSize: 1024,
    enableShadows: false,
    enablePostProcessing: false,
    bloomStrength: 0.0,
    waterSegments: 52,
    maxChunkBuildsPerFrame: 1,
    particleScale: 0.45,
  },
  medium: {
    id: 'medium',
    label: 'Medium',
    chunkRadius: 3,
    nearSegments: 32,
    farSegments: 18,
    lodSwitchChunks: 2,
    cloudSteps: 20,
    scatterDensity: 0.72,
    maxPixelRatio: 1.25,
    shadowMapSize: 1024,
    enableShadows: true,
    enablePostProcessing: true,
    bloomStrength: 0.34,
    waterSegments: 72,
    maxChunkBuildsPerFrame: 2,
    particleScale: 0.75,
  },
  high: {
    id: 'high',
    label: 'High',
    chunkRadius: 4,
    nearSegments: 40,
    farSegments: 22,
    lodSwitchChunks: 2,
    cloudSteps: 28,
    scatterDensity: 0.95,
    maxPixelRatio: 1.75,
    shadowMapSize: 2048,
    enableShadows: true,
    enablePostProcessing: true,
    bloomStrength: 0.42,
    waterSegments: 96,
    maxChunkBuildsPerFrame: 2,
    particleScale: 1.0,
  },
  ultra: {
    id: 'ultra',
    label: 'Ultra',
    chunkRadius: 4,
    nearSegments: 50,
    farSegments: 26,
    lodSwitchChunks: 3,
    cloudSteps: 38,
    scatterDensity: 1.18,
    maxPixelRatio: 2.0,
    shadowMapSize: 4096,
    enableShadows: true,
    enablePostProcessing: true,
    bloomStrength: 0.48,
    waterSegments: 120,
    maxChunkBuildsPerFrame: 2,
    particleScale: 1.35,
  },
};

export const WORLD_CONFIG = {
  /** World seed used deterministically across Perlin noise & Poisson scatter. */
  seed: 202612,
  /** Square chunk side length in meters. */
  chunkSize: 64,
  /** Vertical world Y coordinate of the lake water surface. */
  waterLevel: 0.0,
  /** Half-width of the main banked asphalt road surface in meters. */
  roadHalfWidth: 4.8,
  /** Half-width of the steep rocky mountain climbing trail in meters. */
  trailHalfWidth: 3.1,
  /** Width of the gravel shoulder transition sloping down into terrain. */
  roadShoulderWidth: 3.6,
  /** Total blending distance outside road shoulder back to natural terrain. */
  roadBlendWidth: 16.0,
  /** Vertical skirt depth extruded beneath chunk edges to hide seams. */
  chunkSkirtDepth: 16.0,
  /** World half-extent covered by the pre-baked water depth DataTexture. */
  waterDepthExtent: 280.0,
} as const;

export type SurfaceType = 'asphalt' | 'dirt' | 'rock' | 'snow' | 'offroad' | 'shallow' | 'ramp';

export interface DebugTelemetry {
  fps: number;
  frameMs: number;
  activeChunks: number;
  queuedChunks: number;
  drawCalls: number;
  triangles: number;
  speedKmh: number;
  rpm: number;
  gear: string;
  leanDeg: number;
  pitchDeg: number;
  elevationM: number;
  boostPct: number;
  isBoosting: boolean;
  isAirborne: boolean;
  roadSurface: SurfaceType;
  bankDeg: number;
  playerX: number;
  playerY: number;
  playerZ: number;
  sunElevationDeg: number;
  autoDrive: boolean;
  cameraMode: CameraMode;
  isSoftwareGl: boolean;
}

export interface WorldSettings {
  quality: QualityPresetId;
  /** Time of day in hours [6.2 .. 19.4]; defaults to cinematic golden hour. */
  timeOfDay: number;
  /** Wind intensity scalar [0.0 .. 2.0]. */
  windStrength: number;
  /** Master audio enabled toggle. */
  soundEnabled: boolean;
  /** Master audio volume [0.0 .. 1.0]. */
  soundVolume: number;
  cameraMode: CameraMode;
  showIkDebug: boolean;
  showWireframe: boolean;
  showChunkGrid: boolean;
  autoDrive: boolean;
}

export const DEFAULT_WORLD_SETTINGS: WorldSettings = {
  quality: 'high',
  timeOfDay: 17.15, // Rich golden-hour sunlight casting dramatic soft alpine shadows
  windStrength: 0.9,
  soundEnabled: true,
  soundVolume: 0.65,
  cameraMode: 'chase',
  showIkDebug: false,
  showWireframe: false,
  showChunkGrid: false,
  autoDrive: false,
};
