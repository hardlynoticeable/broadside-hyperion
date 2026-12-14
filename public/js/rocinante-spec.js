/**
 * Shared, pure (only imports turret-math.js; no DOM, no three) Rocinante spec.
 * Used by the Node server (src/) and the browser client (/js/rocinante-spec.js).
 *
 * Frame: physics body frame, +X bow, +Y STARBOARD, +Z dorsal. Angles in radians.
 * Renderer (three.js) frame is (x, -y, z); this module never touches three.
 */

import { turretDesired, clampToArc, turretBodyDir } from './turret-math.js';

export const DEG = Math.PI / 180;

export const ROCINANTE_SCALE = 46 / 40;

export const ROCINANTE_DIMS = Object.freeze({ L: 46, W: 23, H: 13.8 });

export const ROCINANTE_HAS_LASERS = false;

export const ROCINANTE_HAS_HYPERSPACE = false;

export const ROCINANTE_TORPEDO_COOLDOWN_SEC = 0;

export const ROCINANTE_TORPEDO_TUBES = Object.freeze({
  coneHalfAngle: 45 * DEG,
  tubes: Object.freeze([
    Object.freeze({ id: 'torp_port', x: 20.2 * ROCINANTE_SCALE, y: -1.3 * ROCINANTE_SCALE, z: -1.7 * ROCINANTE_SCALE }),
    Object.freeze({ id: 'torp_stbd', x: 20.2 * ROCINANTE_SCALE, y: 1.3 * ROCINANTE_SCALE, z: -1.7 * ROCINANTE_SCALE }),
  ]),
});

export const ROCINANTE_FIXED_RAILGUN = Object.freeze({
  id: 'rocinante_railgun',
  x: 16.5 * ROCINANTE_SCALE,
  y: 0,
  z: -1.7 * ROCINANTE_SCALE,
  muzzleX: 20.15 * ROCINANTE_SCALE,
  muzzleY: 0,
  muzzleZ: -1.7 * ROCINANTE_SCALE,
  coneHalfAngle: 10 * DEG,
  chargeTime: 0.90,
  cooldown: 1.875,
  baseDamage: 312.5,
  slugRadius: 6,
  rangeMultiplier: 1.0,
  lifetime: 5.0,
  maxRange: 4500,
  isWaveMotionGun: false,
});

export const ROCINANTE_PDC_MOUNTS = Object.freeze([
  Object.freeze({
    id: 'pdc_dorsal_aft',
    x: -8.4 * ROCINANTE_SCALE,
    y: 0,
    z: 4.5 * ROCINANTE_SCALE,
    normal: Object.freeze([0, 0, 1]),
    restDir: Object.freeze([1, 0, 0]),
    restYaw: 0,
    restElev: 20 * DEG,
    yawHalfArc: Math.PI,
    elevMin: 2 * DEG,
    elevMax: 88 * DEG,
    elevZones: Object.freeze([
      Object.freeze({ relYawMin: 75 * DEG, relYawMax: 150 * DEG, symmetric: true, elevMin: 10 * DEG }),
    ]),
  }),
  Object.freeze({
    id: 'pdc_ventral_aft',
    x: -8.4 * ROCINANTE_SCALE,
    y: 0,
    z: -4.6 * ROCINANTE_SCALE,
    normal: Object.freeze([0, 0, -1]),
    restDir: Object.freeze([1, 0, 0]),
    restYaw: 0,
    restElev: 20 * DEG,
    yawHalfArc: Math.PI,
    elevMin: 2 * DEG,
    elevMax: 88 * DEG,
    elevZones: Object.freeze([
      Object.freeze({ relYawMin: 0, relYawMax: 20 * DEG, symmetric: true, elevMin: 57 * DEG }),
      Object.freeze({ relYawMin: 20 * DEG, relYawMax: 40 * DEG, symmetric: true, elevMin: 55 * DEG }),
      Object.freeze({ relYawMin: 40 * DEG, relYawMax: 55 * DEG, symmetric: true, elevMin: 48 * DEG }),
      Object.freeze({ relYawMin: 55 * DEG, relYawMax: 75 * DEG, symmetric: true, elevMin: 30 * DEG }),
      Object.freeze({ relYawMin: 75 * DEG, relYawMax: 150 * DEG, symmetric: true, elevMin: 10 * DEG }),
    ]),
  }),
  Object.freeze({
    id: 'pdc_port_mid',
    x: 1.3 * ROCINANTE_SCALE,
    y: -5.6 * ROCINANTE_SCALE,
    z: 0,
    normal: Object.freeze([0, -1, 0]),
    restDir: Object.freeze([1, 0, 0]),
    restYaw: 0,
    restElev: 20 * DEG,
    yawHalfArc: Math.PI,
    elevMin: 2 * DEG,
    elevMax: 88 * DEG,
  }),
  Object.freeze({
    id: 'pdc_stbd_mid',
    x: 1.3 * ROCINANTE_SCALE,
    y: 5.6 * ROCINANTE_SCALE,
    z: 0,
    normal: Object.freeze([0, 1, 0]),
    restDir: Object.freeze([1, 0, 0]),
    restYaw: 0,
    restElev: 20 * DEG,
    yawHalfArc: Math.PI,
    elevMin: 2 * DEG,
    elevMax: 88 * DEG,
  }),
  Object.freeze({
    id: 'pdc_port_fwd',
    x: 11.5 * ROCINANTE_SCALE,
    y: -3.35 * ROCINANTE_SCALE,
    z: 0.1 * ROCINANTE_SCALE,
    normal: Object.freeze([0.24, -0.97, 0]),
    restDir: Object.freeze([0.97, -0.24, 0]),
    restYaw: 0,
    restElev: 20 * DEG,
    yawHalfArc: Math.PI,
    elevMin: 2 * DEG,
    elevMax: 88 * DEG,
    elevZones: Object.freeze([
      Object.freeze({ relYawMin: 168 * DEG, relYawMax: Math.PI, symmetric: true, elevMin: 10 * DEG }),
    ]),
  }),
  Object.freeze({
    id: 'pdc_stbd_fwd',
    x: 11.5 * ROCINANTE_SCALE,
    y: 3.35 * ROCINANTE_SCALE,
    z: 0.1 * ROCINANTE_SCALE,
    normal: Object.freeze([0.24, 0.97, 0]),
    restDir: Object.freeze([0.97, 0.24, 0]),
    restYaw: 0,
    restElev: 20 * DEG,
    yawHalfArc: Math.PI,
    elevMin: 2 * DEG,
    elevMax: 88 * DEG,
    elevZones: Object.freeze([
      Object.freeze({ relYawMin: 168 * DEG, relYawMax: Math.PI, symmetric: true, elevMin: 10 * DEG }),
    ]),
  }),
]);

export const MIN_PDC_NORMAL_DOT = 0.0;

/**
 * Projects a body-frame target direction into the mount's local tangent/elevation frame
 * around `mount.normal` and clamps it via `clampToArc` so PDC turrets obey `elevMin`,
 * `elevMax`, and directional `elevZones` without aiming through the hull or pods.
 *
 * @param {{ normal: number[], restDir: number[] }} mount
 * @param {{ x?: number, y?: number, z?: number } | number[]} targetBodyDir
 * @returns {{ yaw: number, elev: number, clampedDir: { x: number, y: number, z: number }, inArc: boolean, inHemisphere: boolean }}
 */
export function computePdcMountAim(mount, targetBodyDir) {
  let dx;
  let dy;
  let dz;
  if (Array.isArray(targetBodyDir)) {
    dx = targetBodyDir[0] ?? 0;
    dy = targetBodyDir[1] ?? 0;
    dz = targetBodyDir[2] ?? 0;
  } else {
    dx = targetBodyDir?.x ?? 0;
    dy = targetBodyDir?.y ?? 0;
    dz = targetBodyDir?.z ?? 0;
  }

  const dLen = Math.hypot(dx, dy, dz);
  if (dLen < 1e-12) {
    const restYaw = mount?.restYaw ?? 0;
    const restElev = mount?.restElev ?? (20 * DEG);
    return {
      yaw: restYaw,
      elev: restElev,
      clampedDir: turretBodyDir(restYaw, restElev, mount),
      inArc: true,
      inHemisphere: true,
    };
  }

  const desired = turretDesired(mount, { x: dx / dLen, y: dy / dLen, z: dz / dLen });
  const clamped = clampToArc(mount, desired);
  const clampedDir = turretBodyDir(clamped.yaw, clamped.elev, mount);
  return {
    yaw: clamped.yaw,
    elev: clamped.elev,
    clampedDir,
    inArc: clamped.inArc,
    inHemisphere: clamped.inArc,
  };
}
