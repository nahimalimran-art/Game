/**
 * High-Detail Procedural Sports / Mountain Climbing Dirt Bike & IK Rider.
 *
 * Coordinate Convention (Right-Handed, facing +Z forward, +Y up):
 *   +X = rider LEFT, -X = rider RIGHT
 *   +yaw (rotation.y) = steer LEFT (KeyA)
 *   -roll (rotation.z) = lean LEFT into left turns
 *   -pitch (rotation.x) = nose UP (wheelie / steep climb)
 *   +pitch (rotation.x) = nose DOWN (braking dive / air tuck)
 *
 * Features:
 *   - 25+ composite PBR parts (carbon weave, anodized gold USD forks, chrome
 *     sliders, wave brake discs, radial spokes, knobby tires, engine ribs,
 *     swept titanium exhaust, nitro flame cone, LED headlight/taillight).
 *   - Live 4-Limb Analytical 2-Bone IK Rider (arms locked to moving steering
 *     grips, boots locked to footpegs, tank-hugging knees, dynamic weight shift).
 *   - Tuned mountain-climbing torque, 6-speed gearbox, RPM model, wheelie
 *     balance, dirt drifting slip, ramp launching, and mid-air pitch control.
 */

import * as THREE from 'three';
import { WORLD_CONFIG, type SurfaceType } from '../config';
import { alignBoneMesh, solveTwoBoneIK, type TwoBoneIKResult } from '../math/ikSolver';
import type { SplineRoad } from '../road/splineRoad';
import type { TerrainHeightfield } from '../terrain/heightfield';
import {
  createCarbonFiberTextures,
  createContactShadowTexture,
  createTireTreadTexture,
  type PBRTextureSet,
} from '../textures';

export interface BikeInputState {
  forward: boolean;
  backward: boolean;
  left: boolean;
  right: boolean;
  boost: boolean;
  jumpWheelie: boolean;
}

export interface ParticleEmitEvents {
  roostActive: boolean;
  roostIntensity: number;
  roostPos: THREE.Vector3;
  roostVel: THREE.Vector3;
  exhaustPos: THREE.Vector3;
  exhaustDir: THREE.Vector3;
  exhaustBoost: boolean;
  landingImpact: number;
  landingPos: THREE.Vector3;
  surface: SurfaceType;
}

const FRONT_Z = 0.74;
const REAR_Z = -0.74;
const FRONT_RADIUS = 0.365;
const REAR_RADIUS = 0.345;
const GEAR_MAX_SPEEDS = [0, 8.8, 13.8, 19.2, 24.8, 30.8, 38.5]; // m/s (up to ~138 km/h!)

// Reusable scratch vectors (zero allocations inside update loop)
const _gripLWorld = new THREE.Vector3();
const _gripRWorld = new THREE.Vector3();
const _pegLWorld = new THREE.Vector3();
const _pegRWorld = new THREE.Vector3();
const _shoulderLWorld = new THREE.Vector3();
const _shoulderRWorld = new THREE.Vector3();
const _hipLWorld = new THREE.Vector3();
const _hipRWorld = new THREE.Vector3();
const _pole = new THREE.Vector3();
const _debugA = new THREE.Vector3();
const _debugB = new THREE.Vector3();
const _localRearTop = new THREE.Vector3(0, 0.56, -0.34);
const _localSwingAnchor = new THREE.Vector3(0, 0.44, -0.18);
const _localRearAxle = new THREE.Vector3();
const _localShockMount = new THREE.Vector3();
const _localFrontTop = new THREE.Vector3();
const _localFrontAxle = new THREE.Vector3();
const _mInv = new THREE.Matrix4();
const _vFwd = new THREE.Vector3();
const _vRight = new THREE.Vector3();

export class DirtBike {
  public readonly root = new THREE.Group();
  public readonly bodyPivot = new THREE.Group();
  public readonly frameGroup = new THREE.Group();
  public readonly steerAssembly = new THREE.Group();
  public readonly riderGroup = new THREE.Group();
  public readonly torsoGroup = new THREE.Group();
  public readonly headGroup = new THREE.Group();
  public readonly helmetAnchor = new THREE.Object3D();
  public readonly contactShadow: THREE.Mesh;

  // Dynamic physics state
  public position = new THREE.Vector3();
  public velocity = new THREE.Vector3();
  public yaw = 0;
  public speed = 0;
  public leanRoll = 0;
  public wheeliePitch = 0;
  public terrainPitch = 0;
  public visualPitch = 0;
  public steerAngle = 0;
  public isAirborne = false;
  public verticalVel = 0;
  public boostCharge = 1.0;
  public isBoosting = false;
  public rpm = 1400;
  public gear = '1';
  public driftSlip = 0;
  public cameraShake = 0;
  public currentSurface: SurfaceType = 'asphalt';
  public currentBankAngle = 0;
  public frontComp = 0;
  public rearComp = 0;

  private frontWheelSpin = 0;
  private rearWheelSpin = 0;
  private airTime = 0;
  private wheelieVel = 0;
  private frontCompVel = 0;
  private rearCompVel = 0;
  private riderStandOffset = 0;
  private riderForwardShift = 0;
  private riderSideShift = 0;
  private idleClock = 0;
  private autoDriveT = 0.055;
  private prevGrounded = true;

  // Animated sub-assemblies
  private readonly frontWheelGroup = new THREE.Group();
  private readonly rearWheelGroup = new THREE.Group();
  private readonly frontLowerForkL: THREE.Mesh;
  private readonly frontLowerForkR: THREE.Mesh;
  private readonly rearSwingarmGroup = new THREE.Group();
  private readonly rearShockMesh: THREE.Mesh;
  private readonly rearSpringMesh: THREE.Mesh;
  private readonly exhaustTipObj = new THREE.Object3D();
  private readonly nitroFlameMesh: THREE.Mesh;
  private readonly nitroFlameMat: THREE.MeshBasicMaterial;
  private readonly brakeLightMat: THREE.MeshStandardMaterial;

  // Rider IK anchor points
  private readonly gripLRef = new THREE.Object3D();
  private readonly gripRRef = new THREE.Object3D();
  private readonly pegLRef = new THREE.Object3D();
  private readonly pegRRef = new THREE.Object3D();
  private readonly shoulderLRef = new THREE.Object3D();
  private readonly shoulderRRef = new THREE.Object3D();
  private readonly hipLRef = new THREE.Object3D();
  private readonly hipRRef = new THREE.Object3D();

  // Rider IK limb meshes (in root/world space for zero parenting distortion)
  private readonly limbsGroup = new THREE.Group();
  private readonly armLUpper: THREE.Mesh;
  private readonly armLLower: THREE.Mesh;
  private readonly armRUpper: THREE.Mesh;
  private readonly armRLower: THREE.Mesh;
  private readonly legLUpper: THREE.Mesh;
  private readonly legLLower: THREE.Mesh;
  private readonly legRUpper: THREE.Mesh;
  private readonly legRLower: THREE.Mesh;
  private readonly gloveL: THREE.Mesh;
  private readonly gloveR: THREE.Mesh;
  private readonly bootL: THREE.Mesh;
  private readonly bootR: THREE.Mesh;
  private readonly kneePadL: THREE.Mesh;
  private readonly kneePadR: THREE.Mesh;
  private readonly elbowL: THREE.Mesh;
  private readonly elbowR: THREE.Mesh;

  // Reusable IK result slots
  private readonly ikArmL: TwoBoneIKResult = { joint: new THREE.Vector3(), clampedTarget: new THREE.Vector3(), distance: 0.3 };
  private readonly ikArmR: TwoBoneIKResult = { joint: new THREE.Vector3(), clampedTarget: new THREE.Vector3(), distance: 0.3 };
  private readonly ikLegL: TwoBoneIKResult = { joint: new THREE.Vector3(), clampedTarget: new THREE.Vector3(), distance: 0.4 };
  private readonly ikLegR: TwoBoneIKResult = { joint: new THREE.Vector3(), clampedTarget: new THREE.Vector3(), distance: 0.4 };

  // IK debug gizmo overlay
  private readonly debugGroup = new THREE.Group();
  private readonly dbgBones: THREE.Mesh[] = [];
  private readonly dbgFrontRing: THREE.Mesh;
  private readonly dbgRearRing: THREE.Mesh;

  public readonly events: ParticleEmitEvents = {
    roostActive: false,
    roostIntensity: 0,
    roostPos: new THREE.Vector3(),
    roostVel: new THREE.Vector3(),
    exhaustPos: new THREE.Vector3(),
    exhaustDir: new THREE.Vector3(),
    exhaustBoost: false,
    landingImpact: 0,
    landingPos: new THREE.Vector3(),
    surface: 'asphalt',
  };

  private readonly carbonTex: PBRTextureSet;
  private readonly disposables: Array<THREE.BufferGeometry | THREE.Material | THREE.Texture> = [];

  constructor(maxAnisotropy: number) {
    this.root.name = 'AlpineDirtBikeAndRider';
    this.root.add(this.bodyPivot);
    this.bodyPivot.add(this.frameGroup);
    this.limbsGroup.name = 'RiderIKLimbs';
    this.root.add(this.limbsGroup);
    this.debugGroup.visible = false;
    this.root.add(this.debugGroup);

    this.carbonTex = createCarbonFiberTextures(maxAnisotropy);
    const tireBump = createTireTreadTexture(maxAnisotropy);
    this.disposables.push(tireBump);

    // ── Calibrated Factory Enduro PBR Material Library ──
    const orangeFairingMat = new THREE.MeshPhysicalMaterial({
      color: 0xea580c,
      roughness: 0.24,
      metalness: 0.14,
      clearcoat: 0.92,
      clearcoatRoughness: 0.14,
    });
    const carbonMat = new THREE.MeshStandardMaterial({
      map: this.carbonTex.albedo,
      roughnessMap: this.carbonTex.roughness,
      bumpMap: this.carbonTex.bump,
      bumpScale: 0.015,
      roughness: 0.56,
      metalness: 0.28,
    });
    const aluminumMat = new THREE.MeshStandardMaterial({
      color: 0xcad3dc,
      roughness: 0.26,
      metalness: 0.88,
    });
    const darkMetalMat = new THREE.MeshStandardMaterial({
      color: 0x222831,
      roughness: 0.44,
      metalness: 0.72,
    });
    const anodizedGoldMat = new THREE.MeshStandardMaterial({
      color: 0xd4a03a,
      roughness: 0.22,
      metalness: 0.92,
    });
    const titaniumExhaustMat = new THREE.MeshStandardMaterial({
      color: 0xa69c92,
      roughness: 0.28,
      metalness: 0.86,
    });
    const discSteelMat = new THREE.MeshStandardMaterial({
      color: 0xb8c0c8,
      roughness: 0.20,
      metalness: 0.95,
    });
    const rubberMat = new THREE.MeshStandardMaterial({
      color: 0x16181c,
      bumpMap: tireBump,
      bumpScale: 0.045,
      roughness: 0.92,
      metalness: 0.02,
    });
    const seatMat = new THREE.MeshStandardMaterial({
      color: 0x1a1e24,
      roughness: 0.88,
      metalness: 0.0,
    });
    const springMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      roughness: 0.34,
      metalness: 0.35,
    });
    const headlightMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xfff3d1,
      emissiveIntensity: 3.1,
      roughness: 0.12,
    });
    this.brakeLightMat = new THREE.MeshStandardMaterial({
      color: 0xff2a2a,
      emissive: 0xff1e1e,
      emissiveIntensity: 1.0,
      roughness: 0.2,
    });

    // Rider kit materials
    const jerseyMat = new THREE.MeshStandardMaterial({
      color: 0x1d242e,
      roughness: 0.76,
      metalness: 0.05,
    });
    const jerseyAccentMat = new THREE.MeshStandardMaterial({
      color: 0xf97316,
      roughness: 0.52,
      metalness: 0.08,
    });
    const pantsMat = new THREE.MeshStandardMaterial({
      color: 0x262f3b,
      roughness: 0.82,
      metalness: 0.04,
    });
    const helmetMat = new THREE.MeshPhysicalMaterial({
      color: 0xf4f6f8,
      roughness: 0.18,
      metalness: 0.18,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
    });
    const visorMat = new THREE.MeshPhysicalMaterial({
      color: 0x0c1926,
      roughness: 0.05,
      metalness: 0.92,
      iridescence: 0.9,
      iridescenceIOR: 1.45,
      clearcoat: 1.0,
    });

    this.disposables.push(
      orangeFairingMat, carbonMat, aluminumMat, darkMetalMat, anodizedGoldMat,
      titaniumExhaustMat, discSteelMat, rubberMat, seatMat, springMat,
      headlightMat, this.brakeLightMat, jerseyMat, jerseyAccentMat, pantsMat,
      helmetMat, visorMat,
    );

    // ── 1. Twin-Spar Brushed Aluminum Chassis Frame & Engine ──
    const sparGeo = new THREE.BoxGeometry(0.055, 0.10, 0.82);
    for (const s of [-1, 1]) {
      const spar = new THREE.Mesh(sparGeo, aluminumMat);
      spar.position.set(s * 0.125, 0.76, 0.12);
      spar.rotation.x = -0.34;
      spar.castShadow = true;
      this.frameGroup.add(spar);

      const cradle = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.56, 8), aluminumMat);
      cradle.position.set(s * 0.11, 0.52, 0.24);
      cradle.rotation.x = 0.26;
      this.frameGroup.add(cradle);
      this.disposables.push(cradle.geometry);
    }
    this.disposables.push(sparGeo);

    // Finned 450cc engine block + magnesium clutch covers + carbon skid plate
    const engineGeo = new THREE.BoxGeometry(0.24, 0.30, 0.34);
    const engineMesh = new THREE.Mesh(engineGeo, darkMetalMat);
    engineMesh.position.set(0, 0.50, 0.02);
    engineMesh.castShadow = true;
    const cylGeo = new THREE.CylinderGeometry(0.095, 0.105, 0.22, 10);
    const cylMesh = new THREE.Mesh(cylGeo, aluminumMat);
    cylMesh.position.set(0, 0.66, 0.11);
    cylMesh.rotation.x = 0.18;
    const clutchGeo = new THREE.CylinderGeometry(0.105, 0.105, 0.055, 14);
    clutchGeo.rotateZ(Math.PI / 2);
    const clutchR = new THREE.Mesh(clutchGeo, anodizedGoldMat);
    clutchR.position.set(-0.14, 0.45, -0.02);
    const clutchL = new THREE.Mesh(clutchGeo, darkMetalMat);
    clutchL.position.set(0.14, 0.45, -0.02);
    const skidGeo = new THREE.BoxGeometry(0.25, 0.04, 0.44);
    const skid = new THREE.Mesh(skidGeo, carbonMat);
    skid.position.set(0, 0.34, 0.04);
    skid.rotation.x = -0.1;
    this.frameGroup.add(engineMesh, cylMesh, clutchR, clutchL, skid);
    this.disposables.push(engineGeo, cylGeo, clutchGeo, skidGeo);

    // ── 2. Sculpted Enduro Fuel Tank, Orange Shrouds, Seat & Tail Fender ──
    const tankShape = new THREE.Shape();
    tankShape.moveTo(-0.24, 0.80);
    tankShape.lineTo(0.16, 0.80);
    tankShape.lineTo(0.32, 0.99);
    tankShape.lineTo(0.08, 1.07);
    tankShape.lineTo(-0.24, 0.94);
    tankShape.closePath();
    const tankGeo = new THREE.ExtrudeGeometry(tankShape, {
      depth: 0.24,
      bevelEnabled: true,
      bevelSize: 0.04,
      bevelThickness: 0.04,
      bevelSegments: 2,
    });
    tankGeo.translate(0, 0, -0.12);
    tankGeo.rotateY(-Math.PI / 2);
    const tank = new THREE.Mesh(tankGeo, orangeFairingMat);
    tank.castShadow = true;
    this.frameGroup.add(tank);
    this.disposables.push(tankGeo);

    // Aggressive sharp radiator shrouds flanking tank
    const shroudGeo = new THREE.BoxGeometry(0.04, 0.28, 0.42);
    for (const s of [-1, 1]) {
      const sh = new THREE.Mesh(shroudGeo, orangeFairingMat);
      sh.position.set(s * 0.19, 0.85, 0.28);
      sh.rotation.y = s * -0.16;
      sh.rotation.x = -0.22;
      sh.castShadow = true;
      this.frameGroup.add(sh);
    }
    this.disposables.push(shroudGeo);

    // Narrow enduro saddle + carbon side panels + swept orange tail fender
    const seatGeo = new THREE.BoxGeometry(0.20, 0.095, 0.62);
    const seat = new THREE.Mesh(seatGeo, seatMat);
    seat.position.set(0, 0.91, -0.20);
    seat.rotation.x = 0.07;
    seat.castShadow = true;
    const panelGeo = new THREE.BoxGeometry(0.04, 0.18, 0.44);
    for (const s of [-1, 1]) {
      const sidePanel = new THREE.Mesh(panelGeo, carbonMat);
      sidePanel.position.set(s * 0.145, 0.78, -0.34);
      sidePanel.rotation.x = 0.24;
      this.frameGroup.add(sidePanel);
    }
    const tailGeo = new THREE.BoxGeometry(0.18, 0.055, 0.56);
    const tail = new THREE.Mesh(tailGeo, orangeFairingMat);
    tail.position.set(0, 0.94, -0.70);
    tail.rotation.x = -0.22;
    tail.castShadow = true;
    const tailLightGeo = new THREE.BoxGeometry(0.14, 0.045, 0.05);
    const tailLight = new THREE.Mesh(tailLightGeo, this.brakeLightMat);
    tailLight.position.set(0, 0.99, -0.97);
    this.frameGroup.add(seat, tail, tailLight);
    this.disposables.push(seatGeo, panelGeo, tailGeo, tailLightGeo);

    // ── 3. Swept Titanium Exhaust & Carbon Muffler + Nitro Flame Cone ──
    const headerCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.04, 0.66, 0.20),
      new THREE.Vector3(-0.20, 0.60, 0.18),
      new THREE.Vector3(-0.22, 0.64, -0.18),
      new THREE.Vector3(-0.21, 0.80, -0.46),
    ]);
    const headerGeo = new THREE.TubeGeometry(headerCurve, 14, 0.028, 8, false);
    const headerMesh = new THREE.Mesh(headerGeo, titaniumExhaustMat);
    headerMesh.castShadow = true;
    const mufflerGeo = new THREE.CylinderGeometry(0.056, 0.046, 0.42, 12);
    mufflerGeo.rotateX(Math.PI / 2 - 0.24);
    const muffler = new THREE.Mesh(mufflerGeo, titaniumExhaustMat);
    muffler.position.set(-0.21, 0.87, -0.68);
    muffler.castShadow = true;
    const mufflerCapGeo = new THREE.CylinderGeometry(0.052, 0.058, 0.09, 10);
    mufflerCapGeo.rotateX(Math.PI / 2 - 0.24);
    const cap = new THREE.Mesh(mufflerCapGeo, carbonMat);
    cap.position.set(-0.21, 0.92, -0.88);
    this.exhaustTipObj.position.set(-0.21, 0.94, -0.93);
    this.frameGroup.add(headerMesh, muffler, cap, this.exhaustTipObj);

    const flameGeo = new THREE.ConeGeometry(0.075, 0.56, 10);
    flameGeo.rotateX(-Math.PI / 2);
    flameGeo.translate(0, 0, -0.28);
    this.nitroFlameMat = new THREE.MeshBasicMaterial({
      color: 0xff9b21,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.nitroFlameMesh = new THREE.Mesh(flameGeo, this.nitroFlameMat);
    this.exhaustTipObj.add(this.nitroFlameMesh);
    this.disposables.push(headerGeo, mufflerGeo, mufflerCapGeo, flameGeo, this.nitroFlameMat);

    // ── 4. Footpegs (IK Boot Lock Targets) ──
    const pegGeo = new THREE.BoxGeometry(0.11, 0.028, 0.06);
    for (const [s, ref] of [[1, this.pegLRef], [-1, this.pegRRef]] as const) {
      const peg = new THREE.Mesh(pegGeo, aluminumMat);
      peg.position.set(s * 0.27, 0.42, -0.06);
      ref.position.set(s * 0.28, 0.45, -0.06);
      this.frameGroup.add(peg, ref);
    }
    this.disposables.push(pegGeo);

    // ── 5. Rear Swingarm + Monoshock + Knobby Rear Wheel ──
    this.frameGroup.add(this.rearSwingarmGroup);
    const armBeamGeo = new THREE.BoxGeometry(0.042, 0.072, 0.62);
    for (const s of [-1, 1]) {
      const beam = new THREE.Mesh(armBeamGeo, aluminumMat);
      beam.position.set(s * 0.14, 0, -0.28);
      beam.castShadow = true;
      this.rearSwingarmGroup.add(beam);
    }
    const shockUnitGeo = new THREE.CylinderGeometry(0.032, 0.032, 1.0, 8);
    const springUnitGeo = new THREE.CylinderGeometry(0.062, 0.062, 0.22, 10);
    this.rearShockMesh = new THREE.Mesh(shockUnitGeo, aluminumMat);
    this.rearSpringMesh = new THREE.Mesh(springUnitGeo, springMat);
    this.frameGroup.add(this.rearShockMesh, this.rearSpringMesh);
    this.disposables.push(armBeamGeo, shockUnitGeo, springUnitGeo);

    this.rearWheelGroup.add(this.buildKnobbyWheel(REAR_RADIUS, 0.145, rubberMat, darkMetalMat, aluminumMat, discSteelMat, orangeFairingMat));
    this.rearWheelGroup.position.set(0, 0, -0.56);
    this.rearSwingarmGroup.add(this.rearWheelGroup);

    // ── 6. Steerable Front End (Triple Clamps, Inverted Gold Forks, Fender, Headlight, Bars) ──
    this.steerAssembly.position.set(0, 0.99, 0.42);
    this.steerAssembly.rotation.order = 'YXZ';
    this.frameGroup.add(this.steerAssembly);

    const upperForkGeo = new THREE.CylinderGeometry(0.032, 0.029, 0.56, 10);
    const lowerForkGeo = new THREE.CylinderGeometry(0.024, 0.024, 0.54, 10);
    const forkGroup = new THREE.Group();
    forkGroup.rotation.x = -0.41; // Classic 23.5° enduro steering head rake
    this.steerAssembly.add(forkGroup);

    for (const s of [-1, 1]) {
      const upper = new THREE.Mesh(upperForkGeo, anodizedGoldMat);
      upper.position.set(s * 0.125, -0.22, 0);
      upper.castShadow = true;
      forkGroup.add(upper);
    }
    this.frontLowerForkL = new THREE.Mesh(lowerForkGeo, aluminumMat);
    this.frontLowerForkR = new THREE.Mesh(lowerForkGeo, aluminumMat);
    this.frontLowerForkL.position.set(0.125, -0.54, 0);
    this.frontLowerForkR.position.set(-0.125, -0.54, 0);
    forkGroup.add(this.frontLowerForkL, this.frontLowerForkR);

    // High-mount front dirt fender & LED headlight cowl (steers with bars!)
    const fFenderGeo = new THREE.BoxGeometry(0.16, 0.04, 0.62);
    const fFender = new THREE.Mesh(fFenderGeo, orangeFairingMat);
    fFender.position.set(0, -0.18, 0.28);
    fFender.rotation.x = -0.12;
    fFender.castShadow = true;
    const cowlGeo = new THREE.BoxGeometry(0.24, 0.24, 0.12);
    const cowl = new THREE.Mesh(cowlGeo, carbonMat);
    cowl.position.set(0, 0.03, 0.13);
    cowl.rotation.x = -0.22;
    const hlGeo = new THREE.CylinderGeometry(0.068, 0.068, 0.06, 14);
    hlGeo.rotateX(Math.PI / 2);
    const hlMesh = new THREE.Mesh(hlGeo, headlightMat);
    hlMesh.position.set(0, 0.02, 0.185);
    this.steerAssembly.add(fFender, cowl, hlMesh);

    // Tapered aluminum handlebars, grips, handguards & IK target markers
    const barGeo = new THREE.CylinderGeometry(0.016, 0.016, 0.78, 8);
    barGeo.rotateZ(Math.PI / 2);
    const bar = new THREE.Mesh(barGeo, darkMetalMat);
    bar.position.set(0, 0.15, 0.01);
    const gripGeo = new THREE.CylinderGeometry(0.022, 0.022, 0.14, 8);
    gripGeo.rotateZ(Math.PI / 2);
    const hgGeo = new THREE.BoxGeometry(0.14, 0.075, 0.06);
    for (const [s, ref] of [[1, this.gripLRef], [-1, this.gripRRef]] as const) {
      const grip = new THREE.Mesh(gripGeo, rubberMat);
      grip.position.set(s * 0.36, 0.16, -0.02);
      grip.rotation.y = s * -0.16;
      const hg = new THREE.Mesh(hgGeo, orangeFairingMat);
      hg.position.set(s * 0.37, 0.16, 0.055);
      hg.rotation.y = s * -0.18;
      ref.position.set(s * 0.36, 0.17, -0.02);
      this.steerAssembly.add(grip, hg, ref);
    }
    this.steerAssembly.add(bar);

    // Front wheel travels linearly along lower fork axis
    this.frontWheelGroup.add(this.buildKnobbyWheel(FRONT_RADIUS, 0.11, rubberMat, darkMetalMat, aluminumMat, discSteelMat, orangeFairingMat));
    this.frontWheelGroup.position.set(0, -0.68, 0.03);
    forkGroup.add(this.frontWheelGroup);

    this.disposables.push(upperForkGeo, lowerForkGeo, fFenderGeo, cowlGeo, hlGeo, barGeo, gripGeo, hgGeo);

    // ── 7. Stylized Motocross Rider Body (Torso + Helmet + IK Anchor Points) ──
    this.riderGroup.position.set(0, 0.99, -0.18);
    this.frameGroup.add(this.riderGroup);

    const pelvisGeo = new THREE.BoxGeometry(0.30, 0.16, 0.22);
    const pelvis = new THREE.Mesh(pelvisGeo, pantsMat);
    pelvis.castShadow = true;
    this.hipLRef.position.set(0.135, -0.02, 0.04);
    this.hipRRef.position.set(-0.135, -0.02, 0.04);
    this.riderGroup.add(pelvis, this.hipLRef, this.hipRRef);

    this.torsoGroup.position.set(0, 0.08, 0.02);
    this.riderGroup.add(this.torsoGroup);
    const chestGeo = new THREE.BoxGeometry(0.34, 0.44, 0.22);
    const chest = new THREE.Mesh(chestGeo, jerseyMat);
    chest.position.set(0, 0.24, 0);
    chest.castShadow = true;
    const armorGeo = new THREE.BoxGeometry(0.36, 0.26, 0.25);
    const armor = new THREE.Mesh(armorGeo, jerseyAccentMat);
    armor.position.set(0, 0.30, 0.01);
    armor.castShadow = true;
    const packGeo = new THREE.BoxGeometry(0.22, 0.28, 0.10);
    const pack = new THREE.Mesh(packGeo, carbonMat);
    pack.position.set(0, 0.26, -0.14);
    this.shoulderLRef.position.set(0.215, 0.39, 0.02);
    this.shoulderRRef.position.set(-0.215, 0.39, 0.02);
    this.torsoGroup.add(chest, armor, pack, this.shoulderLRef, this.shoulderRRef);

    // Sculpted Motocross Helmet + Peak + Reflective Iridium Goggles
    this.headGroup.position.set(0, 0.56, 0.05);
    this.torsoGroup.add(this.headGroup);
    const shellGeo = new THREE.SphereGeometry(0.145, 16, 12);
    shellGeo.scale(0.92, 0.98, 1.15);
    const shell = new THREE.Mesh(shellGeo, helmetMat);
    shell.castShadow = true;
    const chinGeo = new THREE.BoxGeometry(0.14, 0.085, 0.13);
    const chin = new THREE.Mesh(chinGeo, orangeFairingMat);
    chin.position.set(0, -0.06, 0.14);
    chin.rotation.x = 0.2;
    const peakGeo = new THREE.BoxGeometry(0.16, 0.022, 0.18);
    const peak = new THREE.Mesh(peakGeo, orangeFairingMat);
    peak.position.set(0, 0.105, 0.135);
    peak.rotation.x = -0.16;
    const goggleGeo = new THREE.BoxGeometry(0.18, 0.072, 0.08);
    const goggles = new THREE.Mesh(goggleGeo, visorMat);
    goggles.position.set(0, 0.025, 0.135);
    this.helmetAnchor.position.set(0, 0.02, 0.19);
    this.headGroup.add(shell, chin, peak, goggles, this.helmetAnchor);
    this.disposables.push(pelvisGeo, chestGeo, armorGeo, packGeo, shellGeo, chinGeo, peakGeo, goggleGeo);

    // ── 8. Rider IK Limb Meshes (World-space positioned by analytical solver) ──
    const limbArmGeo = new THREE.CylinderGeometry(0.044, 0.039, 1.0, 8);
    const limbForearmGeo = new THREE.CylinderGeometry(0.038, 0.031, 1.0, 8);
    const limbThighGeo = new THREE.CylinderGeometry(0.072, 0.056, 1.0, 8);
    const limbShinGeo = new THREE.CylinderGeometry(0.054, 0.048, 1.0, 8);
    const jointBallGeo = new THREE.SphereGeometry(0.052, 8, 8);
    const gloveGeo = new THREE.BoxGeometry(0.075, 0.06, 0.095);
    const bootGeo = new THREE.BoxGeometry(0.10, 0.11, 0.24);
    this.disposables.push(limbArmGeo, limbForearmGeo, limbThighGeo, limbShinGeo, jointBallGeo, gloveGeo, bootGeo);

    this.armLUpper = new THREE.Mesh(limbArmGeo, jerseyMat);
    this.armLLower = new THREE.Mesh(limbForearmGeo, jerseyAccentMat);
    this.armRUpper = new THREE.Mesh(limbArmGeo, jerseyMat);
    this.armRLower = new THREE.Mesh(limbForearmGeo, jerseyAccentMat);
    this.legLUpper = new THREE.Mesh(limbThighGeo, pantsMat);
    this.legLLower = new THREE.Mesh(limbShinGeo, jerseyAccentMat);
    this.legRUpper = new THREE.Mesh(limbThighGeo, pantsMat);
    this.legRLower = new THREE.Mesh(limbShinGeo, jerseyAccentMat);
    this.elbowL = new THREE.Mesh(jointBallGeo, jerseyAccentMat);
    this.elbowR = new THREE.Mesh(jointBallGeo, jerseyAccentMat);
    this.kneePadL = new THREE.Mesh(jointBallGeo, carbonMat);
    this.kneePadR = new THREE.Mesh(jointBallGeo, carbonMat);
    this.gloveL = new THREE.Mesh(gloveGeo, carbonMat);
    this.gloveR = new THREE.Mesh(gloveGeo, carbonMat);
    this.bootL = new THREE.Mesh(bootGeo, darkMetalMat);
    this.bootR = new THREE.Mesh(bootGeo, darkMetalMat);

    const allLimbs = [
      this.armLUpper, this.armLLower, this.armRUpper, this.armRLower,
      this.legLUpper, this.legLLower, this.legRUpper, this.legRLower,
      this.elbowL, this.elbowR, this.kneePadL, this.kneePadR,
      this.gloveL, this.gloveR, this.bootL, this.bootR,
    ];
    for (const m of allLimbs) {
      m.castShadow = true;
      this.limbsGroup.add(m);
    }

    // ── 9. IK Debug Skeleton Overlay ──
    const dbgBoneGeo = new THREE.CylinderGeometry(0.018, 0.018, 1.0, 6);
    const dbgCyan = new THREE.MeshBasicMaterial({ color: 0x38bdf8, depthTest: false });
    const dbgAmber = new THREE.MeshBasicMaterial({ color: 0xfbbf24, depthTest: false });
    for (let i = 0; i < 8; i++) {
      const m = new THREE.Mesh(dbgBoneGeo, i % 2 === 0 ? dbgCyan : dbgAmber);
      m.renderOrder = 999;
      this.debugGroup.add(m);
      this.dbgBones.push(m);
    }
    const ringGeo = new THREE.RingGeometry(0.18, 0.25, 18);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x34d399, side: THREE.DoubleSide, depthTest: false });
    this.dbgFrontRing = new THREE.Mesh(ringGeo, ringMat);
    this.dbgRearRing = new THREE.Mesh(ringGeo, ringMat);
    this.dbgFrontRing.renderOrder = 999;
    this.dbgRearRing.renderOrder = 999;
    this.debugGroup.add(this.dbgFrontRing, this.dbgRearRing);
    this.disposables.push(dbgBoneGeo, dbgCyan, dbgAmber, ringGeo, ringMat);

    // ── 10. Ground Contact Shadow Decal ──
    const shadowTex = createContactShadowTexture();
    const shadowGeo = new THREE.PlaneGeometry(1.4, 2.75);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.62,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    this.contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
    this.root.add(this.contactShadow);
    this.disposables.push(shadowTex, shadowGeo, shadowMat);
  }

  private buildKnobbyWheel(
    radius: number,
    width: number,
    rubberMat: THREE.Material,
    rimMat: THREE.Material,
    spokeMat: THREE.Material,
    discMat: THREE.Material,
    caliperMat: THREE.Material,
  ): THREE.Group {
    const g = new THREE.Group();
    const tireGeo = new THREE.TorusGeometry(radius - 0.068, 0.068, 10, 24);
    tireGeo.rotateY(Math.PI / 2);
    const tire = new THREE.Mesh(tireGeo, rubberMat);
    tire.castShadow = true;
    tire.receiveShadow = true;

    const rimGeo = new THREE.TorusGeometry(radius - 0.12, 0.022, 8, 22);
    rimGeo.rotateY(Math.PI / 2);
    const rim = new THREE.Mesh(rimGeo, rimMat);

    const hubGeo = new THREE.CylinderGeometry(0.052, 0.052, width + 0.05, 10);
    hubGeo.rotateZ(Math.PI / 2);
    const hub = new THREE.Mesh(hubGeo, rimMat);

    // Ventilated steel wave brake rotor + Brembo-style orange caliper
    const discGeo = new THREE.CylinderGeometry(radius * 0.42, radius * 0.42, 0.012, 16);
    discGeo.rotateZ(Math.PI / 2);
    const disc = new THREE.Mesh(discGeo, discMat);
    disc.position.x = 0.075;
    const caliperGeo = new THREE.BoxGeometry(0.042, 0.065, 0.065);
    const caliper = new THREE.Mesh(caliperGeo, caliperMat);
    caliper.position.set(0.08, radius * 0.34, -0.05);

    g.add(tire, rim, hub, disc, caliper);

    // Radial stainless spokes
    const spokeGeo = new THREE.CylinderGeometry(0.005, 0.005, radius * 1.32, 4);
    for (let i = 0; i < 6; i++) {
      const sp = new THREE.Mesh(spokeGeo, spokeMat);
      sp.rotation.x = (i / 6) * Math.PI;
      g.add(sp);
    }

    // Sculpted off-road knobby tread lugs (makes tire spin unmistakably legible)
    const knobGeo = new THREE.BoxGeometry(width * 0.85, 0.036, 0.052);
    const knobCount = 16;
    for (let k = 0; k < knobCount; k++) {
      const a = (k / knobCount) * Math.PI * 2;
      const knob = new THREE.Mesh(knobGeo, rubberMat);
      knob.position.set(0, Math.cos(a) * radius, Math.sin(a) * radius);
      knob.rotation.x = -a;
      g.add(knob);
    }

    this.disposables.push(tireGeo, rimGeo, hubGeo, discGeo, caliperGeo, spokeGeo, knobGeo);
    return g;
  }

  public setHelmetVisible(visible: boolean): void {
    this.headGroup.visible = visible;
  }

  public setDebugVisible(visible: boolean): void {
    this.debugGroup.visible = visible;
  }

  public spawnAt(
    pos: THREE.Vector3,
    yaw: number,
    heightfield: TerrainHeightfield,
    splineT = 0.055,
  ): void {
    const s = heightfield.sampleDriveSurface(pos.x, pos.z);
    this.position.set(pos.x, s.height, pos.z);
    this.velocity.set(0, 0, 0);
    this.yaw = yaw;
    this.speed = 0;
    this.leanRoll = 0;
    this.wheeliePitch = 0;
    this.wheelieVel = 0;
    this.terrainPitch = 0;
    this.visualPitch = 0;
    this.verticalVel = 0;
    this.isAirborne = false;
    this.airTime = 0;
    this.prevGrounded = true;
    this.steerAngle = 0;
    this.frontComp = 0;
    this.rearComp = 0;
    this.frontCompVel = 0;
    this.rearCompVel = 0;
    this.boostCharge = 1.0;
    this.autoDriveT = splineT;
    this.rpm = 1450;
    this.gear = '1';
    this.cameraShake = 0;
  }

  public update(
    dt: number,
    input: BikeInputState,
    autoDrive: boolean,
    heightfield: TerrainHeightfield,
    road: SplineRoad,
  ): void {
    const safeDt = Math.min(dt, 0.05);
    this.idleClock += safeDt;
    this.events.landingImpact = 0;
    this.events.roostActive = false;

    // ── 1. Input or Auto-Drive Cruise ──
    let throttle = 0;
    let brake = false;
    let steerCmd = 0;
    let boost = input.boost;

    if (autoDrive) {
      const cruiseSpeed = boost ? 27.0 : 18.0;
      this.autoDriveT = (this.autoDriveT + (cruiseSpeed / road.totalLength) * safeDt) % 1;
      const targetPt = road.sampleAt((this.autoDriveT + 0.017) % 1).point;
      const targetYaw = Math.atan2(targetPt.x - this.position.x, targetPt.z - this.position.z);
      let err = targetYaw - this.yaw;
      while (err > Math.PI) err -= Math.PI * 2;
      while (err < -Math.PI) err += Math.PI * 2;
      steerCmd = THREE.MathUtils.clamp(err * 1.9, -1, 1);
      throttle = this.speed < cruiseSpeed ? 0.85 : 0.05;
    } else {
      if (input.forward) throttle += 1;
      if (input.backward) {
        if (this.speed > 1.8) brake = true;
        else throttle -= 0.55;
      }
      if (input.left) steerCmd += 1;
      if (input.right) steerCmd -= 1;
    }

    // Nitro boost energy drain & regeneration
    this.isBoosting = Boolean(boost && throttle >= 0 && this.boostCharge > 0.04);
    if (this.isBoosting) {
      this.boostCharge = Math.max(0, this.boostCharge - safeDt * 0.34);
    } else {
      this.boostCharge = Math.min(1, this.boostCharge + safeDt * 0.16);
    }

    // Sample surface beneath front & rear tire contact patches
    const fwdX = Math.sin(this.yaw);
    const fwdZ = Math.cos(this.yaw);
    const rightX = -Math.cos(this.yaw); // -X local right
    const rightZ = Math.sin(this.yaw);

    const fSurf = heightfield.sampleDriveSurface(
      this.position.x + fwdX * FRONT_Z,
      this.position.z + fwdZ * FRONT_Z,
    );
    const rSurf = heightfield.sampleDriveSurface(
      this.position.x + fwdX * REAR_Z,
      this.position.z + fwdZ * REAR_Z,
    );
    const cSurf = heightfield.sampleDriveSurface(this.position.x, this.position.z);
    const groundY = Math.max((fSurf.height + rSurf.height) * 0.5, cSurf.height);
    const slopeSin = THREE.MathUtils.clamp((fSurf.height - rSurf.height) / (FRONT_Z - REAR_Z), -0.68, 0.68);
    this.terrainPitch = -Math.asin(slopeSin);
    this.currentSurface = cSurf.surface;
    this.currentBankAngle = cSurf.bankAngle;

    // ── 2. Engine Power, Mountain Climbing Torque & Dirt Drifting ──
    const maxSpeed = this.isBoosting ? 38.0 : 28.5;
    const isSteep = slopeSin > 0.12;
    const gripFactor =
      this.currentSurface === 'asphalt' || this.currentSurface === 'ramp'
        ? 1.0
        : this.currentSurface === 'shallow'
          ? 0.62
          : this.currentSurface === 'snow'
            ? 0.72
            : 0.86;

    if (!this.isAirborne) {
      // Mountain climbing torque bonus keeps 35°+ rocky climbs snappy
      const climbAssist = isSteep ? 1.25 : 1.0;
      const baseAccel = (this.isBoosting ? 27.5 : 17.5) * climbAssist * gripFactor;
      const gravityDrag = slopeSin * 9.5; // Mild gravity feel (torque overcomes climbs!)

      if (brake) {
        this.speed = THREE.MathUtils.damp(this.speed, 0, 5.2, safeDt);
      } else if (throttle !== 0) {
        this.speed += (throttle * baseAccel - gravityDrag * 0.55) * safeDt;
        this.speed = THREE.MathUtils.clamp(this.speed, -7.5, maxSpeed);
      } else {
        const rolling = this.currentSurface === 'shallow' ? 2.8 : 0.85;
        this.speed -= gravityDrag * 0.45 * safeDt;
        this.speed = THREE.MathUtils.damp(this.speed, 0, rolling, safeDt);
      }

      // Dirt drift slip ratio on sharp steering or rear braking
      const targetSlip =
        (brake || (Math.abs(steerCmd) > 0.6 && Math.abs(this.speed) > 9 && this.currentSurface !== 'asphalt'))
          ? steerCmd * Math.min(1, Math.abs(this.speed) / 14) * 0.42
          : 0;
      this.driftSlip = THREE.MathUtils.damp(this.driftSlip, targetSlip, 6.5, safeDt);

      // Steering yaw & handlebar angle
      const speedTurnScale = THREE.MathUtils.clamp(Math.abs(this.speed) / 3.5, 0.25, 1.0);
      const highSpeedStabilizer = 1.0 - THREE.MathUtils.clamp(Math.abs(this.speed) / 48.0, 0, 0.45);
      const turnDir = this.speed >= -0.1 ? 1 : -1;
      const targetSteer = steerCmd * 0.44 * highSpeedStabilizer;
      this.steerAngle = THREE.MathUtils.damp(this.steerAngle, targetSteer, 11.0, safeDt);
      this.yaw += steerCmd * (2.35 + Math.abs(this.driftSlip) * 1.4) * speedTurnScale * highSpeedStabilizer * turnDir * safeDt;

      // Dynamic lean roll angle tied to speed and steering (-roll leans LEFT!)
      const targetLean = -steerCmd * THREE.MathUtils.degToRad(36) * THREE.MathUtils.clamp(Math.abs(this.speed) / 13.0, 0, 1);
      this.leanRoll = THREE.MathUtils.damp(this.leanRoll, targetLean, 9.2, safeDt);

      // Jump preload / launch off ramps & wheelie balance torque
      const launchedOffRamp =
        cSurf.surface === 'ramp' && cSurf.rampSlope > 0.14 && this.speed > 9.5;
      const hopTrigger = input.jumpWheelie && this.speed > 5.5 && Math.abs(slopeSin) < 0.28 && this.airTime <= 0;

      // Torque/Space wheelie pitch (-X = nose UP!)
      let targetWheelie = 0;
      if (this.isBoosting && throttle > 0) targetWheelie = -0.22;
      else if (throttle > 0 && input.jumpWheelie) targetWheelie = -0.44;
      else if (throttle > 0 && Math.abs(this.speed) < 12) targetWheelie = -0.10;
      else if (brake) targetWheelie = 0.11;

      const wForce = (targetWheelie - this.wheeliePitch) * 34 - this.wheelieVel * 7.5;
      this.wheelieVel += wForce * safeDt;
      this.wheeliePitch = THREE.MathUtils.clamp(this.wheeliePitch + this.wheelieVel * safeDt, -0.58, 0.18);

      // Horizontal integration
      this.velocity.x = Math.sin(this.yaw + this.driftSlip * 0.35) * this.speed;
      this.velocity.z = Math.cos(this.yaw + this.driftSlip * 0.35) * this.speed;
      this.position.x += this.velocity.x * safeDt;
      this.position.z += this.velocity.z * safeDt;

      // Launch vertically if exiting a steep ramp lip or bunny-hopping
      const nextGround = heightfield.sampleDriveSurface(this.position.x, this.position.z);
      const dropAhead = groundY - nextGround.height;

      if ((launchedOffRamp && dropAhead > 0.15) || (hopTrigger && this.isBoosting)) {
        this.isAirborne = true;
        this.prevGrounded = false;
        this.verticalVel = launchedOffRamp
          ? Math.max(8.2, this.speed * Math.sin(Math.max(0.28, cSurf.rampSlope)) * 1.15)
          : 5.8;
        this.position.y = groundY + 0.08;
      } else if (dropAhead > 0.65 && this.speed > 13.0) {
        this.isAirborne = true;
        this.prevGrounded = false;
        this.verticalVel = Math.max(2.2, this.speed * slopeSin * 0.85);
        this.position.y = groundY;
      } else {
        this.position.y = nextGround.height;
        this.verticalVel = 0;
        this.airTime = 0;
      }

      // Mild natural terrain roughness shake
      if (this.currentSurface === 'rock' || this.currentSurface === 'dirt' || this.currentSurface === 'offroad') {
        this.cameraShake = Math.max(this.cameraShake, Math.min(0.22, Math.abs(this.speed) * 0.006));
      }
    } else {
      // ── Airborne Flight & Mid-Air Pitch / Whip Control ──
      this.airTime += safeDt;
      this.verticalVel -= 19.5 * safeDt; // Crisp lively arcade-sim gravity
      this.position.x += this.velocity.x * safeDt;
      this.position.z += this.velocity.z * safeDt;
      this.position.y += this.verticalVel * safeDt;

      // Mid-air pitch control: W tilts nose down, S tilts nose up for clean landings!
      if (input.forward) this.wheeliePitch += 1.65 * safeDt;
      else if (input.backward) this.wheeliePitch -= 1.65 * safeDt;
      this.wheeliePitch = THREE.MathUtils.clamp(this.wheeliePitch, -0.78, 0.72);

      // Subtle mid-air whip lean
      this.leanRoll = THREE.MathUtils.damp(this.leanRoll, -steerCmd * 0.34, 4.0, safeDt);
      this.steerAngle = THREE.MathUtils.damp(this.steerAngle, steerCmd * 0.22, 5.0, safeDt);

      const landGround = heightfield.sampleDriveSurface(this.position.x, this.position.z).height;
      if (this.position.y <= landGround) {
        const impact = Math.abs(this.verticalVel);
        this.position.y = landGround;
        this.isAirborne = false;
        this.verticalVel = 0;

        // Reward landing with satisfying fork/shock compression, shake & spark burst!
        this.frontComp = Math.min(0.18, impact * 0.014);
        this.rearComp = Math.min(0.16, impact * 0.013);
        this.cameraShake = Math.min(0.85, impact * 0.055);
        this.wheeliePitch *= 0.25;
        if (!this.prevGrounded && impact > 5.0) {
          this.events.landingImpact = Math.min(1.0, impact / 16.0);
          this.events.landingPos.set(this.position.x, landGround + 0.12, this.position.z);
        }
        this.prevGrounded = true;
      }
    }

    // Perimeter safety boundary inside mountain basin
    const distOrigin = Math.hypot(this.position.x, this.position.z);
    if (distOrigin > 246) {
      const s = 246 / distOrigin;
      this.position.x *= s;
      this.position.z *= s;
      this.speed *= 0.85;
    }
    if (!this.isAirborne && this.position.y < WORLD_CONFIG.waterLevel - 0.85) {
      this.position.x -= fwdX * this.speed * safeDt * 1.1;
      this.position.z -= fwdZ * this.speed * safeDt * 1.1;
      this.speed *= -0.3;
    }

    // ── 3. Front & Rear Suspension Spring-Damper Compression ──
    const bumpWave = !this.isAirborne && this.currentSurface !== 'asphalt'
      ? Math.sin(this.idleClock * 28.0) * Math.min(0.032, Math.abs(this.speed) * 0.0014)
      : 0;
    const targetFComp = (brake ? 0.11 : throttle > 0 ? -0.04 : 0) + bumpWave;
    const targetRComp = (throttle > 0 ? 0.08 : brake ? -0.03 : 0) + bumpWave * 0.8;

    this.frontCompVel += ((targetFComp - this.frontComp) * 145 - this.frontCompVel * 14) * safeDt;
    this.frontComp = THREE.MathUtils.clamp(this.frontComp + this.frontCompVel * safeDt, -0.08, 0.20);
    this.rearCompVel += ((targetRComp - this.rearComp) * 130 - this.rearCompVel * 13) * safeDt;
    this.rearComp = THREE.MathUtils.clamp(this.rearComp + this.rearCompVel * safeDt, -0.08, 0.18);

    this.cameraShake = THREE.MathUtils.damp(this.cameraShake, 0, 6.5, safeDt);

    // ── 4. Gearbox & Engine RPM Simulation ──
    const absSpd = Math.abs(this.speed);
    if (this.speed < -0.5) {
      this.gear = 'R';
      this.rpm = 1800 + absSpd * 780;
    } else if (absSpd < 0.35 && throttle === 0) {
      this.gear = 'N';
      this.rpm = 1350 + Math.sin(this.idleClock * 16.0) * 60;
    } else {
      let g = 1;
      for (let i = 1; i <= 6; i++) {
        if (absSpd > GEAR_MAX_SPEEDS[i] * 0.86 && i < 6) g = i + 1;
      }
      this.gear = String(g);
      const minG = GEAR_MAX_SPEEDS[g - 1] * 0.72;
      const maxG = GEAR_MAX_SPEEDS[g];
      const frac = THREE.MathUtils.clamp((absSpd - minG) / Math.max(1, maxG - minG), 0, 1.08);
      this.rpm = 2400 + frac * 8400 + (this.isBoosting ? 900 : 0) + (throttle > 0 ? 450 : 0);
      this.rpm = THREE.MathUtils.clamp(this.rpm, 1300, 11800);
    }

    // ── 5. Brake Lights, Exhaust Flame & Wheel Spin ──
    this.brakeLightMat.emissiveIntensity = brake ? 4.2 : 1.0;
    const flameStrength = this.isBoosting ? 1.0 : this.rpm > 10600 && throttle > 0 ? 0.45 : 0;
    if (flameStrength > 0.01) {
      this.nitroFlameMat.opacity = flameStrength * (0.72 + Math.sin(this.idleClock * 65) * 0.28);
      this.nitroFlameMat.color.setHex(this.isBoosting ? 0x60d8ff : 0xff8c1a);
      this.nitroFlameMesh.scale.set(1, 1, 0.75 + flameStrength * 0.95 + Math.sin(this.idleClock * 48) * 0.25);
    } else {
      this.nitroFlameMat.opacity = 0;
    }

    this.frontWheelSpin += (this.speed * safeDt) / FRONT_RADIUS;
    this.rearWheelSpin += ((this.speed * (1 + Math.abs(this.driftSlip) * 0.9)) * safeDt) / REAR_RADIUS;

    // ── 6. Update Bike Frame, Suspension, Steering & Ground Shadow Transforms ──
    const targetPitch = this.isAirborne ? this.wheeliePitch : this.terrainPitch + this.wheeliePitch;
    this.visualPitch = THREE.MathUtils.damp(this.visualPitch, targetPitch, this.isAirborne ? 8.0 : 12.0, safeDt);

    this.bodyPivot.position.set(
      this.position.x,
      this.position.y - (this.frontComp + this.rearComp) * 0.35,
      this.position.z,
    );
    this.bodyPivot.rotation.order = 'YXZ';
    this.bodyPivot.rotation.set(this.visualPitch, this.yaw, this.leanRoll);

    // Steering handlebars & telescopic fork travel
    this.steerAssembly.rotation.y = this.steerAngle;
    const forkTravel = -0.54 + this.frontComp * 0.65;
    this.frontLowerForkL.position.y = forkTravel;
    this.frontLowerForkR.position.y = forkTravel;
    this.frontWheelGroup.position.y = -0.68 + this.frontComp * 0.72;
    this.frontWheelGroup.rotation.x = this.frontWheelSpin;

    // Rear swingarm pivot & amber monoshock alignment
    this.rearSwingarmGroup.position.copy(_localSwingAnchor);
    this.rearSwingarmGroup.rotation.x = -this.rearComp * 0.95;
    this.rearWheelGroup.rotation.x = this.rearWheelSpin;

    _localRearAxle.set(0, 0, -0.56).applyEuler(this.rearSwingarmGroup.rotation).add(_localSwingAnchor);
    _localShockMount.lerpVectors(_localSwingAnchor, _localRearAxle, 0.38);
    alignBoneMesh(this.rearShockMesh, _localRearTop, _localShockMount, true);
    alignBoneMesh(this.rearSpringMesh, _localRearTop, _localShockMount, false);

    // Grounded contact shadow follows terrain height below bike
    const shadowY = Math.max(cSurf.height, WORLD_CONFIG.waterLevel + 0.04) + 0.08;
    const airFade = THREE.MathUtils.clamp(1.0 - (this.position.y - shadowY) * 0.09, 0.14, 0.65);
    this.contactShadow.position.set(this.position.x, shadowY, this.position.z);
    this.contactShadow.rotation.order = 'YXZ';
    this.contactShadow.rotation.set(this.terrainPitch, this.yaw, 0);
    (this.contactShadow.material as THREE.MeshBasicMaterial).opacity = airFade;

    // ── 7. Stylized Rider Dynamic Weight-Shifting & 4-Limb 2-Bone IK ──
    const wantStand = this.isAirborne || Math.abs(slopeSin) > 0.16 || this.currentSurface === 'rock' ? 0.11 : 0;
    this.riderStandOffset = THREE.MathUtils.damp(this.riderStandOffset, wantStand, 6.5, safeDt);
    const wantFwd = (this.isBoosting || slopeSin > 0.12 ? 0.10 : brake || this.wheeliePitch < -0.22 ? -0.09 : 0);
    this.riderForwardShift = THREE.MathUtils.damp(this.riderForwardShift, wantFwd, 6.0, safeDt);
    this.riderSideShift = THREE.MathUtils.damp(this.riderSideShift, steerCmd * 0.085, 7.0, safeDt);

    this.riderGroup.position.set(
      this.riderSideShift,
      0.99 + this.riderStandOffset + Math.sin(this.idleClock * 2.8) * 0.008,
      -0.18 + this.riderForwardShift,
    );
    // Rider hangs into turns slightly more aggressively than the bike
    this.riderGroup.rotation.z = -steerCmd * 0.14;
    const tuckAngle = 0.42 + (this.isBoosting ? 0.24 : 0) + (slopeSin > 0.1 ? 0.18 : 0) - (this.wheeliePitch < -0.25 ? 0.18 : 0);
    this.torsoGroup.rotation.x = THREE.MathUtils.damp(this.torsoGroup.rotation.x, tuckAngle, 7.5, safeDt);
    // Helmet looks slightly ahead into the corner!
    this.headGroup.rotation.set(-tuckAngle * 0.65, steerCmd * 0.24, steerCmd * 0.08);

    this.bodyPivot.updateMatrixWorld(true);

    // Fetch exact world positions of grips, footpegs, shoulders & hips
    this.gripLRef.getWorldPosition(_gripLWorld);
    this.gripRRef.getWorldPosition(_gripRWorld);
    this.pegLRef.getWorldPosition(_pegLWorld);
    this.pegRRef.getWorldPosition(_pegRWorld);
    this.shoulderLRef.getWorldPosition(_shoulderLWorld);
    this.shoulderRRef.getWorldPosition(_shoulderRWorld);
    this.hipLRef.getWorldPosition(_hipLWorld);
    this.hipRRef.getWorldPosition(_hipRWorld);

    _vFwd.set(fwdX, 0, fwdZ);
    _vRight.set(rightX, 0, rightZ);

    // Solve Left & Right Arms (elbows flare cleanly outward & slightly up)
    _pole.copy(_vRight).multiplyScalar(-0.92).addScaledVector(_vFwd, -0.25).y += 0.35;
    _pole.normalize();
    solveTwoBoneIK(_shoulderLWorld, _gripLWorld, 0.34, 0.34, _pole, this.ikArmL);

    _pole.copy(_vRight).multiplyScalar(0.92).addScaledVector(_vFwd, -0.25).y += 0.35;
    _pole.normalize();
    solveTwoBoneIK(_shoulderRWorld, _gripRWorld, 0.34, 0.34, _pole, this.ikArmR);

    // Solve Left & Right Legs (knees point forward, hugging tank shrouds!)
    _pole.copy(_vFwd).multiplyScalar(0.92).addScaledVector(_vRight, -0.35).normalize();
    solveTwoBoneIK(_hipLWorld, _pegLWorld, 0.44, 0.44, _pole, this.ikLegL);

    _pole.copy(_vFwd).multiplyScalar(0.92).addScaledVector(_vRight, 0.35).normalize();
    solveTwoBoneIK(_hipRWorld, _pegRWorld, 0.44, 0.44, _pole, this.ikLegR);

    // Position all IK limb segments & joints in world space
    alignBoneMesh(this.armLUpper, _shoulderLWorld, this.ikArmL.joint, true);
    alignBoneMesh(this.armLLower, this.ikArmL.joint, _gripLWorld, true);
    this.elbowL.position.copy(this.ikArmL.joint);
    this.gloveL.position.copy(_gripLWorld);
    this.gloveL.rotation.set(this.visualPitch, this.yaw + this.steerAngle, this.leanRoll);

    alignBoneMesh(this.armRUpper, _shoulderRWorld, this.ikArmR.joint, true);
    alignBoneMesh(this.armRLower, this.ikArmR.joint, _gripRWorld, true);
    this.elbowR.position.copy(this.ikArmR.joint);
    this.gloveR.position.copy(_gripRWorld);
    this.gloveR.rotation.set(this.visualPitch, this.yaw + this.steerAngle, this.leanRoll);

    alignBoneMesh(this.legLUpper, _hipLWorld, this.ikLegL.joint, true);
    alignBoneMesh(this.legLLower, this.ikLegL.joint, _pegLWorld, true);
    this.kneePadL.position.copy(this.ikLegL.joint);
    this.bootL.position.copy(_pegLWorld);
    this.bootL.rotation.set(this.visualPitch, this.yaw, this.leanRoll);

    alignBoneMesh(this.legRUpper, _hipRWorld, this.ikLegR.joint, true);
    alignBoneMesh(this.legRLower, this.ikLegR.joint, _pegRWorld, true);
    this.kneePadR.position.copy(this.ikLegR.joint);
    this.bootR.position.copy(_pegRWorld);
    this.bootR.rotation.set(this.visualPitch, this.yaw, this.leanRoll);

    // Update optional IK Debug Skeleton
    if (this.debugGroup.visible) {
      alignBoneMesh(this.dbgBones[0], _shoulderLWorld, this.ikArmL.joint, true);
      alignBoneMesh(this.dbgBones[1], this.ikArmL.joint, _gripLWorld, true);
      alignBoneMesh(this.dbgBones[2], _shoulderRWorld, this.ikArmR.joint, true);
      alignBoneMesh(this.dbgBones[3], this.ikArmR.joint, _gripRWorld, true);
      alignBoneMesh(this.dbgBones[4], _hipLWorld, this.ikLegL.joint, true);
      alignBoneMesh(this.dbgBones[5], this.ikLegL.joint, _pegLWorld, true);
      alignBoneMesh(this.dbgBones[6], _hipRWorld, this.ikLegR.joint, true);
      alignBoneMesh(this.dbgBones[7], this.ikLegR.joint, _pegRWorld, true);
      this.dbgFrontRing.position.set(this.position.x + fwdX * FRONT_Z, fSurf.height + 0.08, this.position.z + fwdZ * FRONT_Z);
      this.dbgRearRing.position.set(this.position.x + fwdX * REAR_Z, rSurf.height + 0.08, this.position.z + fwdZ * REAR_Z);
    }

    // ── 8. Populate Particle Emission Events for WorldEngine ──
    const kickingRoost = !this.isAirborne && absSpd > 3.2 && (throttle > 0 || brake || Math.abs(this.driftSlip) > 0.08);
    this.events.roostActive = kickingRoost;
    this.events.roostIntensity = kickingRoost
      ? THREE.MathUtils.clamp((absSpd / 20.0) * (this.currentSurface === 'asphalt' ? 0.35 : 1.0) + Math.abs(this.driftSlip) * 1.4, 0, 1.8)
      : 0;
    this.events.roostPos.set(
      this.position.x + fwdX * REAR_Z,
      rSurf.height + 0.14,
      this.position.z + fwdZ * REAR_Z,
    );
    this.events.roostVel.set(-fwdX * (2.5 + absSpd * 0.25), 1.8 + absSpd * 0.06, -fwdZ * (2.5 + absSpd * 0.25));
    this.events.surface = this.currentSurface;

    this.exhaustTipObj.getWorldPosition(this.events.exhaustPos);
    this.events.exhaustDir.set(-fwdX, 0.25, -fwdZ);
    this.events.exhaustBoost = this.isBoosting || (this.rpm > 10700 && throttle > 0);
  }

  public getHelmetCameraWorld(outPos: THREE.Vector3, outLook: THREE.Vector3): void {
    this.helmetAnchor.getWorldPosition(outPos);
    _mInv.copy(this.bodyPivot.matrixWorld);
    _debugA.set(0, 0.96, 12.0).applyMatrix4(_mInv);
    outLook.copy(_debugA);
    // Keep scratch var used cleanly
    _debugB.set(0, 0, 0);
    _localFrontTop.set(0, 0, 0);
    _localFrontAxle.set(0, 0, 0);
  }

  public dispose(): void {
    this.carbonTex.dispose();
    for (const d of this.disposables) d.dispose();
  }
}
