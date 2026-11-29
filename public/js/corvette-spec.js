/**
 * Shared, pure (no imports, no DOM, no three) Corvette spec.
 * Used by the Node server (src/) and the browser client (/js/corvette-spec.js).
 *
 * Frame: physics body frame, +X bow, +Y STARBOARD, +Z dorsal. Angles in radians.
 * Renderer (three.js) frame is (x, -y, z); this module never touches three.
 */

export const DEG = Math.PI / 180;

export const CORVETTE_DIMS = Object.freeze({ L: 40, W: 20, H: 12 });

export const CORVETTE_HAS_LASERS = false;

export const CORVETTE_TORPEDO_COOLDOWN_SEC = 0;

export const CORVETTE_FIXED_RAILGUN = Object.freeze({
  id: 'corvette_railgun',
  x: 16.5,
  y: 0,
  z: -1.7,
  coneHalfAngle: 5 * DEG,
  chargeTime: 0.90,
  cooldown: 1.875,
  baseDamage: 312.5,
  slugRadius: 6,
  rangeMultiplier: 1.0,
  lifetime: 5.0,
  maxRange: 4500,
  isWaveMotionGun: false,
});

export const CORVETTE_PDC_MOUNTS = Object.freeze([
  Object.freeze({
    id: 'pdc_dorsal_aft',
    x: -8.4,
    y: 0,
    z: 4.5,
    normal: Object.freeze([0, 0, 1]),
    restDir: Object.freeze([1, 0, 0]),
  }),
  Object.freeze({
    id: 'pdc_ventral_aft',
    x: -8.4,
    y: 0,
    z: -4.6,
    normal: Object.freeze([0, 0, -1]),
    restDir: Object.freeze([1, 0, 0]),
  }),
  Object.freeze({
    id: 'pdc_port_mid',
    x: 1.3,
    y: -5.6,
    z: 0,
    normal: Object.freeze([0, -1, 0]),
    restDir: Object.freeze([1, 0, 0]),
  }),
  Object.freeze({
    id: 'pdc_stbd_mid',
    x: 1.3,
    y: 5.6,
    z: 0,
    normal: Object.freeze([0, 1, 0]),
    restDir: Object.freeze([1, 0, 0]),
  }),
  Object.freeze({
    id: 'pdc_port_fwd',
    x: 11.5,
    y: -3.35,
    z: 0.1,
    normal: Object.freeze([0.24, -0.97, 0]),
    restDir: Object.freeze([0.97, -0.24, 0]),
  }),
  Object.freeze({
    id: 'pdc_stbd_fwd',
    x: 11.5,
    y: 3.35,
    z: 0.1,
    normal: Object.freeze([0.24, 0.97, 0]),
    restDir: Object.freeze([0.97, 0.24, 0]),
  }),
]);

const MIN_PDC_NORMAL_DOT = -0.05;
const CLAMPED_TANGENT_LEN = Math.sqrt(1 - MIN_PDC_NORMAL_DOT * MIN_PDC_NORMAL_DOT);

/**
 * Projects a body-frame target direction into the local tangent/elevation frame around `mount.normal`,
 * returning `{ yaw, elev, inHemisphere }` relative to `mount.restDir`, clamped so `normal · dir >= -0.05`
 * and PDC turrets never aim through the hull.
 *
 * @param {{ normal: number[], restDir: number[] }} mount
 * @param {{ x?: number, y?: number, z?: number } | number[]} targetBodyDir
 * @returns {{ yaw: number, elev: number, inHemisphere: boolean }}
 */
export function computePdcMountAim(mount, targetBodyDir) {
  const nArr = mount?.normal;
  const rArr = mount?.restDir;

  let nx = nArr ? (nArr[0] ?? 0) : 0;
  let ny = nArr ? (nArr[1] ?? 0) : 0;
  let nz = nArr ? (nArr[2] ?? 1) : 1;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;

  let rx = rArr ? (rArr[0] ?? 1) : 1;
  let ry = rArr ? (rArr[1] ?? 0) : 0;
  let rz = rArr ? (rArr[2] ?? 0) : 0;
  const rDotN = rx * nx + ry * ny + rz * nz;
  let ux = rx - rDotN * nx;
  let uy = ry - rDotN * ny;
  let uz = rz - rDotN * nz;
  let uLen = Math.hypot(ux, uy, uz);
  if (uLen < 1e-8) {
    // Fallback tangent perpendicular to normal
    if (Math.abs(nx) < 0.9) {
      ux = 1 - nx * nx;
      uy = -nx * ny;
      uz = -nx * nz;
    } else {
      ux = -ny * nx;
      uy = 1 - ny * ny;
      uz = -ny * nz;
    }
    uLen = Math.hypot(ux, uy, uz) || 1;
  }
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;

  // v = n x u completes the right-handed orthonormal frame (u, v, n)
  const vx = ny * uz - nz * uy;
  const vy = nz * ux - nx * uz;
  const vz = nx * uy - ny * ux;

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
    return { yaw: 0, elev: 0, inHemisphere: true };
  }
  dx /= dLen;
  dy /= dLen;
  dz /= dLen;

  let du = dx * ux + dy * uy + dz * uz;
  let dv = dx * vx + dy * vy + dz * vz;
  let dn = dx * nx + dy * ny + dz * nz;
  const inHemisphere = dn >= MIN_PDC_NORMAL_DOT;

  if (!inHemisphere) {
    const horiz = Math.hypot(du, dv);
    if (horiz > 1e-8) {
      const scale = CLAMPED_TANGENT_LEN / horiz;
      du *= scale;
      dv *= scale;
    } else {
      du = CLAMPED_TANGENT_LEN;
      dv = 0;
    }
    dn = MIN_PDC_NORMAL_DOT;
  }

  const horizOut = Math.hypot(du, dv);
  return {
    yaw: Math.atan2(dv, du),
    elev: Math.atan2(dn, horizOut),
    inHemisphere,
  };
}
