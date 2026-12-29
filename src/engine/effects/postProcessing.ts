/**
 * Cinematic Post-Processing Pipeline (EffectComposer).
 *
 * Passes:
 *   1. RenderPass             — Renders linear HDR world scene.
 *   2. UnrealBloomPass        — Half-res subtle glow on sun, LED headlight/brake,
 *                               ramp launch strips, nitro flames & landing sparks.
 *   3. MotionVignetteGrading  — Single fused custom pass for velocity/boost radial
 *                               motion blur, subtle radial speed lines, micro
 *                               chromatic aberration at boost peak, golden-hour
 *                               color grading, and soft edge vignette.
 *   4. OutputPass             — Applies ACESFilmicToneMapping + sRGB conversion.
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

const MotionVignetteGradingShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    /** [0..1] driven by speed and rapid acceleration / nitro boost. */
    uSpeedFx: { value: 0 },
    /** [0..1] subtle chromatic & radial speed lines intensity during nitro boost. */
    uBoostFx: { value: 0 },
    /** [0..1] subtle golden-hour warmth grading. */
    uGoldenHour: { value: 0.5 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uSpeedFx;
    uniform float uBoostFx;
    uniform float uGoldenHour;
    varying vec2 vUv;

    float hashAngle(float x) {
      return fract(sin(x * 127.1 + floor(uTime * 22.0) * 31.7) * 43758.5453);
    }

    void main() {
      vec2 centered = vUv - 0.5;
      float dist = length(centered);
      vec2 dir = dist > 0.0001 ? centered / dist : vec2(0.0);

      // 1. Subtle velocity-based radial motion blur near screen periphery
      float blurAmt = (uSpeedFx * 0.0085 + uBoostFx * 0.011) * smoothstep(0.18, 0.72, dist);
      vec3 col = vec3(0.0);
      if (blurAmt > 0.0006) {
        col += texture2D(tDiffuse, vUv).rgb * 0.34;
        col += texture2D(tDiffuse, vUv - dir * blurAmt * 0.55).rgb * 0.24;
        col += texture2D(tDiffuse, vUv - dir * blurAmt * 1.15).rgb * 0.18;
        col += texture2D(tDiffuse, vUv - dir * blurAmt * 1.80).rgb * 0.14;
        col += texture2D(tDiffuse, vUv - dir * blurAmt * 2.45).rgb * 0.10;
      } else {
        col = texture2D(tDiffuse, vUv).rgb;
      }

      // 2. Micro chromatic edge split strictly during nitro boost
      if (uBoostFx > 0.04) {
        float ca = uBoostFx * dist * 0.0065;
        col.r = mix(col.r, texture2D(tDiffuse, vUv + dir * ca).r, 0.65);
        col.b = mix(col.b, texture2D(tDiffuse, vUv - dir * ca).b, 0.65);
      }

      // 3. Subtle crisp radial speed lines fading in at high speed / boost
      float linePower = clamp(uSpeedFx * 0.5 + uBoostFx * 0.9, 0.0, 1.0);
      if (linePower > 0.06) {
        float angle = atan(centered.y, centered.x);
        float streak = smoothstep(0.945, 0.996, sin(angle * 48.0 + hashAngle(floor(angle * 16.0)) * 6.28));
        float radialMask = smoothstep(0.32, 0.68, dist);
        col += vec3(0.96, 0.92, 0.85) * streak * radialMask * linePower * 0.14;
      }

      // 4. Subtle cinematic warm-highlight / cool-shadow color grading
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      vec3 shadowTint = mix(vec3(0.96, 0.98, 1.04), vec3(0.94, 0.96, 1.06), uGoldenHour);
      vec3 highlightTint = mix(vec3(1.02, 1.01, 0.98), vec3(1.06, 0.99, 0.90), uGoldenHour);
      col *= mix(shadowTint, highlightTint, smoothstep(0.15, 0.85, luma));

      // Mild S-curve contrast pop without crushing mountain shadows
      col = max(col, vec3(0.0));
      col = mix(col, col * 1.06, smoothstep(0.0, 1.0, luma));

      // 5. Soft cinematic vignette framing the bike & horizon
      float vig = smoothstep(0.92, 0.28, dist * (1.06 + uBoostFx * 0.12));
      col *= mix(0.68, 1.0, vig);

      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

export class PostProcessingPipeline {
  public readonly composer: EffectComposer;
  public readonly bloomPass: UnrealBloomPass;
  public readonly fxPass: ShaderPass;
  private readonly outputPass: OutputPass;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    width: number,
    height: number,
    bloomStrength: number,
  ) {
    this.composer = new EffectComposer(renderer);
    this.composer.setSize(width, height);

    const renderPass = new RenderPass(scene, camera);
    this.composer.addPass(renderPass);

    // Half-resolution bloom target keeps GPU cost very light on mid-range hardware
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(1, Math.floor(width * 0.5)), Math.max(1, Math.floor(height * 0.5))),
      bloomStrength,
      0.38,
      0.88,
    );
    this.composer.addPass(this.bloomPass);

    this.fxPass = new ShaderPass(MotionVignetteGradingShader);
    this.composer.addPass(this.fxPass);

    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);
  }

  public setSize(width: number, height: number): void {
    this.composer.setSize(width, height);
    this.bloomPass.resolution.set(
      Math.max(1, Math.floor(width * 0.5)),
      Math.max(1, Math.floor(height * 0.5)),
    );
  }

  public updateUniforms(
    time: number,
    speedFx: number,
    boostFx: number,
    goldenHour: number,
    bloomStrength: number,
  ): void {
    this.bloomPass.strength = bloomStrength + boostFx * 0.16;
    this.fxPass.uniforms.uTime.value = time;
    this.fxPass.uniforms.uSpeedFx.value = speedFx;
    this.fxPass.uniforms.uBoostFx.value = boostFx;
    this.fxPass.uniforms.uGoldenHour.value = goldenHour;
  }

  public render(): void {
    this.composer.render();
  }

  public dispose(): void {
    this.bloomPass.dispose();
    this.composer.dispose();
  }
}
