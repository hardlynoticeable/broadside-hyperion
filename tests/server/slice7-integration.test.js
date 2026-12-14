import { describe, it, expect, beforeEach } from 'vitest';
import { GameRoom, REPLAY_EVENT_TYPES } from '../../src/server/game-room.js';
import { shipPointHit } from '../../src/physics/hull-shape.js';
import { SoundSynth } from '../../public/js/sound-synth.js';
import { BroadsideClient } from '../../public/js/main.js';
import { SpaceRenderer } from '../../public/js/renderer.js';

const DT = 1 / 60;

function createRoom(seed = 4242, drydock = undefined) {
  const room = new GameRoom({ id: 'slice7_test', seed, aiEnabled: false, drydock });
  room.startMatch(seed);
  const events = [];
  const origEmit = room.emitEvent.bind(room);
  room.emitEvent = (ev) => {
    events.push(ev);
    return origEmit(ev);
  };
  return { room, events };
}

function isolateSector(room, { asteroids = [], fragments = [], wells = [] } = {}) {
  room.sector.asteroids = asteroids;
  room.sector.asteroidFragments = fragments;
  room.sector.dynamicDebrisChunks = [];
  room.sector.gravityWells = wells;
  room.sector.debrisFields = [];
  room.sector.munitionsDerelict = null;
  room.sector.ionNebulae = [];
}

function makeMockAudioContext() {
  const created = { oscs: [], filters: [], gains: [], buffers: [] };
  const param = (v = 0) => ({
    value: v,
    setValueAtTime() {},
    linearRampToValueAtTime() {},
    exponentialRampToValueAtTime() {},
    setTargetAtTime() {},
  });
  const node = (extra = {}) => ({
    connect() {},
    disconnect() {},
    ...extra,
  });
  const ctx = {
    currentTime: 10,
    sampleRate: 44100,
    destination: node(),
    createGain: () => {
      const g = node({ gain: param(1) });
      created.gains.push(g);
      return g;
    },
    createOscillator: () => {
      const o = node({ type: 'sine', frequency: param(440), start() {}, stop() {} });
      created.oscs.push(o);
      return o;
    },
    createBiquadFilter: () => {
      const f = node({ type: 'lowpass', frequency: param(400), Q: param(1) });
      created.filters.push(f);
      return f;
    },
    createBuffer: (ch, len, sr) => ({
      numberOfChannels: ch,
      length: len,
      sampleRate: sr,
      getChannelData: () => new Float32Array(len),
    }),
    createBufferSource: () => {
      const b = node({ buffer: null, loop: false, playbackRate: param(1), start() {}, stop() {} });
      created.buffers.push(b);
      return b;
    },
  };
  return { ctx, created };
}

describe('Slice 7B — Compound Hulls, 3D Collision Scraping & Kinetic Hazards', () => {
  describe('Shield-down compound hull gap threading', () => {
    it('blocks shots in Nebulon-B neck gap when shields are UP, and threads the gap when shields are DOWN', () => {
      const { room, events } = createRoom(1111);
      isolateSector(room);
      const target = room.ships.omega;
      target.body.pos = { x: 0, y: 0, z: 0 };
      target.body.vel = { x: 0, y: 0, z: 0 };
      target.body.angle = 0;
      target.body.pitch = 0;
      target.body.rollAngle = 0;
      target.body.rollState = 0;

      // Local point (65, 0, -28) is inside Nebulon-B outer shieldCapsule (r=62)
      // but cleanly in the open gap beneath the neck / ahead of the ventral spar.
      const gapPos = { x: 65, y: 0, z: -28 };
      expect(shipPointHit(target.body, gapPos, 6, { hullOnly: false })).toBe(true);
      expect(shipPointHit(target.body, gapPos, 6, { hullOnly: true })).toBe(false);

      // 1) Shields UP: shot should hit shield and be consumed
      const preShieldFore = target.shields.hp.fore;
      const preShieldPort = target.shields.hp.port;
      const preShieldStbd = target.shields.hp.starboard;
      const preShieldAft = target.shields.hp.aft;
      room.projectiles = [{
        id: 'laser_shield_block',
        type: 'laser',
        shooterId: 'alpha',
        pos: { ...gapPos },
        vel: { x: 0, y: 0, z: 0 },
        radius: 6,
        damage: 25,
        shieldMultiplier: 2.0,
        lifetime: 2,
      }];
      room.step(DT);
      expect(events.some((e) => e.type === 'laser_hit' && e.targetId === 'omega')).toBe(true);
      expect(room.projectiles[0]?.destroyed).toBe(true);
      room.step(DT);
      expect(room.projectiles.length).toBe(0);
      const totalShieldAfter = target.shields.hp.fore + target.shields.hp.port + target.shields.hp.starboard + target.shields.hp.aft;
      expect(totalShieldAfter).toBeLessThan(preShieldFore + preShieldPort + preShieldStbd + preShieldAft);

      // 2) Shields DOWN: shot in the neck gap threads cleanly through without hitting hull
      events.length = 0;
      target.shields.hp.fore = 0;
      target.shields.hp.aft = 0;
      target.shields.hp.port = 0;
      target.shields.hp.starboard = 0;
      target.shields.emitterHealth.fore = 0;
      target.shields.emitterHealth.aft = 0;
      target.shields.emitterHealth.port = 0;
      target.shields.emitterHealth.starboard = 0;
      const hullBefore = target.hullHp;

      room.projectiles = [{
        id: 'laser_gap_thread',
        type: 'laser',
        shooterId: 'alpha',
        pos: { ...gapPos },
        vel: { x: 120, y: 0, z: 0 },
        radius: 6,
        damage: 25,
        shieldMultiplier: 2.0,
        lifetime: 2,
      }];
      room.step(DT);
      expect(events.some((e) => e.type === 'laser_hit')).toBe(false);
      expect(target.hullHp).toBe(hullBefore);
      expect(room.projectiles.some((p) => p.id === 'laser_gap_thread' && !p.destroyed)).toBe(true);

      // 3) Shields DOWN + shot hitting solid bow pod (110, 0, 18) DOES hit hull
      events.length = 0;
      room.projectiles = [{
        id: 'laser_bow_hit',
        type: 'laser',
        shooterId: 'alpha',
        pos: { x: 110, y: 0, z: 18 },
        vel: { x: 0, y: 0, z: 0 },
        radius: 6,
        damage: 25,
        shieldMultiplier: 2.0,
        lifetime: 2,
      }];
      room.step(DT);
      expect(events.some((e) => e.type === 'laser_hit' && e.targetId === 'omega')).toBe(true);
      expect(target.hullHp).toBeLessThan(hullBefore);
    });
  });

  describe('3D collision torque & hull_scrape emission with cooldowns', () => {
    it('emits hull_scrape on oblique ship-ship contact and respects 0.25s spark & 1.2s groan cooldowns', () => {
      const { room, events } = createRoom(2222);
      isolateSector(room);
      const a = room.ships.alpha;
      const o = room.ships.omega;
      a.body.angle = 0;
      o.body.angle = 0;
      a.body.pitch = 0;
      o.body.pitch = 0;

      expect(REPLAY_EVENT_TYPES.has('hull_scrape')).toBe(true);

      const scrapeEvents = [];
      for (let t = 0; t < 100; t++) {
        // Keep ships in light overlapping side-by-side contact with relative tangential speed > 15 m/s
        a.body.pos = { x: 0, y: 0, z: 0 };
        o.body.pos = { x: 0, y: 110, z: 0 };
        a.body.vel = { x: 60, y: 2, z: 0 };
        o.body.vel = { x: -20, y: -2, z: 0 };
        events.length = 0;
        room.step(DT);
        for (const ev of events) {
          if (ev.type === 'hull_scrape') {
            scrapeEvents.push({ time: room.sector.time, ev });
          }
        }
      }

      // Over 100 ticks (~1.67s), spark cooldown (0.25s) should allow ~6-7 emissions, not 100
      expect(scrapeEvents.length).toBeGreaterThanOrEqual(5);
      expect(scrapeEvents.length).toBeLessThanOrEqual(8);

      const first = scrapeEvents[0].ev;
      expect(first.shipIds).toEqual(['alpha', 'omega']);
      expect(first.speed).toBeGreaterThan(15);
      expect(first.pos).toBeDefined();
      expect(first.normal).toBeDefined();
      expect(first.tangentVel).toBeDefined();
      expect(first.playGroan).toBe(true);

      // Verify spark spacing >= 0.25s - epsilon
      for (let i = 1; i < scrapeEvents.length; i++) {
        expect(scrapeEvents[i].time - scrapeEvents[i - 1].time).toBeGreaterThanOrEqual(0.249);
      }

      // Verify groan cooldown (1.2s): first and last (>= 1.2s later) have playGroan: true, intermediate have false
      const groans = scrapeEvents.filter((s) => s.ev.playGroan);
      expect(groans.length).toBe(2);
      expect(groans[1].time - groans[0].time).toBeGreaterThanOrEqual(1.19);
    });

    it('emits hull_scrape even when vClosing <= 0 (continuous tangential sliding contact)', () => {
      const { room, events } = createRoom(3333);
      isolateSector(room);
      const a = room.ships.alpha;
      const o = room.ships.omega;
      a.body.pos = { x: 0, y: 0, z: 0 };
      o.body.pos = { x: 0, y: 110, z: 0 };
      // Slightly separating along normal (y), fast tangential along x
      a.body.vel = { x: 50, y: -1, z: 0 };
      o.body.vel = { x: 0, y: 1, z: 0 };
      a.body.angle = 0;
      o.body.angle = 0;

      room.step(DT);
      const scrape = events.find((e) => e.type === 'hull_scrape');
      expect(scrape).toBeTruthy();
      expect(scrape.speed).toBeGreaterThan(15);
      expect(scrape.playGroan).toBe(true);
    });

    it('applies 3D rotational torque (pitch/roll) and emits hull_scrape on oblique ship-asteroid contact', () => {
      const { room, events } = createRoom(4444);
      const ast = {
        id: 'ast_scrape_1',
        pos: { x: 80, y: 20, z: 45 },
        radius: 50,
        hp: 500,
        maxHp: 500,
      };
      isolateSector(room, { asteroids: [ast] });

      const ship = room.ships.alpha;
      ship.body.pos = { x: 0, y: 0, z: 0 };
      ship.body.angle = 0;
      ship.body.pitch = 0;
      ship.body.rollAngle = 0;
      ship.body.vel = { x: 45, y: 60, z: 25 };
      ship.body.omega = 0;
      ship.body.pitchOmega = 0;
      ship.body.rollOmega = 0;

      room.step(DT);

      const scrape = events.find((e) => e.type === 'hull_scrape');
      expect(scrape).toBeTruthy();
      expect(scrape.shipIds).toEqual(['alpha']);
      expect(scrape.speed).toBeGreaterThan(15);
      // Contact offset in +Z induces 3D pitchOmega via apply3DRotationalImpulse
      expect(Math.abs(ship.body.pitchOmega) + Math.abs(ship.body.rollOmega)).toBeGreaterThan(0);
    });
  });

  describe('Ore-vein thermal cleaving & Roche tidal shattering', () => {
    it('passes pinpointThermal for laser hits on asteroid ore veins and attaches oreCleave to asteroid_hit', () => {
      const { room, events } = createRoom(5555);
      const ast = {
        id: 'ast_ore_1',
        pos: { x: 0, y: 0, z: 0 },
        radius: 100,
        hp: 250,
        maxHp: 250,
        oreVeins: [{ angle: 0, type: 'crystalline' }],
      };
      isolateSector(room, { asteroids: [ast] });

      room.projectiles = [{
        id: 'laser_vein',
        type: 'laser',
        shooterId: 'alpha',
        pos: { x: 100, y: 0, z: 0 },
        vel: { x: 0, y: 0, z: 0 },
        radius: 6,
        damage: 20,
        lifetime: 2,
      }];
      room.step(DT);

      const hitEv = events.find((e) => e.type === 'asteroid_hit' && e.asteroidId === 'ast_ore_1');
      expect(hitEv).toBeTruthy();
      expect(hitEv.oreCleave).toEqual({ hit: true, veinType: 'crystalline', angle: 0 });
      // 20 * 2.5 = 50 damage
      expect(ast.hp).toBe(200);
    });

    it('shatters asteroids inside a gravity well Roche limit during GameRoom.step()', () => {
      const { room, events } = createRoom(6666);
      const well = {
        id: 'bh_roche',
        pos: { x: 0, y: 0, z: 0 },
        x: 0,
        y: 0,
        mass: 1e7,
        radius: 80,
        pullRadius: 1200,
        rocheRadius: 280,
      };
      const ast = {
        id: 'ast_roche_1',
        pos: { x: 200, y: 0, z: 0 },
        radius: 60,
        hp: 300,
        maxHp: 300,
      };
      isolateSector(room, { asteroids: [ast], wells: [well] });

      room.step(DT);

      expect(ast.destroyed).toBe(true);
      const ev = events.find((e) => e.type === 'asteroid_destroyed' && e.asteroidId === 'ast_roche_1');
      expect(ev).toBeTruthy();
      expect(ev.cause).toBe('roche_tidal');
      expect(ev.wellId).toBe('bh_roche');
      expect(room.sector.asteroidFragments.length).toBeGreaterThan(0);
      expect(room.sector.dynamicDebrisChunks.length).toBeGreaterThan(0);
    });
  });

  describe('Client audio & renderer FX wiring', () => {
    it('SoundSynth.playHullScrape gates on muted/battleEndedFn and synthesizes oscillators + bandpass noise', () => {
      const synth = new SoundSynth();
      const { ctx, created } = makeMockAudioContext();
      synth.ctx = ctx;
      synth.initContext = () => ctx;

      synth.muted = true;
      expect(synth.playHullScrape(0.8)).toBe(false);
      synth.muted = false;

      synth.battleEndedFn = () => true;
      expect(synth.playHullScrape(0.8)).toBe(false);
      synth.battleEndedFn = () => false;

      expect(synth.playHullScrape(0.8)).toBe(true);
      // 3 groan oscillators + 1 LFO + 1 noise source + bandpass & lowpass filters
      expect(created.oscs.length).toBeGreaterThanOrEqual(3);
      expect(created.filters.some((f) => f.type === 'bandpass')).toBe(true);
      expect(created.buffers.length).toBeGreaterThanOrEqual(1);
    });

    it('BroadsideClient.playWeaponEventSound plays hull_scrape at 1.0 for own ship, 0.35 within 1500m, and skips otherwise', () => {
      const calls = [];
      const fakeClient = {
        team: 'alpha',
        currentSnapshot: {
          ships: {
            alpha: { pos: { x: 0, y: 0, z: 0 } },
            omega: { pos: { x: 500, y: 0, z: 0 } },
          },
        },
        _getMyShipPos: BroadsideClient.prototype._getMyShipPos,
        _getShipHullClass: () => 'nebulon_b',
        playIonOrDerelictEventSound: () => false,
        sound: {
          playAtVolume(vol, fn) {
            calls.push({ vol });
            return fn();
          },
          playHullScrape(intensity) {
            calls[calls.length - 1].intensity = intensity;
          },
        },
      };

      // playGroan: false -> skip
      BroadsideClient.prototype.playWeaponEventSound.call(fakeClient, {
        type: 'hull_scrape',
        shipIds: ['alpha'],
        pos: { x: 0, y: 0, z: 0 },
        speed: 80,
        playGroan: false,
      });
      expect(calls.length).toBe(0);

      // own ship -> vol 1.0
      BroadsideClient.prototype.playWeaponEventSound.call(fakeClient, {
        type: 'hull_scrape',
        shipIds: ['alpha'],
        pos: { x: 0, y: 0, z: 0 },
        speed: 80,
        playGroan: true,
      });
      expect(calls.length).toBe(1);
      expect(calls[0].vol).toBe(1.0);
      expect(calls[0].intensity).toBeCloseTo(0.5, 5);

      // enemy ship within 1500m -> vol 0.35
      BroadsideClient.prototype.playWeaponEventSound.call(fakeClient, {
        type: 'hull_scrape',
        shipIds: ['omega'],
        pos: { x: 1000, y: 0, z: 0 },
        speed: 160,
        playGroan: true,
      });
      expect(calls.length).toBe(2);
      expect(calls[1].vol).toBe(0.35);
      expect(calls[1].intensity).toBe(1);

      // enemy ship > 1500m -> skip
      BroadsideClient.prototype.playWeaponEventSound.call(fakeClient, {
        type: 'hull_scrape',
        shipIds: ['omega'],
        pos: { x: 2000, y: 0, z: 0 },
        speed: 100,
        playGroan: true,
      });
      expect(calls.length).toBe(2);
    });

    it('SpaceRenderer spawns directional hull_scrape sparks and oreCleave amber/cyan sparks', () => {
      const spawned = [];
      const fakeRenderer = {
        particles3D: [],
        fxParticles: [],
        explosions3D: [],
        _fxCount: (n) => n,
        _disposeParticle() {},
        _updateDebrisWormholeFlashes() {},
        _updateMuzzleFlashes() {},
        _ensureSparkInstancedMesh: () => null,
        spawnFlakMountMuzzleFlashes: () => [],
        spawnFlakMountSparks() {},
        spawnBreakupDustFromEvent() {},
        _spawnSparkParticle(px, py, pz, vx, vy, vz, rx, ry, rz, size, color, life) {
          spawned.push({ px, py, pz, vx, vy, vz, color, life });
        },
      };

      const scrapeEv = {
        type: 'hull_scrape',
        shipIds: ['alpha'],
        pos: { x: 10, y: 20, z: 5 },
        normal: { x: 0, y: 1, z: 0 },
        tangentVel: { x: 1, y: 0, z: 0 },
        speed: 100,
        playGroan: true,
      };
      SpaceRenderer.prototype.syncParticles3D.call(fakeRenderer, [scrapeEv], 0.016, false, {});
      expect(spawned.length).toBeGreaterThanOrEqual(6);
      expect(spawned.length).toBeLessThanOrEqual(10);
      expect(spawned.every((s) => [0xfef08a, 0xf97316, 0xffffff].includes(s.color))).toBe(true);
      // Biased along tangentVel (+X) and normal (+Y physics -> -Y three)
      const avgVx = spawned.reduce((acc, s) => acc + s.vx, 0) / spawned.length;
      const avgVy = spawned.reduce((acc, s) => acc + s.vy, 0) / spawned.length;
      expect(avgVx).toBeGreaterThan(0);
      expect(avgVy).toBeLessThan(0);

      spawned.length = 0;
      const cleaveEv = {
        type: 'asteroid_hit',
        asteroidId: 'ast_1',
        pos: { x: 0, y: 0, z: 0 },
        oreCleave: { hit: true, veinType: 'crystalline', angle: 0 },
      };
      SpaceRenderer.prototype.syncParticles3D.call(fakeRenderer, [cleaveEv], 0.016, false, {});
      expect(spawned.length).toBe(10);
      expect(spawned.every((s) => [0xfbbf24, 0x38bdf8, 0xffffff].includes(s.color))).toBe(true);
    });
  });
});
