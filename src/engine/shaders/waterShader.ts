/**
 * Gerstner Wave Water Shader with Depth Absorption, Shoreline Foam, and Fresnel
 * Sky Reflections.
 *
 * Samples the pre-baked terrain depth DataTexture so shallow lakeside coves glow
 * bright turquoise, deep centers fall off via Beer-Lambert absorption into rich
 * cobalt, and animated lacy foam hugs the exact terrain contour line.
 */

import * as THREE from 'three';
import { WORLD_CONFIG } from '../config';
import { GLSL_ATMOSPHERE, GLSL_HASH_NOISE } from './common.glsl';

export interface WaterShaderMaterial extends THREE.ShaderMaterial {
  uniforms: {
    uTime: { value: number };
    uSunDir: { value: THREE.Vector3 };
    uDepthMap: { value: THREE.DataTexture };
    uDepthExtent: { value: number };
    uFogDensity: { value: number };
    uWindSpeed: { value: number };
    uDirectOutput: { value: number };
  };
}

export function createWaterShaderMaterial(
  sunDir: THREE.Vector3,
  depthMap: THREE.DataTexture,
): WaterShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'GerstnerLakeWaterShader',
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: sunDir.clone().normalize() },
      uDepthMap: { value: depthMap },
      uDepthExtent: { value: WORLD_CONFIG.waterDepthExtent },
      uFogDensity: { value: 0.0028 },
      uWindSpeed: { value: 0.85 },
      uDirectOutput: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWindSpeed;

      varying vec3 vWorldPos;
      varying vec3 vWaveNormal;

      // Accumulates a single directional Gerstner wave crest and analytic tangent frame.
      vec3 gerstnerWave(vec4 wave, vec3 p, float t, inout vec3 tangent, inout vec3 binormal) {
        float steepness = wave.z;
        float wavelength = wave.w;
        float k = 6.2831853 / wavelength;
        float c = sqrt(9.8 / k);
        vec2 d = normalize(wave.xy);
        float f = k * (dot(d, p.xz) - c * t);
        float a = steepness / k;

        tangent += vec3(
          -d.x * d.x * (steepness * sin(f)),
          d.x * (steepness * cos(f)),
          -d.x * d.y * (steepness * sin(f))
        );
        binormal += vec3(
          -d.x * d.y * (steepness * sin(f)),
          d.y * (steepness * cos(f)),
          -d.y * d.y * (steepness * sin(f))
        );

        return vec3(
          d.x * (a * cos(f)),
          a * sin(f),
          d.y * (a * cos(f))
        );
      }

      void main() {
        vec4 worldBase = modelMatrix * vec4(position, 1.0);
        float speedScale = 0.65 + uWindSpeed * 0.55;
        float t = uTime * speedScale;
        float amp = 0.55 + uWindSpeed * 0.45;

        vec3 tangent = vec3(1.0, 0.0, 0.0);
        vec3 binormal = vec3(0.0, 0.0, 1.0);
        vec3 offset = vec3(0.0);

        // Three crossed wave trains break repetitive grid patterns.
        offset += gerstnerWave(vec4(1.0, 0.35, 0.08 * amp, 22.0), worldBase.xyz, t, tangent, binormal);
        offset += gerstnerWave(vec4(-0.4, 0.92, 0.055 * amp, 11.5), worldBase.xyz, t * 1.15, tangent, binormal);
        offset += gerstnerWave(vec4(0.62, -0.78, 0.035 * amp, 6.2), worldBase.xyz, t * 1.32, tangent, binormal);

        vec3 displaced = worldBase.xyz + offset;
        vWorldPos = displaced;
        vWaveNormal = normalize(cross(binormal, tangent));

        gl_Position = projectionMatrix * viewMatrix * vec4(displaced, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform sampler2D uDepthMap;
      uniform float uDepthExtent;
      uniform float uFogDensity;
      uniform float uWindSpeed;
      uniform float uDirectOutput;

      varying vec3 vWorldPos;
      varying vec3 vWaveNormal;

      ${GLSL_HASH_NOISE}
      ${GLSL_ATMOSPHERE}

      void main() {
        // Sample pre-baked terrain depth map in world XZ [-uDepthExtent..+uDepthExtent].
        vec2 dUv = vWorldPos.xz / (uDepthExtent * 2.0) + 0.5;
        float rawD = texture2D(uDepthMap, clamp(dUv, 0.0, 1.0)).r;
        // Decode [0..1] back to meters [-12..+20].
        float depth = mix(-12.0, 20.0, rawD);

        // Discard pixels cleanly far inland above water to prevent overdraw artifacts.
        if (depth < -0.35) discard;

        // Animated fine capillary ripple normals layered over Gerstner swell.
        float flow = uTime * (0.28 + uWindSpeed * 0.16);
        vec2 p1 = vWorldPos.xz * 0.34 + vec2(flow * 0.8, flow * 0.32);
        vec2 p2 = vWorldPos.xz * 0.68 - vec2(flow * 0.45, flow * 0.72);
        float r1 = fbm2(p1);
        float r2 = fbm2(p2);
        vec3 ripple = vec3((r1 - 0.5) * 0.24 + (r2 - 0.5) * 0.14, 0.0, (r2 - 0.5) * 0.24 - (r1 - 0.5) * 0.14);

        vec3 N = normalize(vWaveNormal + ripple);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);

        // Schlick Fresnel (water IOR = 1.333 -> F0 ≈ 0.02).
        float ndv = max(dot(N, V), 0.0);
        float fresnel = 0.02 + 0.98 * pow(1.0 - ndv, 4.5);

        // Beer-Lambert color absorption from crystalline shallow turquoise to deep alpine cobalt.
        float safeDepth = max(depth, 0.0);
        vec3 shallowCol = vec3(0.14, 0.58, 0.56);
        vec3 deepCol = vec3(0.03, 0.13, 0.26);
        vec3 absorb = mix(shallowCol, deepCol, 1.0 - exp(-safeDepth * 0.28));

        // Modulate water body luminance by sun elevation.
        float dayAmt = smoothstep(-0.08, 0.26, L.y);
        float goldenAmt = smoothstep(-0.08, 0.10, L.y) * (1.0 - smoothstep(0.14, 0.46, L.y));
        absorb *= mix(0.28, 1.0, dayAmt);

        // Coupled atmospheric sky reflection along mirror ray.
        vec3 R = reflect(-V, N);
        R.y = max(R.y, 0.015);
        vec3 skyRefl = evaluateSkyScattering(R, L);

        // Crisp sun specular glitter across capillary ripples.
        vec3 H = normalize(L + V);
        float specTight = pow(max(dot(N, H), 0.0), 260.0) * 2.8;
        float specBroad = pow(max(dot(N, H), 0.0), 36.0) * 0.22;
        vec3 sunCol = mix(vec3(0.5, 0.4, 0.45), vec3(1.0, 0.96, 0.88), dayAmt);
        sunCol = mix(sunCol, vec3(1.0, 0.62, 0.28), goldenAmt * 0.85);

        // Gentle subsurface turquoise glow peeking through sunlit wave crests.
        float sss = pow(max(dot(V, -L), 0.0), 3.0) * max(vWorldPos.y * 1.4, 0.0) * 0.35 * dayAmt;
        vec3 sssCol = vec3(0.12, 0.72, 0.66) * sss;

        // Animated shoreline foam ribbon hugging terrain intersection.
        float foamNoise = vnoise2(vWorldPos.xz * 1.35 + vec2(uTime * 0.4, -uTime * 0.3));
        float shoreWave = sin(safeDepth * 4.8 - uTime * 2.1 + foamNoise * 3.0) * 0.5 + 0.5;
        float shoreEdge = 1.0 - smoothstep(0.0, 1.45, safeDepth);
        float foam = smoothstep(0.45, 0.85, shoreEdge * (0.65 + shoreWave * 0.55) + foamNoise * 0.22 * shoreEdge);

        // Blend water body, sky reflection, specular glitter, and foam.
        vec3 color = mix(absorb + sssCol, skyRefl, clamp(fresnel * 0.92 + 0.08, 0.0, 0.94));
        color += sunCol * (specTight + specBroad);
        vec3 foamCol = mix(vec3(0.48, 0.54, 0.64), vec3(0.95, 0.97, 0.99), dayAmt);
        color = mix(color, foamCol, foam * 0.86);

        // Soft shoreline transparency fade so water never hard-clips against beaches.
        float edgeAlpha = smoothstep(0.0, 0.48, safeDepth + 0.04);
        float alpha = clamp(mix(0.45, 0.96, fresnel * 0.55 + edgeAlpha * 0.65), 0.0, 0.96) * edgeAlpha;

        // Match horizon atmospheric fog.
        float viewDist = length(cameraPosition - vWorldPos);
        float fogAmt = 1.0 - exp(-pow(viewDist * uFogDensity, 1.55));
        vec3 fogColor = evaluateSkyScattering(normalize(vWorldPos - cameraPosition), L);
        color = mix(color, fogColor, clamp(fogAmt, 0.0, 0.94));

        gl_FragColor = vec4(color, alpha);
        if (uDirectOutput > 0.5) {
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      }
    `,
  }) as WaterShaderMaterial;
}
