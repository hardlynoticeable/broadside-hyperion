/**
 * BROADSIDE HYPERION — Spectator Camera Director
 *
 * Pure ES module (no Three.js or DOM dependencies) that computes target framing,
 * 3D rotated frustum fit, continuous background-biased orbit, and frame-rate
 * independent exponential smoothing for the Spectator View camera.
 *
 * Coordinate & projection conventions match SpaceRenderer.updateCamera3D:
 * - World snapshot (x, y, z) maps to Three.js (x, -y, z).
 * - PerspectiveCamera FOV = 45 deg, aspect = width / height.
 * - effectiveHeight = aspect < 1 ? height / max(0.55, aspect) : height.
 * - distance = (effectiveHeight / zoom) / (2 * tan(fov / 2)).
 * - Camera offset from lookAt target in Three.js space:
 *     offsetX =  sin(azimuth) * distance * sin(pitch)
 *     offsetY = -cos(azimuth) * distance * sin(pitch)
 *     offsetZ =  distance * cos(pitch)
 */

export const CAMERA_FOV_DEG = 45;
export const CAMERA_FOV_RAD = (CAMERA_FOV_DEG * Math.PI) / 180;
export const CAMERA_TAN_HALF_FOV = Math.tan(CAMERA_FOV_RAD / 2);

export const BASE_ORBIT_SPEED = 0.11; // rad/s
export const SLOWMO_ORBIT_SPEED = 0.45; // rad/s
export const BACKGROUND_BIAS_WEIGHT = 0.55;

export const BASE_PITCH_DEG = 32;
export const BREATH_PITCH_AMP_DEG = 5;
export const BREATH_PITCH_FREQ = 0.17;
export const SLOWMO_PITCH_RAD = (38 * Math.PI) / 180;

export const SHIP_PAD = 360;
export const SAFE_NDC = 0.72;
export const TORPEDO_PROXIMITY = 1600;

export const MIN_ZOOM = 0.04;
export const OVERVIEW_MAX_ZOOM = 0.55;
export const ENGAGEMENT_MAX_ZOOM = 0.65;
export const SLOWMO_MAX_ZOOM = 1.2;
export const SLOWMO_ZOOM_MULTIPLIER = 1.8;
export const DEFAULT_ZOOM = 0.22;

export const K_POS = 2.4;
export const K_ZOOM_IN = 0.85;
export const K_ZOOM_OUT = 1.25;
export const MAX_DT = 0.1;

function isValidPos(pos) {
  return Boolean(pos && Number.isFinite(pos.x) && Number.isFinite(pos.y));
}

function normalizePos(pos) {
  return {
    x: pos.x,
    y: pos.y,
    z: Number.isFinite(pos.z) ? pos.z : 0,
  };
}

function isShipDestroyed(ship) {
  return Boolean(ship.destroyed || (typeof ship.hullHp === 'number' && ship.hullHp <= 0));
}

function extractShips(shipsContainer) {
  if (!shipsContainer) return [];
  const entries = Array.isArray(shipsContainer)
    ? shipsContainer.map((ship, idx) => [String(ship?.id ?? ship?.team ?? idx), ship])
    : Object.entries(shipsContainer);

  const result = [];
  for (const [key, ship] of entries) {
    if (!ship || !isValidPos(ship.pos)) continue;
    result.push({
      key,
      id: ship.id ?? ship.team ?? key,
      team: ship.team ?? key,
      ship,
      pos: normalizePos(ship.pos),
      destroyed: isShipDestroyed(ship),
    });
  }
  return result;
}

function toIdSet(activeShipIds) {
  if (!activeShipIds) return new Set();
  if (activeShipIds instanceof Set) return activeShipIds;
  if (Array.isArray(activeShipIds)) return new Set(activeShipIds);
  return new Set();
}

function computeBoundingCenter(points) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
    if (pt.z < minZ) minZ = pt.z;
    if (pt.z > maxZ) maxZ = pt.z;
  }

  return {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    z: (minZ + maxZ) / 2,
  };
}

function collectNearbyTorpedoes(projectiles, framingShips, maxDist) {
  if (!Array.isArray(projectiles) || framingShips.length === 0) return [];
  const maxDistSq = maxDist * maxDist;
  const torps = [];

  for (const proj of projectiles) {
    if (!proj || proj.type !== 'torpedo' || !isValidPos(proj.pos)) continue;
    const p = normalizePos(proj.pos);
    for (const entry of framingShips) {
      const dx = p.x - entry.pos.x;
      const dy = p.y - entry.pos.y;
      const dz = p.z - entry.pos.z;
      if (dx * dx + dy * dy + dz * dz <= maxDistSq) {
        torps.push(p);
        break;
      }
    }
  }
  return torps;
}

export class SpectatorCameraDirector {
  /**
   * @param {object} [options]
   */
  constructor(options = {}) {
    this.options = { ...options };
    this.baseOrbitSpeed = Number.isFinite(options.baseOrbitSpeed) ? options.baseOrbitSpeed : BASE_ORBIT_SPEED;
    this.slowMoOrbitSpeed = Number.isFinite(options.slowMoOrbitSpeed) ? options.slowMoOrbitSpeed : SLOWMO_ORBIT_SPEED;
    this.biasWeight = Number.isFinite(options.biasWeight) ? options.biasWeight : BACKGROUND_BIAS_WEIGHT;
    this.shipPad = Number.isFinite(options.shipPad) ? options.shipPad : SHIP_PAD;
    this.safeNdc = Number.isFinite(options.safeNdc) ? options.safeNdc : SAFE_NDC;
    this.torpedoProximity = Number.isFinite(options.torpedoProximity) ? options.torpedoProximity : TORPEDO_PROXIMITY;
    this.minZoom = Number.isFinite(options.minZoom) ? options.minZoom : MIN_ZOOM;
    this.overviewMaxZoom = Number.isFinite(options.overviewMaxZoom) ? options.overviewMaxZoom : OVERVIEW_MAX_ZOOM;
    this.engagementMaxZoom = Number.isFinite(options.engagementMaxZoom) ? options.engagementMaxZoom : ENGAGEMENT_MAX_ZOOM;
    this.slowMoMaxZoom = Number.isFinite(options.slowMoMaxZoom) ? options.slowMoMaxZoom : SLOWMO_MAX_ZOOM;
    this.slowMoZoomMultiplier = Number.isFinite(options.slowMoZoomMultiplier)
      ? options.slowMoZoomMultiplier
      : SLOWMO_ZOOM_MULTIPLIER;
    this.kPos = Number.isFinite(options.kPos) ? options.kPos : K_POS;
    this.kZoomIn = Number.isFinite(options.kZoomIn) ? options.kZoomIn : K_ZOOM_IN;
    this.kZoomOut = Number.isFinite(options.kZoomOut) ? options.kZoomOut : K_ZOOM_OUT;

    this.reset();
  }

  /**
   * Resets internal camera smoothing and orbit state.
   */
  reset() {
    this.initialized = false;
    this.azimuth = Number.isFinite(this.options.initialAzimuth) ? this.options.initialAzimuth : 0;
    this.pitch = Number.isFinite(this.options.initialPitch)
      ? this.options.initialPitch
      : (BASE_PITCH_DEG * Math.PI) / 180;
    this.pos = { x: 0, y: 0, z: 0 };
    this.zoom = Number.isFinite(this.options.defaultZoom) ? this.options.defaultZoom : DEFAULT_ZOOM;
    this.elapsed = 0;
  }

  /**
   * Computes updated camera target position, zoom, and orbital angles for the current frame.
   *
   * @param {object} snapshot
   * @param {object} [engagementState]
   * @param {object} [viewport]
   * @param {number} [dt]
   * @returns {{ cameraPos: { x: number, y: number, z: number }, zoom: number, cameraAngles: { azimuth: number, pitch: number } }}
   */
  update(snapshot, engagementState, viewport, dt) {
    const safeDt = Math.min(Math.max(Number.isFinite(dt) ? dt : 0, 0), MAX_DT);
    const allShips = extractShips(snapshot?.ships);

    if (allShips.length === 0) {
      return {
        cameraPos: { x: this.pos.x, y: this.pos.y, z: this.pos.z },
        zoom: this.zoom,
        cameraAngles: { azimuth: this.azimuth, pitch: this.pitch },
      };
    }

    const livingShips = allShips.filter((s) => !s.destroyed);
    const destroyedShips = allShips.filter((s) => s.destroyed);
    const slowMoActive = Boolean(snapshot?.slowMoActive);
    const hasEngagements = Boolean(engagementState?.hasEngagements);

    let framingShips;
    let backgroundShips = [];
    let includeTorpedoes = true;
    let maxZoom;
    let zoomMultiplier = 1;

    if (slowMoActive) {
      framingShips = destroyedShips.length > 0
        ? destroyedShips
        : (livingShips.length > 0 ? livingShips : allShips);
      includeTorpedoes = false;
      maxZoom = this.slowMoMaxZoom;
      zoomMultiplier = this.slowMoZoomMultiplier;
    } else if (hasEngagements) {
      const activeIds = toIdSet(engagementState.activeShipIds);
      const engagedLiving = livingShips.filter(
        (s) => activeIds.has(s.key) || activeIds.has(s.id) || activeIds.has(s.team),
      );
      if (engagedLiving.length > 0) {
        framingShips = engagedLiving;
        backgroundShips = livingShips.filter((s) => !engagedLiving.includes(s));
      } else {
        framingShips = livingShips.length > 0 ? livingShips : allShips;
      }
      maxZoom = this.engagementMaxZoom;
    } else {
      framingShips = livingShips.length > 0 ? livingShips : allShips;
      maxZoom = this.overviewMaxZoom;
    }

    const framingPoints = framingShips.map((s) => s.pos);
    if (includeTorpedoes) {
      const nearbyTorps = collectNearbyTorpedoes(
        snapshot?.projectiles,
        framingShips,
        this.torpedoProximity,
      );
      for (const torpPos of nearbyTorps) {
        framingPoints.push(torpPos);
      }
    }

    const targetPos = computeBoundingCenter(framingPoints);

    // Advance elapsed time, pitch breathing, and variable-speed continuous orbit
    this.elapsed += safeDt;

    if (slowMoActive) {
      this.pitch = SLOWMO_PITCH_RAD;
      this.azimuth += this.slowMoOrbitSpeed * safeDt;
    } else {
      const breathDeg = BASE_PITCH_DEG + BREATH_PITCH_AMP_DEG * Math.sin(this.elapsed * BREATH_PITCH_FREQ);
      this.pitch = (breathDeg * Math.PI) / 180;

      let activeBiasWeight = 0;
      let preferredAz = 0;

      if (hasEngagements && backgroundShips.length > 0) {
        const engagementCenter = computeBoundingCenter(framingShips.map((s) => s.pos));
        let sumX = 0;
        let sumY = 0;
        for (const bg of backgroundShips) {
          sumX += bg.pos.x - engagementCenter.x;
          sumY += bg.pos.y - engagementCenter.y;
        }
        // In SpaceRenderer.updateCamera3D, camera offset is (sin(az), -cos(az)),
        // so forward ray from camera through target in snapshot (x, y) is (-sin(az), -cos(az)).
        // Aligning that ray with V_bg places background ships behind the engagement.
        if (Math.hypot(sumX, sumY) > 1e-3) {
          preferredAz = Math.atan2(-sumX, -sumY);
          activeBiasWeight = this.biasWeight;
        }
      }

      const omega = this.baseOrbitSpeed * (1 - activeBiasWeight * Math.cos(this.azimuth - preferredAz));
      this.azimuth += omega * safeDt;
    }

    // 3D Rotated Frustum Fit matching SpaceRenderer.updateCamera3D
    const viewW = Number.isFinite(viewport?.width) && viewport.width > 0 ? viewport.width : 1280;
    const viewH = Number.isFinite(viewport?.height) && viewport.height > 0 ? viewport.height : 720;
    const aspect = viewW / viewH;
    const effectiveHeight = aspect < 1 ? (viewH / Math.max(0.55, aspect)) : viewH;

    const sinAz = Math.sin(this.azimuth);
    const cosAz = Math.cos(this.azimuth);
    const sinP = Math.sin(this.pitch);
    const cosP = Math.cos(this.pitch);

    let requiredDist = 0;
    for (const pt of framingPoints) {
      // Map world (x, y, z) to Three.js (x, -y, z)
      const dx3 = pt.x - targetPos.x;
      const dy3 = -(pt.y - targetPos.y);
      const dz3 = pt.z - targetPos.z;

      // Project onto camera basis (right, camUp, forward) with world Z-up
      const xCam = dx3 * cosAz + dy3 * sinAz;
      const yCam = -dx3 * sinAz * cosP + dy3 * cosAz * cosP + dz3 * sinP;
      const zFwd = -dx3 * sinAz * sinP + dy3 * cosAz * sinP - dz3 * cosP;

      const depthOffset = -zFwd + this.shipPad;
      const distX = depthOffset + (Math.abs(xCam) + this.shipPad) / (this.safeNdc * CAMERA_TAN_HALF_FOV * aspect);
      const distY = depthOffset + (Math.abs(yCam) + this.shipPad) / (this.safeNdc * CAMERA_TAN_HALF_FOV);

      if (distX > requiredDist) requiredDist = distX;
      if (distY > requiredDist) requiredDist = distY;
    }

    let desiredZoom = requiredDist > 0
      ? effectiveHeight / (requiredDist * 2 * CAMERA_TAN_HALF_FOV)
      : maxZoom;

    if (!Number.isFinite(desiredZoom) || desiredZoom <= 0) {
      desiredZoom = DEFAULT_ZOOM;
    }
    desiredZoom *= zoomMultiplier;
    desiredZoom = Math.max(this.minZoom, Math.min(maxZoom, desiredZoom));

    // Snap on first valid frame, otherwise frame-rate independent exponential smoothing
    if (!this.initialized) {
      this.pos = { x: targetPos.x, y: targetPos.y, z: targetPos.z };
      this.zoom = desiredZoom;
      this.initialized = true;
    } else {
      const posAlpha = 1 - Math.exp(-this.kPos * safeDt);
      const kZoom = desiredZoom > this.zoom ? this.kZoomIn : this.kZoomOut;
      const zoomAlpha = 1 - Math.exp(-kZoom * safeDt);

      this.pos.x += (targetPos.x - this.pos.x) * posAlpha;
      this.pos.y += (targetPos.y - this.pos.y) * posAlpha;
      this.pos.z += (targetPos.z - this.pos.z) * posAlpha;
      this.zoom += (desiredZoom - this.zoom) * zoomAlpha;
    }

    return {
      cameraPos: { x: this.pos.x, y: this.pos.y, z: this.pos.z },
      zoom: this.zoom,
      cameraAngles: { azimuth: this.azimuth, pitch: this.pitch },
    };
  }
}
