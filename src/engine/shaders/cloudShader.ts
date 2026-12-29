/**
 * Volumetric Cloud Dome Shader (raymarched cloud slab).
 *
 * Traces rays through a curved horizontal cloud layer between [uCloudBase, uCloudTop],
 * evaluating drifting multi-octave billow density. Uses Beer-Powder self-shadowing
 * toward the sun and Henyey-Greenstein forward scattering for realistic silver
 * linings. Step count (uSteps) scales with the active Quality Preset.
 */

import * as THREE from 'three';
import { GLSL_ATMOSPHERE, GLSL_HASH_NOISE } from './common.glsl';

export interface VolumetricCloudMaterial extends THREE.ShaderMaterial {
  uniforms: {
    uTime: { value: number };
    uSunDir: { value: THREE.Vector3 };
    uWindDir: { value: THREE.Vector2 };
    uWindSpeed: { value: number };
    uSteps: { value: number };
    uCoverage: { value: number };
    uDirectOutput: { value: number };
  };
}

export function createVolumetricCloudMaterial(
  sunDir: THREE.Vector3,
  initialSteps = 22,
): VolumetricCloudMaterial {
  return new THREE.ShaderMaterial({
    name: 'VolumetricRaymarchedClouds',
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: sunDir.clone().normalize() },
      uWindDir: { value: new THREE.Vector2(0.82, 0.57).normalize() },
      uWindSpeed: { value: 1.0 },
      uSteps: { value: initialSteps },
      uCoverage: { value: 0.48 },
      uDirectOutput: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vRayDir;
      void main() {
        vRayDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec2 uWindDir;
      uniform float uWindSpeed;
      uniform float uSteps;
      uniform float uCoverage;
      uniform float uDirectOutput;

      varying vec3 vRayDir;

      ${GLSL_HASH_NOISE}
      ${GLSL_ATMOSPHERE}

      // Evaluates sculpted cumulus density inside normalized slab height h ∈ [0, 1].
      float sampleCloudDensity(vec2 xz, float h) {
        vec2 drift = uWindDir * (uTime * (4.2 + uWindSpeed * 5.0));
        vec2 p = (xz + drift) * 0.0022;

        // Large-scale weather silhouette + higher-frequency wispy edges.
        float baseShape = fbm2(p);
        float detail = vnoise2(p * 3.7 - drift * 0.0008 + vec2(3.1, 7.9));
        float shape = baseShape * 0.78 + detail * 0.22;

        // Vertical anvil profile: soft flat bottom, puffy rounded tops.
        float heightProfile = smoothstep(0.0, 0.18, h) * smoothstep(1.0, 0.42, h);
        float eroded = smoothstep(uCoverage, uCoverage + 0.30, shape * (0.68 + 0.52 * heightProfile));
        return eroded * heightProfile;
      }

      void main() {
        vec3 rd = normalize(vRayDir);
        // Only trace upper sky hemisphere; melt out smoothly toward the horizon.
        if (rd.y <= 0.025) discard;

        vec3 sDir = normalize(uSunDir);
        float horizonFade = smoothstep(0.025, 0.18, rd.y);

        // Slab altitudes (relative units scaled against cloud noise frequency).
        float baseAlt = 180.0;
        float topAlt = 310.0;
        float tEnter = baseAlt / rd.y;
        float tExit = topAlt / rd.y;

        // Clamp far grazing horizon rays so samples remain dense and crisp.
        float maxRayDist = 1800.0;
        tExit = min(tExit, maxRayDist);
        if (tExit <= tEnter) discard;

        int maxSteps = int(clamp(uSteps, 8.0, 40.0));
        float dt = (tExit - tEnter) / float(maxSteps);

        // Interleaved dithering breaks visible banding at lower step counts.
        float jitter = hash21(gl_FragCoord.xy) * dt;
        float t = tEnter + jitter;

        // Scattering palette aligned with sun elevation.
        float dayAmt = smoothstep(-0.08, 0.26, sDir.y);
        float goldenAmt = smoothstep(-0.10, 0.08, sDir.y) * (1.0 - smoothstep(0.14, 0.46, sDir.y));
        vec3 sunLightCol = mix(vec3(0.45, 0.42, 0.55), vec3(1.18, 1.12, 1.04), dayAmt);
        sunLightCol = mix(sunLightCol, vec3(1.38, 0.72, 0.38), goldenAmt * 0.85);
        vec3 ambientCol = mix(vec3(0.12, 0.16, 0.26), vec3(0.50, 0.64, 0.84), dayAmt);
        ambientCol = mix(ambientCol, vec3(0.52, 0.42, 0.50), goldenAmt * 0.6);

        // Henyey-Greenstein forward scattering gives luminous cloud silver linings.
        float cosTheta = dot(rd, sDir);
        float silverLining = mix(0.65, 1.85, hgPhase(cosTheta, 0.62) * 0.9);

        vec3 accumLight = vec3(0.0);
        float transmittance = 1.0;

        for (int i = 0; i < 40; i++) {
          if (i >= maxSteps || transmittance < 0.03) break;

          vec3 pos = rd * t;
          float h = clamp((pos.y - baseAlt) / (topAlt - baseAlt), 0.0, 1.0);
          float density = sampleCloudDensity(pos.xz, h);

          if (density > 0.005) {
            // Fast 2-tap directional sun march for self-shadowing (Beer-Powder term).
            vec3 sunStep = sDir * 42.0;
            float occ = 0.0;
            for (int j = 1; j <= 2; j++) {
              vec3 sPos = pos + sunStep * float(j);
              float sH = clamp((sPos.y - baseAlt) / (topAlt - baseAlt), 0.0, 1.0);
              occ += sampleCloudDensity(sPos.xz, sH) * 0.62;
            }
            float beer = exp(-occ * 1.45);
            float powder = 1.0 - exp(-density * 2.4);
            float lit = beer * mix(0.75, 1.0, powder) * silverLining;

            vec3 stepColor = ambientCol * (0.62 + 0.38 * h) + sunLightCol * lit * 0.95;

            float stepAlpha = 1.0 - exp(-density * dt * 0.032);
            accumLight += transmittance * stepColor * stepAlpha;
            transmittance *= (1.0 - stepAlpha);
          }

          t += dt;
        }

        float alpha = (1.0 - transmittance) * horizonFade;
        if (alpha < 0.004) discard;

        // Aerial haze tint blends distant horizon clouds smoothly into the sky.
        vec3 hazeCol = evaluateSkyScattering(vec3(rd.x, max(rd.y, 0.05), rd.z), sDir);
        vec3 finalColor = mix(hazeCol, accumLight / max(1.0 - transmittance, 0.001), smoothstep(0.04, 0.30, rd.y));

        gl_FragColor = vec4(finalColor, alpha * 0.94);
        if (uDirectOutput > 0.5) {
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      }
    `,
  }) as VolumetricCloudMaterial;
}
