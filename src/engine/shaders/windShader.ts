/**
 * Wind Vertex Shader Extension (via `Material.onBeforeCompile`).
 *
 * Injects height-weighted directional gust waves and high-frequency leaf flutter
 * directly into Three.js MeshStandardMaterial so instanced trees, shrubs, and
 * grass tufts retain full PBR lighting, shadows, and environment reflections.
 */

import * as THREE from 'three';

export interface WindUniforms {
  uTime: { value: number };
  uWindStrength: { value: number };
  uWindDir: { value: THREE.Vector2 };
}

export function attachWindShader(
  material: THREE.MeshStandardMaterial,
  sharedUniforms: WindUniforms,
  options: {
    /** Amplitude in meters at local height = heightScale. */
    swayAmount: number;
    /** Vertical height normalization reference in local mesh meters. */
    heightScale: number;
    /** High-frequency flutter strength on foliage tips. */
    flutterAmount: number;
  },
): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uWindStrength = sharedUniforms.uWindStrength;
    shader.uniforms.uWindDir = sharedUniforms.uWindDir;
    shader.uniforms.uSwayAmount = { value: options.swayAmount };
    shader.uniforms.uHeightScale = { value: options.heightScale };
    shader.uniforms.uFlutterAmount = { value: options.flutterAmount };

    shader.vertexShader =
      `
      uniform float uTime;
      uniform float uWindStrength;
      uniform vec2 uWindDir;
      uniform float uSwayAmount;
      uniform float uHeightScale;
      uniform float uFlutterAmount;
      ` + shader.vertexShader;

    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      /* glsl */ `
      #include <begin_vertex>

      // Extract world-space instance origin so gusts travel coherently across the landscape.
      #ifdef USE_INSTANCING
        vec3 instOrigin = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
      #else
        vec3 instOrigin = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
      #endif

      // Anchor trunks/roots rigidly to the ground (y <= 0), bend exponentially toward crown.
      float hFactor = clamp(position.y / max(uHeightScale, 0.001), 0.0, 1.6);
      float bendWeight = hFactor * hFactor;

      // Rolling low-frequency wind gust wave traveling along uWindDir.
      float gustPhase = dot(instOrigin.xz, uWindDir) * 0.075 - uTime * 1.45;
      float gust = sin(gustPhase) * 0.65 + sin(gustPhase * 2.1 + instOrigin.x * 0.13) * 0.35;

      // High-frequency local flutter for pine needles / grass tips.
      float flutter = sin(uTime * 4.6 + instOrigin.x * 1.7 + instOrigin.z * 2.3 + position.y * 2.4) * uFlutterAmount;

      vec2 horizDisp = uWindDir * (gust * uSwayAmount + flutter) * bendWeight * uWindStrength;
      transformed.x += horizDisp.x;
      transformed.z += horizDisp.y;
      // Subtle downward arc preserves branch/blade length while leaning.
      transformed.y -= length(horizDisp) * 0.14;
      `,
    );
  };

  // Unique cache key keeps differently tuned foliage materials from colliding.
  material.customProgramCacheKey = () =>
    `wind_${options.swayAmount}_${options.heightScale}_${options.flutterAmount}`;
}
