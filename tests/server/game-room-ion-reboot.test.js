import { describe, it, expect, beforeEach } from 'vitest';
import { GameRoom, REPLAY_EVENT_TYPES } from '../../src/server/game-room.js';
import {
  getHyperspaceRestrictions,
  beginIonSurgeReboot,
  HYPERSPACE_REBOOT_TOTAL_SEC,
  HYPERSPACE_DAMAGED_TOTAL_SEC,
} from '../../src/systems/hyperspace.js';
import {
  ION_SURGE_WARNING_SEC,
  ION_SCRAMBLE_ALERT_SEC,
} from '../../src/world/sector-generator.js';

const DT = 1 / 60;

function captureEvents(room, store) {
  const orig = room.emitEvent.bind(room);
  room.emitEvent = (ev) => { store.push(ev); return orig(ev); };
}

function stepFor(room, seconds) {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) room.step(DT);
}

// Long steps: the sector's gravity wells drift a resting ship out of the cloud after ~15 s,
// so pin alpha back at the nebula centre before every step.
function stepParkedFor(room, seconds) {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    const alpha = room.ships.alpha;
    alpha.body.pos = { x: -2200, y: 0, z: 0 };
    alpha.body.vel = { x: 0, y: 0, z: 0 };
    room.step(DT);
  }
}

describe('GameRoom — ion surge reboot, scramble alert & warning (WI-4b)', () => {
  let room;
  let events;
  let nebula;

  beforeEach(() => {
    room = new GameRoom({ id: 'ion_reboot_room', seed: 42, aiEnabled: false });
    events = [];
    room.startMatch(42);
    captureEvents(room, events);
    nebula = room.sector.ionNebulae[0];
    nebula.pos = { x: -2200, y: 0, z: 0 };
    nebula.surgeTimer = nebula.surgeInterval - DT / 2;
    // Park every other nebula far away and idle
    for (const n of room.sector.ionNebulae) {
      if (n !== nebula) { n.pos = { x: 9000, y: 9000, z: 0 }; n.surgeTimer = 0; }
    }
    room.ships.omega.body.pos = { x: 4000, y: 4000, z: 0 };
    room.ships.omega.body.vel = { x: 0, y: 0, z: 0 };
    room.ships.alpha.body.pos = { x: -2200, y: 0, z: 0 };
    room.ships.alpha.body.vel = { x: 0, y: 0, z: 0 };
  });

  it('does not register the HUD-only events as replay events', () => {
    expect(REPLAY_EVENT_TYPES.has('ion_reboot_complete')).toBe(false);
    expect(REPLAY_EVENT_TYPES.has('ion_surge_warning')).toBe(false);
  });

  it('a surge puts an inside ship into an ion_surge reboot', () => {
    const alpha = room.ships.alpha;
    room.step(DT);
    expect(alpha.hyperspace.state).toBe('rebooting');
    expect(alpha.hyperspace.rebootCause).toBe('ion_surge');
    expect(alpha.hyperspace.pendingIonScrambleTiles.length).toBeGreaterThan(0);
    expect(alpha.sensorsOnline).toBe(false);
    expect(alpha.weaponsOnline).toBe(false);
    // the unaffected ship is untouched
    expect(room.ships.omega.hyperspace.state).toBe('ready');
  });

  it('cancels hyperspace charging when surged', () => {
    const alpha = room.ships.alpha;
    alpha.hyperspace.state = 'charging';
    alpha.hyperspace.charge = 0.6;
    room.step(DT);
    expect(alpha.hyperspace.state).toBe('rebooting');
    expect(alpha.hyperspace.charge).toBe(0);
  });

  it('reboot restrictions match a hyperspace jump reboot at 1s, 5s and 7.05s', () => {
    const alpha = room.ships.alpha;
    const ref = { hyperspace: { state: 'rebooting', rebootTimer: 0, rebootCause: 'hyperspace' } };
    room.step(DT);
    expect(alpha.hyperspace.state).toBe('rebooting');

    const check = (seconds) => {
      alpha.hyperspace.rebootTimer = seconds;
      ref.hyperspace.rebootTimer = seconds;
      expect(getHyperspaceRestrictions(alpha)).toEqual(getHyperspaceRestrictions(ref));
    };
    check(1.0);
    expect(getHyperspaceRestrictions(alpha).externalViewsOnline).toBe(false);
    check(5.0);
    expect(getHyperspaceRestrictions(alpha).enginesOnline).toBe(true);
    expect(getHyperspaceRestrictions(alpha).weaponsOnline).toBe(false);

    // Real progression: healthy drive completes in 7 s; damaged (0 HP) takes HYPERSPACE_DAMAGED_TOTAL_SEC (8.5 s)
    alpha.hyperspace.rebootTimer = 0;
    alpha.hyperspace.health = 100;
    alpha.hyperspace.state = 'rebooting';
    nebula.surgeTimer = 0;
    stepFor(room, HYPERSPACE_REBOOT_TOTAL_SEC + 0.1);
    expect(alpha.hyperspace.state).toBe('ready');
    expect(getHyperspaceRestrictions(alpha).weaponsOnline).toBe(true);

    alpha.hyperspace.rebootTimer = 0;
    alpha.hyperspace.health = 0;
    alpha.hyperspace.state = 'rebooting';
    nebula.surgeTimer = 0;
    stepFor(room, HYPERSPACE_REBOOT_TOTAL_SEC + 0.1);
    expect(alpha.hyperspace.state).toBe('rebooting');
    expect(getHyperspaceRestrictions(alpha).weaponsOnline).toBe(false);
    stepFor(room, HYPERSPACE_DAMAGED_TOTAL_SEC - HYPERSPACE_REBOOT_TOTAL_SEC);
    expect(alpha.hyperspace.state).toBe('ready');
    expect(getHyperspaceRestrictions(alpha).weaponsOnline).toBe(true);
  });

  it('on completion sets ionScrambleAlert, emits ion_reboot_complete and clears after 5s', () => {
    const alpha = room.ships.alpha;
    room.step(DT);
    const surge = events.find(e => e.type === 'ion_surge');
    const tiles = surge.scrambledTiles.alpha;
    expect(tiles.length).toBeGreaterThan(0);
    expect(alpha.ionScrambleAlert).toBeNull();

    stepFor(room, HYPERSPACE_REBOOT_TOTAL_SEC + 0.1);
    expect(alpha.hyperspace.state).toBe('ready');
    const done = events.find(e => e.type === 'ion_reboot_complete');
    expect(done).toBeTruthy();
    expect(done.shipId).toBe('alpha');
    expect(done.tiles).toEqual(tiles);
    expect(alpha.ionScrambleAlert.tiles).toEqual(tiles);
    expect(alpha.ionScrambleAlert.remaining).toBeGreaterThan(0);
    expect(alpha.ionScrambleAlert.remaining).toBeLessThanOrEqual(ION_SCRAMBLE_ALERT_SEC);
    expect(alpha.hyperspace.pendingIonScrambleTiles).toEqual([]);

    const snap = room.getSnapshot();
    expect(snap.ships.alpha.ionScrambleAlert.tiles).toEqual(tiles);

    stepFor(room, ION_SCRAMBLE_ALERT_SEC + 0.1);
    expect(alpha.ionScrambleAlert).toBeNull();
    expect(room.getSnapshot().ships.alpha.ionScrambleAlert).toBeNull();
  });

  it('a second surge mid-reboot restarts the timer and merges tiles', () => {
    const alpha = room.ships.alpha;
    room.step(DT);
    stepFor(room, 3.0);
    expect(alpha.hyperspace.rebootTimer).toBeGreaterThan(2.5);
    const first = alpha.hyperspace.pendingIonScrambleTiles.map(t => ({ ...t }));

    const added = [{ row: 9, col: 13 }, { ...first[0] }];
    expect(beginIonSurgeReboot(alpha, added)).toBe(true);
    expect(alpha.hyperspace.rebootTimer).toBe(0);
    expect(alpha.hyperspace.rebootCause).toBe('ion_surge');
    const merged = alpha.hyperspace.pendingIonScrambleTiles;
    expect(merged.some(t => t.row === 9 && t.col === 13)).toBe(true);
    const dupes = merged.filter(t => t.row === first[0].row && t.col === first[0].col);
    expect(dupes.length).toBe(1);
    for (const t of first) {
      expect(merged.some(m => m.row === t.row && m.col === t.col)).toBe(true);
    }
  });

  it('immune ships (jumping / wormhole transit) get no reboot', () => {
    const alpha = room.ships.alpha;
    alpha.hyperspace.state = 'jumping';
    room.step(DT);
    expect(alpha.hyperspace.state).toBe('jumping');
    expect(alpha.hyperspace.rebootCause).toBe('hyperspace');
    expect(beginIonSurgeReboot(alpha, [{ row: 1, col: 1 }])).toBe(false);

    alpha.hyperspace.state = 'ready';
    alpha.wormhole.state = 'transit';
    nebula.surgeTimer = nebula.surgeInterval - DT / 2;
    room.step(DT);
    expect(alpha.hyperspace.state).toBe('ready');
  });

  describe('surge warning', () => {
    beforeEach(() => {
      nebula.surgeTimer = nebula.surgeInterval - ION_SURGE_WARNING_SEC - DT * 5;
    });

    it('warns relative to the current random interval, not a fixed 12 s', () => {
      const alpha = room.ships.alpha;
      nebula.surgeInterval = 30;
      nebula.surgeTimer = 0;
      // No warning until 30 - 3.5 = 26.5 s (a fixed 12 s schedule would have warned at 8.5 s)
      stepParkedFor(room, 20);
      expect(events.filter(e => e.type === 'ion_surge_warning' && e.nebulaId === nebula.id).length).toBe(0);
      stepParkedFor(room, 7); // 27 s elapsed: inside the 3.5 s warning window before the 30 s surge
      const warns = events.filter(e => e.type === 'ion_surge_warning' && e.nebulaId === nebula.id);
      expect(warns.length).toBe(1);
      expect(warns[0].timeToSurge).toBeLessThanOrEqual(ION_SURGE_WARNING_SEC + 1e-6);
      expect(alpha.ionSurgeWarning.nebulaId).toBe(nebula.id);
      expect(events.some(e => e.type === 'ion_surge' && e.nebulaId === nebula.id)).toBe(false);
    });

    it('emits ion_surge_warning exactly once when the timer crosses interval - 3.5', () => {
      const alpha = room.ships.alpha;
      room.step(DT);
      expect(alpha.ionSurgeWarning).toBeNull();
      expect(events.filter(e => e.type === 'ion_surge_warning').length).toBe(0);

      stepFor(room, 0.5);
      const warns = events.filter(e => e.type === 'ion_surge_warning');
      expect(warns.length).toBe(1);
      expect(warns[0].shipId).toBe('alpha');
      expect(warns[0].nebulaId).toBe(nebula.id);
      expect(warns[0].timeToSurge).toBeLessThanOrEqual(ION_SURGE_WARNING_SEC + 1e-6);
      expect(alpha.ionSurgeWarning.nebulaId).toBe(nebula.id);

      const snap = room.getSnapshot();
      expect(snap.ships.alpha.ionSurgeWarning.nebulaId).toBe(nebula.id);
      expect(snap.ships.alpha.hyperspace.rebootCause).toBe('hyperspace');

      stepFor(room, 1.0);
      expect(events.filter(e => e.type === 'ion_surge_warning').length).toBe(1);

      // warning ends after the surge; a new cycle warns again
      stepFor(room, ION_SURGE_WARNING_SEC);
      expect(events.some(e => e.type === 'ion_surge')).toBe(true);
      expect(alpha.ionSurgeWarning).toBeNull();
      stepParkedFor(room, nebula.surgeInterval);
      expect(events.filter(e => e.type === 'ion_surge_warning').length).toBe(2);
    });

    it('also warns a ship that enters the nebula during the warning', () => {
      const alpha = room.ships.alpha;
      alpha.body.pos = { x: 0, y: 4500, z: 0 };
      stepFor(room, 0.5);
      expect(alpha.ionSurgeWarning).toBeNull();
      expect(events.filter(e => e.type === 'ion_surge_warning').length).toBe(0);

      alpha.body.pos = { x: -2200, y: 0, z: 0 };
      room.step(DT);
      const warns = events.filter(e => e.type === 'ion_surge_warning');
      expect(warns.length).toBe(1);
      expect(alpha.ionSurgeWarning).not.toBeNull();
    });

    it('voiceStation follows getClaxxonStation (helm, then weapons fallback, else null)', () => {
      room.addPlayer('H', 'Helm');
      room.joinStation('H', 'alpha', 'helm');
      room.step(DT * 6 + 0.5);
      let warn = events.find(e => e.type === 'ion_surge_warning');
      expect(warn.voiceStation).toBe('helm');
      expect(warn.voiceStation).toBe(room.getClaxxonStation('alpha'));
    });

    it('falls back to weapons when only weapons is human', () => {
      room.addPlayer('W', 'Gunner');
      room.joinStation('W', 'alpha', 'weapons');
      stepFor(room, 0.5);
      const warn = events.find(e => e.type === 'ion_surge_warning');
      expect(warn.voiceStation).toBe('weapons');
    });

    it('voiceStation is null when the ship is AI-crewed only', () => {
      stepFor(room, 0.5);
      const warn = events.find(e => e.type === 'ion_surge_warning');
      expect(warn.voiceStation).toBeNull();
    });

    it('a destroyed ship has no stale warning or inNebula', () => {
      const alpha = room.ships.alpha;
      stepFor(room, 0.5);
      expect(alpha.ionSurgeWarning).not.toBeNull();
      alpha.destroyed = true;
      room.step(DT);
      expect(alpha.ionSurgeWarning).toBeNull();
      expect(alpha.inNebula).toBe(false);
    });
  });

  it('restartMatch clears the alert, warning and reboot state', () => {
    const alpha = room.ships.alpha;
    room.step(DT);
    stepFor(room, HYPERSPACE_REBOOT_TOTAL_SEC + 0.1);
    alpha.ionSurgeWarning = { nebulaId: 'x', timeToSurge: 1 };
    expect(alpha.ionScrambleAlert).not.toBeNull();
    room.restartMatch(7);
    const fresh = room.ships.alpha;
    expect(fresh.ionScrambleAlert).toBeNull();
    expect(fresh.ionSurgeWarning).toBeNull();
    expect(fresh._ionWarnKey).toBeUndefined();
    expect(fresh.hyperspace.pendingIonScrambleTiles).toEqual([]);
    expect(fresh.hyperspace.rebootCause).toBe('hyperspace');
    expect(fresh.hyperspace.state).toBe('ready');
  });
});
