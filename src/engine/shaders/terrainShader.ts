/**
 * Splat-Mapped Terrain Shader.
 *
 * Blends four procedural terrain biomes per fragment using vertex splat weights:
 *   - R (x): Shoreline sand / wet gravel / road shoulder dirt
 *   - G (y): Alpine meadow grass with multi-scale wind-patch hue variation
 *   - B (z): Stratified granite rock with triplanar-like vertical ledge banding
 *   - A (w): Crisp alpine snow cap with gentle subsurface blue shadow tint
 *
 * Also adds an analytic vehicle contact-shadow ellipse right beneath the IK Rover
 * (so grounding reads solidly even when dynamic shadows are disabled on low presets
 * or software WebGL) and aerial-perspective scattering matched to the sky dome.
 */

import * as THREE from 'three';
import { GLSL_ATMOSPHERE, GLSL_HASH_NOISE } from './common.glsl';

export interface TerrainShaderMaterial extends THREE.ShaderMaterial {
  uniforms: {
    uSunDir: { value: THREE.Vector3 };
    uWaterLevel: { value: number };
    uVehiclePos: { value: THREE.Vector3 };
    uFogDensity: { value: number };
    uTime: { value: number };
    uDirectOutput: { value: number };
  };
}

export function createTerrainShaderMaterial(
  sunDir: THREE.Vector3,
  waterLevel: number,
): TerrainShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'SplatMappedTerrainShader',
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
      uWaterLevel: { value: waterLevel },
      uVehiclePos: { value: new THREE.Vector3(0, 0, 0) },
      uFogDensity: { value: 0.0028 },
      uTime: { value: 0 },
      uDirectOutput: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      // Normalized biome splat weights (sand, grass, rock, snow) baked per vertex.
      attribute vec4 aSplat;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec4 vSplat;

      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vSplat = aSplat;
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform float uWaterLevel;
      uniform vec3 uVehiclePos;
      uniform float uFogDensity;
      uniform float uTime;
      uniform float uDirectOutput;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec4 vSplat;

      ${GLSL_HASH_NOISE}
      ${GLSL_ATMOSPHERE}

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);
        vec2 wp = vWorldPos.xz;

        // Multi-scale procedural detail noise to break up tiling and add crisp micro-grain.
        float macro = fbm2(wp * 0.028);
        float meso = vnoise2(wp * 0.16);
        float micro = vnoise2(wp * 0.92);
        float detail = meso * 0.6 + micro * 0.4;

        // ── Biome 1: Sand / Wet Shoreline / Road Shoulder Gravel ──
        vec3 drySand = mix(vec3(0.60, 0.52, 0.39), vec3(0.49, 0.44, 0.35), detail);
        float wetness = 1.0 - smoothstep(uWaterLevel - 0.5, uWaterLevel + 1.35, vWorldPos.y);
        vec3 sandCol = mix(drySand, drySand * 0.46, wetness * 0.78);

        // ── Biome 2: Lush Alpine Meadow Grass ──
        vec3 lushGrass = vec3(0.21, 0.36, 0.16);
        vec3 dryGrass = vec3(0.36, 0.41, 0.19);
        vec3 grassCol = mix(lushGrass, dryGrass, smoothstep(0.32, 0.72, macro));
        grassCol *= 0.84 + detail * 0.30;

        // ── Biome 3: Stratified Granite Cliff Rock ──
        float strata = sin(vWorldPos.y * 1.45 + macro * 5.2) * 0.5 + 0.5;
        vec3 rockDark = vec3(0.23, 0.25, 0.28);
        vec3 rockLight = vec3(0.46, 0.45, 0.43);
        vec3 rockCol = mix(rockDark, rockLight, strata * 0.55 + detail * 0.45);
        // Subtle warm iron mineral stain on steep vertical ledges.
        rockCol = mix(rockCol, vec3(0.43, 0.37, 0.31), smoothstep(0.55, 0.85, macro) * 0.35);

        // ── Biome 4: Alpine Snow Cap ──
        vec3 snowCol = mix(vec3(0.76, 0.82, 0.90), vec3(0.95, 0.96, 0.99), detail * 0.55 + 0.45);

        // Blend weights with noise-jittered transitions so biome borders look organic.
        vec4 w = max(vSplat, vec4(0.0));
        float noiseJitter = (meso - 0.5) * 0.18;
        w.y = max(0.0, w.y + noiseJitter * smoothstep(0.05, 0.3, w.y));
        w.z = max(0.0, w.z - noiseJitter * 0.65);
        float wSum = w.x + w.y + w.z + w.w + 0.0001;
        w /= wSum;

        vec3 albedo =
          sandCol * w.x +
          grassCol * w.y +
          rockCol * w.z +
          snowCol * w.w;

        // Subtle underwater darkening near the lakebed floor.
        float submerge = smoothstep(uWaterLevel + 0.1, uWaterLevel - 6.0, vWorldPos.y);
        albedo = mix(albedo, albedo * vec3(0.32, 0.48, 0.55), submerge * 0.8);

        // Subtle micro-bump normal perturbation weighted by terrain roughness.
        vec3 bumpOffset = vec3(meso - 0.5, 0.0, micro - 0.5) * (0.14 + w.z * 0.22);
        N = normalize(N + bumpOffset);

        // ── Physical Direct + Hemisphere Ambient Lighting ──
        float dayAmt = smoothstep(-0.08, 0.24, L.y);
        float goldenAmt = smoothstep(-0.08, 0.10, L.y) * (1.0 - smoothstep(0.14, 0.46, L.y));

        vec3 sunCol = mix(vec3(0.24, 0.26, 0.36), vec3(1.52, 1.44, 1.32), dayAmt);
        sunCol = mix(sunCol, vec3(1.62, 0.88, 0.46), goldenAmt * 0.82);

        vec3 skyAmbient = mix(vec3(0.07, 0.10, 0.18), vec3(0.38, 0.52, 0.72), dayAmt);
        vec3 groundBounce = mix(vec3(0.06, 0.06, 0.08), vec3(0.24, 0.22, 0.18), dayAmt);

        float ndl = max(dot(N, L), 0.0);
        // Soft wrap diffuse keeps shaded mountain faces sculpted and legible.
        float wrapDiff = max((dot(N, L) + 0.18) / 1.18, 0.0);
        vec3 H = normalize(L + V);
        float shininess = mix(10.0, 42.0, max(w.w * 0.8, wetness * 0.9));
        float spec = pow(max(dot(N, H), 0.0), shininess) * (0.04 + wetness * 0.22 + w.w * 0.14) * ndl;

        vec3 hemi = mix(groundBounce, skyAmbient, N.y * 0.5 + 0.5);

        // Simple valley cavity AO lifts peaks and deepens concave basins.
        float valleyAO = mix(0.76, 1.04, smoothstep(-3.0, 18.0, vWorldPos.y));

        vec3 color = albedo * (hemi * valleyAO + sunCol * wrapDiff * 0.92) + sunCol * spec;

        // Analytic contact shadow ellipse right beneath the rover chassis.
        vec2 dv = vWorldPos.xz - uVehiclePos.xz;
        float vDistSq = dot(dv, dv);
        float heightDiff = abs(vWorldPos.y - uVehiclePos.y);
        float contactShadow = 1.0 - exp(-vDistSq * 0.18) * 0.42 * smoothstep(2.5, 0.0, heightDiff);
        color *= contactShadow;

        // ── Atmospheric Aerial Perspective Scattering ──
        float viewDist = length(cameraPosition - vWorldPos);
        float fogAmt = 1.0 - exp(-pow(viewDist * uFogDensity, 1.55));
        vec3 fogColor = evaluateSkyScattering(normalize(vWorldPos - cameraPosition), L);
        color = mix(color, fogColor, clamp(fogAmt, 0.0, 0.94));

        gl_FragColor = vec4(color, 1.0);
        if (uDirectOutput > 0.5) {
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      }
    `,
  }) as TerrainShaderMaterial;
}
