/**
 * Analytical 2-Bone Inverse Kinematics (IK) solver and spring-damper math.
 *
 * Used by all four independent double-wishbone wheel corners on the IK Rover so
 * upper/lower A-arms, steering knuckles, and shock struts articulate physically
 * to keep wheels grounded against uneven terrain and banked spline roads.
 */

import * as THREE from 'three';

export interface TwoBoneIKResult {
  /** Solved world/local position of the middle joint (ball-joint / knee). */
  joint: THREE.Vector3;
  /** Clamped target position reachable within (lenA + lenB). */
  clampedTarget: THREE.Vector3;
  /** Distance from root to clamped target. */
  distance: number;
}

// Reusable scratch vectors to eliminate GC allocation inside the animation loop.
const _toTarget = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _bendAxis = new THREE.Vector3();
const _ortho = new THREE.Vector3();

/**
 * Solves a planar 2-bone triangle via the Law of Cosines in 3D space.
 *
 * @param root        Fixed shoulder / chassis pivot position.
 * @param target      Desired end-effector (wheel hub / foot) position.
 * @param lenA        Length of upper/first link (control arm).
 * @param lenB        Length of lower/second link (knuckle/upright link).
 * @param poleHint    Direction vector biasing where the elbow/knee joint bends.
 * @param out         Output object mutated in place for zero allocations.
 */
export function solveTwoBoneIK(
  root: THREE.Vector3,
  target: THREE.Vector3,
  lenA: number,
  lenB: number,
  poleHint: THREE.Vector3,
  out: TwoBoneIKResult,
): TwoBoneIKResult {
  _toTarget.subVectors(target, root);
  let dist = _toTarget.length();

  // Clamp reach strictly inside triangle inequality to prevent NaN from acos().
  const minDist = Math.abs(lenA - lenB) + 0.001;
  const maxDist = lenA + lenB - 0.001;

  if (dist < 1e-5) {
    _dir.set(0, -1, 0);
    dist = minDist;
  } else {
    _dir.copy(_toTarget).divideScalar(dist);
    dist = Math.max(minDist, Math.min(maxDist, dist));
  }

  out.clampedTarget.copy(root).addScaledVector(_dir, dist);
  out.distance = dist;

  // Law of cosines for the angle at `root` between link A and the target line.
  const cosAngle = THREE.MathUtils.clamp(
    (lenA * lenA + dist * dist - lenB * lenB) / (2 * lenA * dist),
    -1,
    1,
  );
  const sinAngle = Math.sqrt(Math.max(0, 1 - cosAngle * cosAngle));

  // Project poleHint perpendicular to _dir to establish the bending plane.
  _ortho.copy(poleHint).addScaledVector(_dir, -poleHint.dot(_dir));
  if (_ortho.lengthSq() < 1e-6) {
    _bendAxis.set(0, 1, 0).cross(_dir);
    if (_bendAxis.lengthSq() < 1e-6) {
      _bendAxis.set(1, 0, 0).cross(_dir);
    }
    _ortho.copy(_bendAxis).normalize();
  } else {
    _ortho.normalize();
  }

  // Joint sits at lenA*(cosAngle*_dir + sinAngle*_ortho) relative to root.
  out.joint
    .copy(root)
    .addScaledVector(_dir, lenA * cosAngle)
    .addScaledVector(_ortho, lenA * sinAngle);

  return out;
}

const _linkDelta = new THREE.Vector3();
const _upAxis = new THREE.Vector3(0, 1, 0);

/**
 * Aligns and optionally scales a unit-Y cylindrical bone mesh so it spans
 * cleanly between `start` and `end` in the same coordinate space.
 */
export function alignBoneMesh(
  mesh: THREE.Object3D,
  start: THREE.Vector3,
  end: THREE.Vector3,
  scaleLength = true,
): number {
  _linkDelta.subVectors(end, start);
  const len = _linkDelta.length();
  mesh.position.copy(start).addScaledVector(_linkDelta, 0.5);

  if (len > 1e-5) {
    _linkDelta.multiplyScalar(1 / len);
    mesh.quaternion.setFromUnitVectors(_upAxis, _linkDelta);
  }
  if (scaleLength) {
    mesh.scale.set(1, Math.max(0.001, len), 1);
  }
  return len;
}
