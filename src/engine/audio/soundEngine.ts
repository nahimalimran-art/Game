/**
 * Procedural Web Audio API Sound Engine for Alpine Horizon.
 *
 * Zero external audio files — every sound is synthesized in real time:
 *   - Enduro 450cc single-cylinder 4-stroke engine (sub thump, sawtooth body,
 *     airbox bite, combustion-rate AM modulation, soft-clip overdrive, gear pops)
 *   - Nitro boost jet roar & turbine spool
 *   - Surface-reactive tire roost, gravel crunch, drift chirp & water splash
 *   - High-speed wind rush & ambient alpine mountain breeze
 *   - One-shot jump launch whoosh & heavy landing suspension/gravel impacts
 *   - Subtle tactile click for camera switching
 *
 * Unlocks cleanly on the first user gesture and safely no-ops if Web Audio
 * is unavailable or suspended.
 */

import type { SurfaceType } from '../config';

export interface BikeAudioState {
  rpm: number;
  speedKmh: number;
  throttleActive: boolean;
  braking: boolean;
  isBoosting: boolean;
  isAirborne: boolean;
  gear: string;
  surface: SurfaceType;
  roostIntensity: number;
  driftSlip: number;
  landingImpact: number;
  windStrength: number;
  isHelmetCam: boolean;
}

function makeSoftClipCurve(amount: number): Float32Array<ArrayBuffer> {
  const samples = 256;
  const buf = new ArrayBuffer(samples * 4);
  const curve = new Float32Array(buf);
  const k = Math.max(0.5, amount);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = Math.tanh(x * k) / Math.tanh(k);
  }
  return curve;
}

function createNoiseBuffer(
  ctx: AudioContext,
  durationSec: number,
  pink: boolean,
): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);

  if (pink) {
    // Paul Kellet's economical pink-noise filter for warm wind & tire hiss
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.969 * b2 + white * 0.153852;
      b3 = 0.8665 * b3 + white * 0.3104856;
      b4 = 0.55 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.016898;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.095;
      b6 = white * 0.115926;
    }
  } else {
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
  }

  return buffer;
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private pinkNoiseBuf: AudioBuffer | null = null;
  private whiteNoiseBuf: AudioBuffer | null = null;

  // Engine synth graph
  private engineSubOsc: OscillatorNode | null = null;
  private engineBodyOsc: OscillatorNode | null = null;
  private engineBiteOsc: OscillatorNode | null = null;
  private enginePulseLfo: OscillatorNode | null = null;
  private enginePulseGain: GainNode | null = null;
  private engineIntakeGain: GainNode | null = null;
  private engineIntakeFilter: BiquadFilterNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineBodyGain: GainNode | null = null;
  private engineBusGain: GainNode | null = null;

  // Nitro boost graph
  private boostFilter: BiquadFilterNode | null = null;
  private boostNoiseGain: GainNode | null = null;
  private boostTurbineOsc: OscillatorNode | null = null;
  private boostTurbineGain: GainNode | null = null;

  // Tire / surface / drift graph
  private tireFilter: BiquadFilterNode | null = null;
  private tireGain: GainNode | null = null;

  // Wind & alpine ambient bed
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private windLfo: OscillatorNode | null = null;
  private windLfoGain: GainNode | null = null;

  // State tracking for transients
  private enabled = true;
  private volume = 0.65;
  private initialized = false;
  private unlocked = false;
  private prevGear = '1';
  private prevAirborne = false;
  private gearPopTimer = 0;
  private lastLandingTs = 0;

  public get isUnlocked(): boolean {
    return this.unlocked;
  }

  /** Creates/resumes AudioContext on the first user gesture (safe to call repeatedly). */
  public unlock(): void {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.initialized) {
      try {
        this.ctx = new AudioCtx();
        this.buildGraph(this.ctx);
        this.initialized = true;
      } catch {
        return;
      }
    }

    if (!this.ctx) return;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().then(() => {
        this.unlocked = this.ctx?.state === 'running';
        this.syncMasterGain();
      });
    } else if (this.ctx.state === 'running') {
      this.unlocked = true;
      this.syncMasterGain();
    }
  }

  private buildGraph(ctx: AudioContext): void {
    this.pinkNoiseBuf = createNoiseBuffer(ctx, 3.0, true);
    this.whiteNoiseBuf = createNoiseBuffer(ctx, 2.0, false);

    // Master limiter -> destination
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -14;
    compressor.knee.value = 18;
    compressor.ratio.value = 6;
    compressor.attack.value = 0.006;
    compressor.release.value = 0.14;

    const masterGain = ctx.createGain();
    masterGain.gain.value = 0;
    masterGain.connect(compressor);
    compressor.connect(ctx.destination);
    this.masterGain = masterGain;
    this.compressor = compressor;

    // ── 1. Enduro 450cc Single-Cylinder Engine Bus ──
    const engineBus = ctx.createGain();
    engineBus.gain.value = 0;

    // AM pulse bus gives authentic single-cylinder idle thump -> rapid bark
    const pulseBus = ctx.createGain();
    pulseBus.gain.value = 0.85;

    const pulseLfo = ctx.createOscillator();
    pulseLfo.type = 'sine';
    pulseLfo.frequency.value = 12;
    const pulseDepth = ctx.createGain();
    pulseDepth.gain.value = 0.25;
    pulseLfo.connect(pulseDepth);
    pulseDepth.connect(pulseBus.gain);

    const subOsc = ctx.createOscillator();
    subOsc.type = 'triangle';
    subOsc.frequency.value = 24;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.52;
    subOsc.connect(subGain);
    subGain.connect(pulseBus);

    const bodyOsc = ctx.createOscillator();
    bodyOsc.type = 'sawtooth';
    bodyOsc.frequency.value = 48;
    const bodyGain = ctx.createGain();
    bodyGain.gain.value = 0.34;
    bodyOsc.connect(bodyGain);
    bodyGain.connect(pulseBus);

    const biteOsc = ctx.createOscillator();
    biteOsc.type = 'square';
    biteOsc.frequency.value = 72;
    const biteGain = ctx.createGain();
    biteGain.gain.value = 0.09;
    biteOsc.connect(biteGain);
    biteGain.connect(pulseBus);

    // Exhaust soft-clipping overdrive + dynamic resonant low-pass filter
    const shaper = ctx.createWaveShaper();
    shaper.curve = makeSoftClipCurve(2.4);
    shaper.oversample = '2x';

    const engineFilter = ctx.createBiquadFilter();
    engineFilter.type = 'lowpass';
    engineFilter.frequency.value = 340;
    engineFilter.Q.value = 2.6;

    // Warm exhaust chest resonance
    const exhaustBody = ctx.createBiquadFilter();
    exhaustBody.type = 'peaking';
    exhaustBody.frequency.value = 165;
    exhaustBody.Q.value = 1.4;
    exhaustBody.gain.value = 5.5;

    pulseBus.connect(shaper);
    shaper.connect(engineFilter);
    engineFilter.connect(exhaustBody);
    exhaustBody.connect(engineBus);

    // Filtered air-intake / exhaust puff noise layer
    const intakeSrc = ctx.createBufferSource();
    intakeSrc.buffer = this.whiteNoiseBuf;
    intakeSrc.loop = true;
    const intakeFilter = ctx.createBiquadFilter();
    intakeFilter.type = 'bandpass';
    intakeFilter.frequency.value = 620;
    intakeFilter.Q.value = 1.1;
    const intakeGain = ctx.createGain();
    intakeGain.gain.value = 0.02;
    intakeSrc.connect(intakeFilter);
    intakeFilter.connect(intakeGain);
    intakeGain.connect(engineBus);

    engineBus.connect(masterGain);

    subOsc.start();
    bodyOsc.start();
    biteOsc.start();
    pulseLfo.start();
    intakeSrc.start();

    this.engineSubOsc = subOsc;
    this.engineBodyOsc = bodyOsc;
    this.engineBiteOsc = biteOsc;
    this.enginePulseLfo = pulseLfo;
    this.enginePulseGain = pulseDepth;
    this.engineIntakeFilter = intakeFilter;
    this.engineIntakeGain = intakeGain;
    this.engineFilter = engineFilter;
    this.engineBodyGain = bodyGain;
    this.engineBusGain = engineBus;

    // ── 2. Nitro Boost Jet & Turbine Spool ──
    const boostSrc = ctx.createBufferSource();
    boostSrc.buffer = this.whiteNoiseBuf;
    boostSrc.loop = true;
    const boostFilter = ctx.createBiquadFilter();
    boostFilter.type = 'bandpass';
    boostFilter.frequency.value = 950;
    boostFilter.Q.value = 0.85;
    const boostNoiseGain = ctx.createGain();
    boostNoiseGain.gain.value = 0;
    boostSrc.connect(boostFilter);
    boostFilter.connect(boostNoiseGain);
    boostNoiseGain.connect(masterGain);
    boostSrc.start();

    const turbineOsc = ctx.createOscillator();
    turbineOsc.type = 'triangle';
    turbineOsc.frequency.value = 460;
    const turbineGain = ctx.createGain();
    turbineGain.gain.value = 0;
    turbineOsc.connect(turbineGain);
    turbineGain.connect(masterGain);
    turbineOsc.start();

    this.boostFilter = boostFilter;
    this.boostNoiseGain = boostNoiseGain;
    this.boostTurbineOsc = turbineOsc;
    this.boostTurbineGain = turbineGain;

    // ── 3. Surface-Reactive Tire Roost / Drift / Splash ──
    const tireSrc = ctx.createBufferSource();
    tireSrc.buffer = this.pinkNoiseBuf;
    tireSrc.loop = true;
    const tireFilter = ctx.createBiquadFilter();
    tireFilter.type = 'bandpass';
    tireFilter.frequency.value = 1100;
    tireFilter.Q.value = 0.9;
    const tireGain = ctx.createGain();
    tireGain.gain.value = 0;
    tireSrc.connect(tireFilter);
    tireFilter.connect(tireGain);
    tireGain.connect(masterGain);
    tireSrc.start();

    this.tireFilter = tireFilter;
    this.tireGain = tireGain;

    // ── 4. Ambient Alpine Wind & High-Speed Rush ──
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = this.pinkNoiseBuf;
    windSrc.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 340;
    windFilter.Q.value = 0.65;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.04;

    const windLfo = ctx.createOscillator();
    windLfo.type = 'sine';
    windLfo.frequency.value = 0.14;
    const windLfoGain = ctx.createGain();
    windLfoGain.gain.value = 110;
    windLfo.connect(windLfoGain);
    windLfoGain.connect(windFilter.frequency);

    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(masterGain);
    windSrc.start();
    windLfo.start();

    this.windFilter = windFilter;
    this.windGain = windGain;
    this.windLfo = windLfo;
    this.windLfoGain = windLfoGain;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled && !this.unlocked) {
      this.unlock();
    }
    this.syncMasterGain();
  }

  public setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    this.syncMasterGain();
  }

  private syncMasterGain(): void {
    if (!this.ctx || !this.masterGain) return;
    const target = this.enabled && this.unlocked ? this.volume * 0.55 : 0;
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.06);
  }

  /** Called once per animation frame with current bike telemetry. */
  public update(dt: number, state: BikeAudioState): void {
    if (!this.ctx || !this.initialized || this.ctx.state !== 'running' || !this.enabled) {
      this.prevGear = state.gear;
      this.prevAirborne = state.isAirborne;
      return;
    }

    const now = this.ctx.currentTime;
    const rpmClamped = Math.max(1200, Math.min(12000, state.rpm));
    const rpmNorm = (rpmClamped - 1200) / 10800; // [0..1]
    const speedNorm = Math.min(1, state.speedKmh / 130);

    // ── Detect Gear Shift Pop / Backfire Crackle ──
    if (state.gear !== this.prevGear) {
      const wasDrive = this.prevGear !== 'N' && this.prevGear !== 'R';
      const isDrive = state.gear !== 'N' && state.gear !== 'R';
      if (wasDrive && isDrive && state.speedKmh > 14 && !state.isAirborne) {
        this.gearPopTimer = 0.095;
        this.playExhaustPop(0.22 + rpmNorm * 0.25);
      }
      this.prevGear = state.gear;
    }
    if (this.gearPopTimer > 0) {
      this.gearPopTimer = Math.max(0, this.gearPopTimer - dt);
    }

    // ── Detect Jump Launch Whoosh ──
    if (!this.prevAirborne && state.isAirborne && state.speedKmh > 20) {
      this.playJumpWhoosh(Math.min(1, state.speedKmh / 95));
    }
    this.prevAirborne = state.isAirborne;

    // ── Detect Heavy Landing Impact Thump ──
    if (state.landingImpact > 0.12 && now - this.lastLandingTs > 0.18) {
      this.lastLandingTs = now;
      this.playLandingImpact(state.landingImpact, state.surface);
    }

    // ── 1. Update 4-Stroke Engine Synthesis ──
    // Single-cylinder 4-stroke fires once every 2 crankshaft revolutions.
    const fireHz = (rpmClamped / 60) * 0.5;
    const shiftDip = this.gearPopTimer > 0 ? 0.52 : 1.0;
    const helmetMuffle = state.isHelmetCam ? 0.84 : 1.0;

    if (
      this.engineSubOsc &&
      this.engineBodyOsc &&
      this.engineBiteOsc &&
      this.enginePulseLfo &&
      this.enginePulseGain &&
      this.engineFilter &&
      this.engineBodyGain &&
      this.engineBusGain &&
      this.engineIntakeFilter &&
      this.engineIntakeGain
    ) {
      const pitchJitter = 1.0 + Math.sin(now * 23.0) * (0.012 * (1 - rpmNorm * 0.55));
      this.engineSubOsc.frequency.setTargetAtTime(fireHz * 2.0 * pitchJitter, now, 0.03);
      this.engineBodyOsc.frequency.setTargetAtTime(fireHz * 3.0 * pitchJitter, now, 0.03);
      this.engineBiteOsc.frequency.setTargetAtTime(fireHz * 4.52 * pitchJitter, now, 0.03);
      this.enginePulseLfo.frequency.setTargetAtTime(Math.max(8, fireHz), now, 0.04);
      // Strong chugging pulse at idle, tighter roar near redline
      this.enginePulseGain.gain.setTargetAtTime(0.32 * (1 - rpmNorm * 0.65), now, 0.06);

      const load = state.isBoosting ? 1.0 : state.throttleActive ? 0.88 : state.braking ? 0.35 : 0.45;
      const cutoff = (300 + rpmNorm * 1950 * load + (state.isBoosting ? 550 : 0)) * helmetMuffle;
      this.engineFilter.frequency.setTargetAtTime(cutoff, now, 0.04);
      this.engineFilter.Q.setTargetAtTime(1.8 + rpmNorm * 1.4, now, 0.06);

      this.engineBodyGain.gain.setTargetAtTime(0.24 + rpmNorm * 0.22 + (state.throttleActive ? 0.08 : 0), now, 0.04);
      this.engineBusGain.gain.setTargetAtTime((0.22 + rpmNorm * 0.26 + (state.throttleActive ? 0.14 : 0)) * shiftDip, now, 0.035);

      this.engineIntakeFilter.frequency.setTargetAtTime(480 + rpmNorm * 1500, now, 0.05);
      this.engineIntakeGain.gain.setTargetAtTime((0.018 + rpmNorm * 0.095) * load, now, 0.04);
    }

    // ── 2. Update Nitro Boost Roar ──
    if (this.boostNoiseGain && this.boostFilter && this.boostTurbineGain && this.boostTurbineOsc) {
      const bAmt = state.isBoosting ? 1.0 : 0.0;
      this.boostNoiseGain.gain.setTargetAtTime(bAmt * 0.22, now, 0.07);
      this.boostFilter.frequency.setTargetAtTime(750 + speedNorm * 950, now, 0.08);
      this.boostTurbineOsc.frequency.setTargetAtTime(410 + speedNorm * 380 + bAmt * 140, now, 0.08);
      this.boostTurbineGain.gain.setTargetAtTime(bAmt * 0.055, now, 0.08);
    }

    // ── 3. Update Surface-Reactive Tire Roost & Drift Skid ──
    if (this.tireGain && this.tireFilter) {
      if (state.isAirborne || state.speedKmh < 4) {
        this.tireGain.gain.setTargetAtTime(0, now, 0.05);
      } else {
        const driftMag = Math.min(1, Math.abs(state.driftSlip) * 2.5);
        let freq = 1050;
        let q = 0.85;
        let baseGain = speedNorm * 0.06;

        switch (state.surface) {
          case 'asphalt':
            freq = driftMag > 0.18 ? 1480 : 760;
            q = driftMag > 0.18 ? 3.2 : 0.7;
            baseGain = speedNorm * 0.045 + driftMag * 0.12 + (state.braking ? 0.06 : 0);
            break;
          case 'dirt':
          case 'offroad':
            freq = 1280 + speedNorm * 650;
            q = 0.9;
            baseGain = speedNorm * 0.11 + state.roostIntensity * 0.09 + driftMag * 0.08;
            break;
          case 'rock':
            freq = 1750 + speedNorm * 550;
            q = 1.25;
            baseGain = speedNorm * 0.12 + driftMag * 0.07;
            break;
          case 'snow':
            freq = 680 + speedNorm * 420;
            q = 0.55;
            baseGain = speedNorm * 0.10 + state.roostIntensity * 0.06;
            break;
          case 'shallow':
            freq = 820 + Math.sin(now * 19.0) * 240 + speedNorm * 520;
            q = 0.75;
            baseGain = speedNorm * 0.18 + state.roostIntensity * 0.12;
            break;
          case 'ramp':
            freq = 440 + speedNorm * 220;
            q = 1.6;
            baseGain = speedNorm * 0.13;
            break;
        }

        this.tireFilter.frequency.setTargetAtTime(freq, now, 0.05);
        this.tireFilter.Q.setTargetAtTime(q, now, 0.05);
        this.tireGain.gain.setTargetAtTime(Math.min(0.32, baseGain), now, 0.045);
      }
    }

    // ── 4. Update Alpine Breeze & High-Speed Wind Rush ──
    if (this.windGain && this.windFilter && this.windLfoGain) {
      const breeze = 0.025 + state.windStrength * 0.03;
      const rush = speedNorm * speedNorm * (state.isAirborne ? 0.24 : 0.16) + (state.isBoosting ? 0.06 : 0);
      const camFactor = state.isHelmetCam ? 1.22 : 1.0;
      this.windGain.gain.setTargetAtTime(Math.min(0.36, (breeze + rush) * camFactor), now, 0.09);
      this.windFilter.frequency.setTargetAtTime(280 + speedNorm * 820 + (state.isAirborne ? 280 : 0), now, 0.1);
      this.windLfoGain.gain.setTargetAtTime(75 + state.windStrength * 65, now, 0.2);
    }
  }

  /** Crisp 4-stroke exhaust pop/backfire during upshifts or rev bounce. */
  private playExhaustPop(intensity: number): void {
    if (!this.ctx || !this.masterGain || !this.whiteNoiseBuf) return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteNoiseBuf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(680, now);
    filter.frequency.exponentialRampToValueAtTime(190, now + 0.09);
    filter.Q.value = 1.6;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.34 * intensity, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now, Math.random() * 0.8, 0.13);
  }

  /** Subtle upward airy whoosh when launching off a jump ramp. */
  private playJumpWhoosh(intensity: number): void {
    if (!this.ctx || !this.masterGain || !this.pinkNoiseBuf) return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.pinkNoiseBuf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(280, now);
    filter.frequency.exponentialRampToValueAtTime(980, now + 0.22);
    filter.Q.value = 1.2;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.24 * intensity, now + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now, Math.random() * 1.2, 0.38);
  }

  /** Deep suspension bottom-out thud + gravel spray burst on landing. */
  private playLandingImpact(impact: number, surface: SurfaceType): void {
    if (!this.ctx || !this.masterGain || !this.whiteNoiseBuf) return;
    const now = this.ctx.currentTime;
    const strength = Math.max(0.15, Math.min(1.0, impact));

    // Low-end suspension thump
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(125 + strength * 35, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.19);
    const thumpGain = this.ctx.createGain();
    thumpGain.gain.setValueAtTime(0.001, now);
    thumpGain.gain.linearRampToValueAtTime(0.62 * strength, now + 0.01);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(thumpGain);
    thumpGain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.26);

    // Surface splash / gravel crunch burst
    const nSrc = this.ctx.createBufferSource();
    nSrc.buffer = this.whiteNoiseBuf;
    const nFilter = this.ctx.createBiquadFilter();
    nFilter.type = surface === 'shallow' ? 'bandpass' : 'lowpass';
    nFilter.frequency.setValueAtTime(surface === 'shallow' ? 1400 : 1200 + strength * 900, now);
    nFilter.frequency.exponentialRampToValueAtTime(260, now + 0.28);
    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.001, now);
    nGain.gain.linearRampToValueAtTime(0.32 * strength, now + 0.012);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.30);
    nSrc.connect(nFilter);
    nFilter.connect(nGain);
    nGain.connect(this.masterGain);
    nSrc.start(now, Math.random() * 0.6, 0.34);
  }

  /** Subtle mechanical tick for UI/camera switching. */
  public playUiTick(): void {
    if (!this.ctx || !this.masterGain || !this.enabled || !this.unlocked) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(640, now);
    osc.frequency.exponentialRampToValueAtTime(260, now + 0.04);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.08, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.05);
  }

  public dispose(): void {
    if (this.ctx) {
      try {
        this.engineSubOsc?.stop();
        this.engineBodyOsc?.stop();
        this.engineBiteOsc?.stop();
        this.enginePulseLfo?.stop();
        this.boostTurbineOsc?.stop();
        this.windLfo?.stop();
      } catch {
        // Ignore nodes already stopped
      }
      void this.ctx.close();
      this.ctx = null;
    }
    this.initialized = false;
    this.unlocked = false;
    this.masterGain = null;
    this.compressor = null;
  }
}
