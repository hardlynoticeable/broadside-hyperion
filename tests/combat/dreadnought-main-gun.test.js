import { describe, it, expect } from 'vitest';
import {
  WeaponSystem,
  applyRailgunImpact,
  RAILGUN_MAX_SLEW_RATE,
  RAILGUN_COOLDOWN_SEC,
} from '../../src/combat/weapons.js';
import { RigidBody } from '../../src/physics/rigid-body.js';
import { ShieldSystem } from '../../src/combat/shields.js';
import { HULL_CLASSES } from '../../src/physics/constants.js';
import { bodyToWorld, angleBetween } from '../../public/js/turret-math.js';
import { DREADNOUGHT_MAIN_GUN } from '../../public/js/yamato-spec.js';

const DT = 1 / 60;
const RPOWER = { weapons_railgun: 1, coolantMap: { weapons_railgun: 1 } };
const DEG = Math.PI / 180;

function makeShip(opts = {}) {
  const body = new RigidBody('dreadnought', opts);
  body.id = 'alpha';
  return { body, weapons: new WeaponSystem('dreadnought') };
}

function charged(weapons) {
  weapons.chargeProgress = 1;
}

describe('Dreadnought fixed main gun', () => {
  it('charges in 4.0 s at full power and coolant, not at 3.9 s', () => {
    const w = new WeaponSystem('dreadnought');
    w.startRailgunCharge();
    for (let i = 0; i < 233; i++) w.update(DT, RPOWER); // 3.88 s
    expect(w.chargeProgress).toBeLessThan(1);
    for (let i = 0; i < 8; i++) w.update(DT, RPOWER); // 4.02 s
    expect(w.chargeProgress).toBe(1);
  });

  it('damage is 1750 at power 1 and 2100 at power 1.2', () => {
    const { body, weapons } = makeShip();
    charged(weapons);
    expect(weapons.releaseRailgun(body, 0, 1.0, 0).damage).toBe(1750);
    weapons.railgunCooldown = 0;
    charged(weapons);
    expect(weapons.releaseRailgun(body, 0, 1.2, 0).damage).toBeCloseTo(2100, 6);
  });

  it('pre-charged unpowered shot counts as power 1.0', () => {
    const { body, weapons } = makeShip();
    charged(weapons);
    expect(weapons.releaseRailgun(body, 0, 0, 0).damage).toBe(1750);
  });

  it('clamps an aim 10 degrees off the nose to a 2 degree slug', () => {
    const { body, weapons } = makeShip();
    charged(weapons);
    const slug = weapons.releaseRailgun(body, 10 * DEG, 1, 0);
    const dir = { x: slug.vel.x, y: slug.vel.y, z: slug.vel.z };
    expect(angleBetween(dir, { x: 1, y: 0, z: 0 })).toBeCloseTo(2 * DEG, 6);
    expect(slug.mainGun).toBe(true);
    expect(slug.radius).toBe(9);
  });

  it('an aim inside the cone passes through unchanged', () => {
    const { body, weapons } = makeShip();
    charged(weapons);
    const slug = weapons.releaseRailgun(body, 1 * DEG, 1, 0);
    expect(slug.aimAngle).toBeCloseTo(1 * DEG, 9);
  });

  it('a jammed gun fires dead along the nose', () => {
    const { body, weapons } = makeShip({ angle: 0.5, pitch: 0.1 });
    weapons.railgunHardware.health = 10;
    weapons.updateRailgunTraverse(DT, body.angle, 0, RPOWER, body.pitch, 0);
    expect(weapons.railgunJammed).toBe(true);
    charged(weapons);
    const slug = weapons.releaseRailgun(body, 0.5 + 20 * DEG, 1, 0.1);
    const nose = bodyToWorld({ x: 1, y: 0, z: 0 }, body);
    expect(angleBetween(slug.vel, nose)).toBeLessThan(1e-6);
    const al = weapons.getMainGunAlignment(body, 0.5 + 20 * DEG, 0.1);
    expect(al.coneRad).toBe(0);
    expect(al.inCone).toBe(false);
  });

  it('the slug starts at the muzzle world position', () => {
    const { body, weapons } = makeShip({ x: 10, y: -20, z: 5, angle: 0.5, pitch: 0.2 });
    body.rollAngle = 0.3;
    charged(weapons);
    const slug = weapons.releaseRailgun(body, 0.5, 1, 0.2);
    const m = bodyToWorld({ x: DREADNOUGHT_MAIN_GUN.x, y: 0, z: DREADNOUGHT_MAIN_GUN.z }, body);
    expect(slug.pos.x).toBeCloseTo(10 + m.x, 9);
    expect(slug.pos.y).toBeCloseTo(-20 + m.y, 9);
    expect(slug.pos.z).toBeCloseTo(5 + m.z, 9);
  });

  it('inherits ship velocity like other railguns', () => {
    const { body, weapons } = makeShip({ vx: 30 });
    charged(weapons);
    const slug = weapons.releaseRailgun(body, 0, 1, 0);
    expect(slug.vel.x).toBeCloseTo(930, 6);
  });

  it('cooldown is 5.0 s and gates the next shot', () => {
    const { body, weapons } = makeShip();
    charged(weapons);
    weapons.releaseRailgun(body, 0, 1, 0);
    expect(weapons.railgunCooldown).toBe(5.0);
    charged(weapons);
    expect(weapons.releaseRailgun(body, 0, 1, 0)).toBeNull();
  });

  it('getMainGunAlignment reports error and cone', () => {
    const GENERIC_HULL = { mass: 1800, length: 60, width: 28, height: 18, armor: 75, maxHullHp: 1000, maxTorpedoes: 8 };
    const { body, weapons } = makeShip();
    const a = weapons.getMainGunAlignment(body, 10 * DEG, 0);
    expect(a.alignErr).toBeCloseTo(10 * DEG, 9);
    expect(a.inCone).toBe(false);
    expect(a.coneRad).toBeCloseTo(2 * DEG, 12);
    expect(weapons.getMainGunAlignment(body, 1 * DEG, 0).inCone).toBe(true);
    expect(new WeaponSystem(GENERIC_HULL).getMainGunAlignment(body, 0, 0)).toBeNull();
    expect(new WeaponSystem('frigate').getMainGunAlignment(body, 0, 0).coneRad).toBeCloseTo(9 * DEG, 12);
  });

  it('railgun traverse is fixed to the hull', () => {
    const { body, weapons } = makeShip({ angle: 1.0, pitch: 0.2 });
    const r = weapons.updateRailgunTraverse(DT, 1.0, 2.0, RPOWER, 0.2, 0.5);
    expect(r.railgunLocalAngle).toBe(0);
    expect(r.railgunLocalPitch).toBe(0);
    expect(r.railgunAngle).toBeCloseTo(1.0, 12);
    expect(r.railgunPitch).toBeCloseTo(0.2, 12);
    expect(r.railgunSlewRate).toBe(0);
    expect(body).toBeDefined();
  });

  it('kill math: one full-health hit', () => {
    const hit = (hullKey, hull) => {
      const shields = new ShieldSystem(hullKey);
      const target = { pos: { x: 0, y: 0 }, angle: 0, hullHp: hull };
      const slug = { damage: 1750, pos: { x: 50, y: 0 } };
      const res = applyRailgunImpact(slug, target, shields, null);
      return { hp: target.hullHp, overflow: res.overflow };
    };
    const c = hit('corvette', HULL_CLASSES.corvette.maxHullHp);
    expect(c.overflow).toBe(1750);
    expect(c.hp).toBe(0);
    const f = hit('frigate', HULL_CLASSES.frigate.maxHullHp);
    expect(f.overflow).toBe(1450);
    expect(f.hp).toBe(0);
    // Armor is not applied to railgun overflow by applyRailgunImpact: 2400 - (1750 - 260) = 910
    const d = hit('dreadnought', HULL_CLASSES.dreadnought.maxHullHp);
    expect(d.overflow).toBe(1490);
    expect(d.hp).toBe(910);
  });

  it('main-gun slugs are not deflected by debris', () => {
    const make = (mainGun) => {
      const p = {
        id: 's', type: 'railgun', shooterId: 'alpha',
        pos: { x: 0, y: 0, z: 0 }, vel: { x: 900, y: 0, z: 0 },
        radius: 9, lifetime: 5, damage: 1750,
      };
      if (mainGun) p.mainGun = true;
      return p;
    };
    const debris = { pos: { x: 10, y: 0, z: 0 }, radius: 20 };
    const w = new WeaponSystem('dreadnought');
    const normal = make(false);
    w.updateProjectiles([normal], DT, [], [], [], [debris]);
    expect(normal.deflected).toBe(true);
    const gun = make(true);
    w.updateProjectiles([gun], DT, [], [], [], [debris]);
    expect(gun.deflected).toBeUndefined();
    expect(gun.vel.x).toBe(900);
  });
});

describe('Generic rotating railgun & Nebulon-B Frigate fixed chin railgun', () => {
  it('generic turret-less hull keeps 1.2s charge, 250 dmg, 2.5s cooldown, 20 deg/s slew and center origin', () => {
    const GENERIC_HULL = { mass: 1800, length: 60, width: 28, height: 18, armor: 75, maxHullHp: 1000, maxTorpedoes: 8 };
    const w = new WeaponSystem(GENERIC_HULL);
    expect(w.mainGun).toBeNull();
    expect(w.chargeTime).toBe(1.2);
    expect(w.railgunBaseDamage).toBe(250);
    expect(w.railgunCooldownSec).toBe(RAILGUN_COOLDOWN_SEC);
    expect(RAILGUN_COOLDOWN_SEC).toBeCloseTo(2.5, 12);
    w.updateRailgunTraverse(DT, 0, 1, RPOWER, 0, 0);
    expect(w.railgunSlewRate).toBeCloseTo(RAILGUN_MAX_SLEW_RATE, 12);

    const body = new RigidBody(GENERIC_HULL, { x: 1, y: 2, z: 3 });
    body.id = 'alpha';
    w.chargeProgress = 1;
    const slug = w.releaseRailgun(body, 0.4, 1, 0.1);
    expect(slug.damage).toBe(250);
    expect(slug.radius).toBe(6);
    expect(slug.mainGun).toBeUndefined();
    expect(slug.pos).toEqual({ x: 1, y: 2, z: 3 });
    expect(slug.aimAngle).toBe(0.4);
    expect(w.railgunCooldown).toBeCloseTo(2.5, 12);
  });

  it('frigate fixed chin railgun uses 1.35s charge, 360 dmg, 2.5s cooldown, +/-9 deg cone, and isWaveMotionGun: false', () => {
    const w = new WeaponSystem('frigate');
    expect(w.mainGun.id).toBe('frigate_railgun');
    expect(w.mainGun.isWaveMotionGun).toBe(false);
    expect(w.chargeTime).toBe(1.35);
    expect(w.railgunBaseDamage).toBe(360);
    expect(w.railgunCooldownSec).toBe(2.5);
    w.updateRailgunTraverse(DT, 0, 1, RPOWER, 0, 0);
    expect(w.railgunSlewRate).toBe(0);

    const body = new RigidBody('frigate', { x: 1, y: 2, z: 3 });
    body.id = 'alpha';
    w.chargeProgress = 1;
    const slug = w.releaseRailgun(body, 15 * DEG, 1, 0);
    expect(slug.damage).toBe(360);
    expect(slug.radius).toBe(6);
    expect(slug.mainGun).toBeUndefined();
    expect(angleBetween(slug.vel, { x: 1, y: 0, z: 0 })).toBeCloseTo(9 * DEG, 5);
    expect(w.railgunCooldown).toBeCloseTo(2.5, 12);
  });
});
