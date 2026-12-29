/**
 * Atmospheric Scattering Sky Dome Shader.
 *
 * Uses BackSide rendering on a large enclosing sphere centered on the camera.
 * Integrates analytical Rayleigh zenith-to-horizon decay with Henyey-Greenstein
 * Mie forward scattering and a soft anti-aliased solar disk.
 */

import * as THREE from 'three';
import { GLSL_ATMOSPHERE } from './common.glsl';

export interface AtmosphereMaterial extends THREE.ShaderMaterial {
  uniforms: {
    uSunDir: { value: THREE.Vector3 };
    uTime: { value: number };
    uDirectOutput: { value: number };
  };
}

export function createAtmosphereMaterial(sunDir: THREE.Vector3): AtmosphereMaterial {
  return new THREE.ShaderMaterial({
    name: 'AtmosphericScatteringSky',
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
      uTime: { value: 0 },
      uDirectOutput: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        // Position the dome around the camera so the sky is always at infinity.
        vWorldDir = position;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform float uTime;
      uniform float uDirectOutput;
      varying vec3 vWorldDir;

      ${GLSL_ATMOSPHERE}

      void main() {
        vec3 rd = normalize(vWorldDir);
        vec3 sDir = normalize(uSunDir);

        vec3 sky = evaluateSkyScattering(rd, sDir);

        // Crisp solar disk + warm corona masked cleanly above the horizon.
        float sunCos = dot(rd, sDir);
        float sunDisk = smoothstep(0.99935, 0.99975, sunCos);
        float sunGlow = pow(max(sunCos, 0.0), 48.0) * 0.42;
        vec3 diskColor = mix(vec3(1.0, 0.55, 0.25), vec3(1.0, 0.98, 0.90), smoothstep(0.03, 0.35, sDir.y));
        float horizonMask = smoothstep(-0.04, 0.03, rd.y);
        sky += (diskColor * (sunDisk * 5.2 + sunGlow)) * horizonMask;

        // Faint high-altitude twilight stars when the sun drops low.
        float starFade = smoothstep(0.14, -0.05, sDir.y) * smoothstep(0.05, 0.42, rd.y);
        if (starFade > 0.001) {
          vec2 starUv = floor(rd.xz / (rd.y + 0.35) * 190.0);
          float h = fract(sin(dot(starUv, vec2(127.1, 311.7))) * 43758.5453);
          float star = smoothstep(0.994, 0.999, h);
          sky += vec3(0.82, 0.88, 1.0) * star * starFade * 1.1;
        }

        gl_FragColor = vec4(sky, 1.0);
        if (uDirectOutput > 0.5) {
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      }
    `,
  }) as AtmosphereMaterial;
}
