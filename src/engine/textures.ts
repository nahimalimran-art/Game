/**
 * Procedural CanvasTexture PBR Generators (Albedo, Roughness, Bump/Normal).
 * Zero external assets / zero 404 risk. Every color texture uses SRGBColorSpace,
 * data maps stay in linear NoColorSpace, and anisotropic filtering keeps road,
 * trail, tire, and carbon surfaces crisp at grazing riding angles.
 */

import * as THREE from 'three';

export interface PBRTextureSet {
  albedo: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
  dispose: () => void;
}

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function finalizeTex(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  maxAnisotropy: number,
  wrapS: THREE.Wrapping = THREE.RepeatWrapping,
  wrapT: THREE.Wrapping = THREE.RepeatWrapping,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = wrapS;
  tex.wrapT = wrapT;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Main alpine asphalt mountain road PBR texture set. */
export function createRoadTextures(maxAnisotropy: number): PBRTextureSet {
  const size = 512;
  const rng = makeRng(1337);

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const ctx = albedoCanvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const u = x / size;
      const trackL = Math.exp(-Math.pow((u - 0.28) / 0.09, 2));
      const trackR = Math.exp(-Math.pow((u - 0.72) / 0.09, 2));
      const crown = 1.0 - Math.pow((u - 0.5) * 2.0, 4) * 0.14;
      const wear = (trackL + trackR) * 16;
      const grain = (rng() - 0.5) * 22;

      const edgeDist = Math.min(u, 1.0 - u);
      const gravelMix = Math.max(0, Math.min(1, (0.095 - edgeDist) / 0.075));

      const baseR = Math.max(16, Math.min(255, (46 - wear) * crown + grain));
      const baseG = Math.max(16, Math.min(255, (50 - wear) * crown + grain));
      const baseB = Math.max(20, Math.min(255, (56 - wear) * crown + grain));

      const gravR = 118 + grain * 1.1;
      const gravG = 101 + grain * 1.0;
      const gravB = 82 + grain * 0.9;

      data[idx] = baseR * (1 - gravelMix) + gravR * gravelMix;
      data[idx + 1] = baseG * (1 - gravelMix) + gravG * gravelMix;
      data[idx + 2] = baseB * (1 - gravelMix) + gravB * gravelMix;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  ctx.fillStyle = 'rgba(228, 232, 236, 0.86)';
  ctx.fillRect(Math.floor(size * 0.098), 0, Math.floor(size * 0.02), size);
  ctx.fillRect(Math.floor(size * 0.882), 0, Math.floor(size * 0.02), size);

  ctx.fillStyle = 'rgba(242, 168, 46, 0.94)';
  for (let i = 0; i < 2; i++) {
    ctx.fillRect(Math.floor(size * 0.489), Math.floor(i * 256 + 34), Math.floor(size * 0.022), 124);
  }

  const rCanvas = document.createElement('canvas');
  rCanvas.width = 256;
  rCanvas.height = 256;
  const rCtx = rCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(256, 256);

  const bCanvas = document.createElement('canvas');
  bCanvas.width = 256;
  bCanvas.height = 256;
  const bCtx = bCanvas.getContext('2d')!;
  const bImg = bCtx.createImageData(256, 256);

  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const i = (y * 256 + x) * 4;
      const u = x / 256;
      const n = rng();
      const track =
        Math.exp(-Math.pow((u - 0.28) / 0.09, 2)) +
        Math.exp(-Math.pow((u - 0.72) / 0.09, 2));
      const roughVal = Math.max(122, Math.min(246, 214 - track * 54 + (n - 0.5) * 32));
      rImg.data[i] = rImg.data[i + 1] = rImg.data[i + 2] = roughVal;
      rImg.data[i + 3] = 255;

      const bumpVal = Math.max(0, Math.min(255, 118 + (n - 0.5) * 120));
      bImg.data[i] = bImg.data[i + 1] = bImg.data[i + 2] = bumpVal;
      bImg.data[i + 3] = 255;
    }
  }
  rCtx.putImageData(rImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  const albedo = finalizeTex(albedoCanvas, true, maxAnisotropy, THREE.ClampToEdgeWrapping, THREE.RepeatWrapping);
  const roughness = finalizeTex(rCanvas, false, maxAnisotropy, THREE.ClampToEdgeWrapping, THREE.RepeatWrapping);
  const bump = finalizeTex(bCanvas, false, maxAnisotropy, THREE.ClampToEdgeWrapping, THREE.RepeatWrapping);
  return { albedo, roughness, bump, dispose: () => { albedo.dispose(); roughness.dispose(); bump.dispose(); } };
}

/** Rugged packed dirt & embedded gravel texture for steep mountain climbing trails. */
export function createDirtTrailTextures(maxAnisotropy: number): PBRTextureSet {
  const size = 256;
  const rng = makeRng(8088);

  const aC = document.createElement('canvas');
  const rC = document.createElement('canvas');
  const bC = document.createElement('canvas');
  aC.width = rC.width = bC.width = size;
  aC.height = rC.height = bC.height = size;

  const aCtx = aC.getContext('2d')!;
  const rCtx = rC.getContext('2d')!;
  const bCtx = bC.getContext('2d')!;
  const aImg = aCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const u = x / size;
      // Twin tire rut grooves down the trail center
      const rut = Math.exp(-Math.pow((u - 0.5) / 0.16, 2));
      const grit = (rng() - 0.5) * 34;
      const pebble = rng() > 0.96 ? 28 : 0;
      const edgeFade = Math.max(0, Math.min(1, Math.min(u, 1 - u) * 5));

      aImg.data[i] = Math.max(30, Math.min(255, (112 - rut * 22) + grit + pebble + (1 - edgeFade) * 10));
      aImg.data[i + 1] = Math.max(25, Math.min(255, (86 - rut * 18) + grit * 0.88 + pebble * 0.9));
      aImg.data[i + 2] = Math.max(20, Math.min(255, (62 - rut * 14) + grit * 0.72 + pebble * 0.8));
      aImg.data[i + 3] = 255;

      const rv = Math.max(175, Math.min(250, 224 + grit * 0.5 - rut * 20));
      rImg.data[i] = rImg.data[i + 1] = rImg.data[i + 2] = rv;
      rImg.data[i + 3] = 255;

      const bv = Math.max(0, Math.min(255, 118 + grit * 1.4 + pebble * 2.2 - rut * 38));
      bImg.data[i] = bImg.data[i + 1] = bImg.data[i + 2] = bv;
      bImg.data[i + 3] = 255;
    }
  }
  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  const albedo = finalizeTex(aC, true, maxAnisotropy, THREE.ClampToEdgeWrapping, THREE.RepeatWrapping);
  const roughness = finalizeTex(rC, false, maxAnisotropy, THREE.ClampToEdgeWrapping, THREE.RepeatWrapping);
  const bump = finalizeTex(bC, false, maxAnisotropy, THREE.ClampToEdgeWrapping, THREE.RepeatWrapping);
  return { albedo, roughness, bump, dispose: () => { albedo.dispose(); roughness.dispose(); bump.dispose(); } };
}

/** Timber plank & high-visibility orange chevron deck texture for jump ramps. */
export function createRampDeckTextures(maxAnisotropy: number): PBRTextureSet {
  const size = 256;
  const rng = makeRng(4411);

  const aC = document.createElement('canvas');
  const rC = document.createElement('canvas');
  const bC = document.createElement('canvas');
  aC.width = rC.width = bC.width = size;
  aC.height = rC.height = bC.height = size;

  const aCtx = aC.getContext('2d')!;
  const rCtx = rC.getContext('2d')!;
  const bCtx = bC.getContext('2d')!;

  aCtx.fillStyle = '#6c523b';
  aCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#c8c8c8';
  rCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Horizontal weathered timber slats with subtle seam grooves
  const plankCount = 12;
  const ph = size / plankCount;
  for (let p = 0; p < plankCount; p++) {
    const shade = (rng() - 0.5) * 24;
    aCtx.fillStyle = `rgb(${108 + shade}, ${82 + shade * 0.8}, ${58 + shade * 0.6})`;
    aCtx.fillRect(0, p * ph + 1, size, ph - 2);
    aCtx.fillStyle = 'rgba(20, 14, 8, 0.55)';
    aCtx.fillRect(0, p * ph, size, 2);

    bCtx.fillStyle = '#303030';
    bCtx.fillRect(0, p * ph, size, 2);
    bCtx.fillStyle = '#a4a4a4';
    bCtx.fillRect(0, p * ph + 2, size, ph - 2);
  }

  // Painted racing-orange launch chevrons near ramp takeoff edge
  aCtx.strokeStyle = 'rgba(245, 158, 11, 0.90)';
  aCtx.lineWidth = 14;
  for (let c = 0; c < 3; c++) {
    const cy = 62 + c * 68;
    aCtx.beginPath();
    aCtx.moveTo(40, cy + 28);
    aCtx.lineTo(size / 2, cy - 16);
    aCtx.lineTo(size - 40, cy + 28);
    aCtx.stroke();
  }

  const albedo = finalizeTex(aC, true, maxAnisotropy);
  const roughness = finalizeTex(rC, false, maxAnisotropy);
  const bump = finalizeTex(bC, false, maxAnisotropy);
  return { albedo, roughness, bump, dispose: () => { albedo.dispose(); roughness.dispose(); bump.dispose(); } };
}

/** Woven matte carbon-fiber PBR map for dirt bike shrouds, guards, and muffler tip. */
export function createCarbonFiberTextures(maxAnisotropy: number): PBRTextureSet {
  const size = 128;
  const aC = document.createElement('canvas');
  const rC = document.createElement('canvas');
  const bC = document.createElement('canvas');
  aC.width = rC.width = bC.width = size;
  aC.height = rC.height = bC.height = size;

  const aCtx = aC.getContext('2d')!;
  const rCtx = rC.getContext('2d')!;
  const bCtx = bC.getContext('2d')!;

  const cell = 8;
  for (let y = 0; y < size; y += cell) {
    for (let x = 0; x < size; x += cell) {
      const alt = ((x + y) / cell) % 2 === 0;
      aCtx.fillStyle = alt ? '#1d2229' : '#2c333d';
      aCtx.fillRect(x, y, cell, cell);
      rCtx.fillStyle = alt ? '#7a7a7a' : '#b2b2b2';
      rCtx.fillRect(x, y, cell, cell);
      bCtx.fillStyle = alt ? '#606060' : '#c0c0c0';
      bCtx.fillRect(x, y, cell, cell);
    }
  }

  const albedo = finalizeTex(aC, true, maxAnisotropy);
  const roughness = finalizeTex(rC, false, maxAnisotropy);
  const bump = finalizeTex(bC, false, maxAnisotropy);
  albedo.repeat.set(3, 3);
  roughness.repeat.set(3, 3);
  bump.repeat.set(3, 3);
  return { albedo, roughness, bump, dispose: () => { albedo.dispose(); roughness.dispose(); bump.dispose(); } };
}

/** Procedural knobby dirt-tire sidewall & tread roughness/bump map. */
export function createTireTreadTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#383838';
  ctx.fillRect(0, 0, size, size);

  ctx.fillStyle = '#e0e0e0';
  for (let y = 0; y < size; y += 16) {
    const off = (y / 16) % 2 === 0 ? 4 : 18;
    for (let x = off; x < size; x += 28) {
      ctx.fillRect(x, y + 2, 16, 10);
    }
  }
  return finalizeTex(c, false, maxAnisotropy);
}

/** Soft radial ground contact shadow beneath the bike wheels & frame. */
export function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createRadialGradient(
    size / 2,
    size / 2,
    size * 0.06,
    size / 2,
    size / 2,
    size * 0.48,
  );
  grad.addColorStop(0.0, 'rgba(6, 10, 14, 0.72)');
  grad.addColorStop(0.55, 'rgba(6, 10, 14, 0.30)');
  grad.addColorStop(1.0, 'rgba(6, 10, 14, 0.0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Soft radial billboard sprite used by dust/mud/spark particle trails. */
export function createParticleSpriteTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createRadialGradient(
    size / 2,
    size / 2,
    2,
    size / 2,
    size / 2,
    size * 0.48,
  );
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.45, 'rgba(255, 255, 255, 0.58)');
  grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}
