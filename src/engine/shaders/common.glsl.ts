/**
 * Shared GLSL utility chunks for procedural noise and atmospheric scattering.
 * Sharing the exact sky evaluation formula across sky dome, volumetric clouds,
 * terrain aerial perspective, and water Fresnel reflections guarantees visual
 * cohesion across every time of day.
 */

export const GLSL_HASH_NOISE = /* glsl */ `
  // Lightweight hash & value-noise helpers used across terrain, cloud, and water shaders.
  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float vnoise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm2(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      v += a * vnoise2(p);
      p = rot * p * 2.04 + vec2(11.3, 5.7);
      a *= 0.5;
    }
    return v;
  }
`;

export const GLSL_ATMOSPHERE = /* glsl */ `
  // Analytical Rayleigh + Mie single-scattering approximation.
  // Provides physically plausible blue zenith, warm horizon band, solar aureole,
  // and sunset reddening without expensive multi-pass lookup tables.

  float hgPhase(float cosTheta, float g) {
    float g2 = g * g;
    return (1.0 - g2) / (4.0 * 3.14159265 * pow(max(1.0 + g2 - 2.0 * g * cosTheta, 0.0001), 1.5));
  }

  vec3 evaluateSkyScattering(vec3 viewDir, vec3 sunDir) {
    vec3 rd = normalize(viewDir);
    float elev = clamp(rd.y, -0.15, 1.0);
    float sunY = sunDir.y;

    // Day / golden-hour / twilight weighting driven by solar elevation.
    float dayAmt = smoothstep(-0.08, 0.28, sunY);
    float goldenAmt = smoothstep(-0.10, 0.08, sunY) * (1.0 - smoothstep(0.14, 0.48, sunY));

    // Wavelength-inspired Rayleigh zenith & horizon colors.
    vec3 zenithDay = vec3(0.12, 0.34, 0.72);
    vec3 zenithDusk = vec3(0.05, 0.10, 0.26);
    vec3 zenithCol = mix(zenithDusk, zenithDay, dayAmt);

    vec3 horizonDay = vec3(0.56, 0.74, 0.92);
    vec3 horizonGold = vec3(0.96, 0.52, 0.26);
    vec3 horizonNight = vec3(0.08, 0.12, 0.22);
    vec3 horizonCol = mix(horizonNight, horizonDay, dayAmt);
    horizonCol = mix(horizonCol, horizonGold, goldenAmt * 0.85);

    // Optical air mass curve thickens scattering near the horizon.
    float horizonFactor = exp(-max(elev, 0.0) * 5.2);
    vec3 sky = mix(zenithCol, horizonCol, pow(horizonFactor, 0.85));

    // Directional Mie forward scattering around the sun disk.
    float mu = dot(rd, normalize(sunDir));
    float mieWide = hgPhase(mu, 0.52) * 0.35;
    float mieTight = hgPhase(mu, 0.88) * 0.18;
    vec3 sunTint = mix(vec3(1.0, 0.42, 0.16), vec3(1.0, 0.96, 0.88), smoothstep(0.02, 0.38, sunY));
    sky += sunTint * (mieWide * (0.45 + horizonFactor * 0.9) + mieTight) * smoothstep(-0.14, 0.05, sunY);

    // Subtle below-horizon ground bounce so water reflections stay warm near the horizon.
    vec3 belowCol = mix(horizonCol * 0.72, vec3(0.09, 0.13, 0.18), smoothstep(0.0, -0.22, rd.y));
    sky = mix(belowCol, sky, smoothstep(-0.08, 0.02, rd.y));

    return max(sky, vec3(0.0));
  }
`;
