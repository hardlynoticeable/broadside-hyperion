// Golden layout fixture captured before the sector hazards overhaul (PLAN.md WI-0). Positions must not change; nebula radius intentionally excluded.
// Asteroids too close to black holes are pushed radially out of the black-hole pull zone (PLAN.md WI-8, with a deterministic angular sweep and a per-asteroid PRNG as fallbacks), so the fixture's relocated asteroid positions were regenerated on 2026-11-17; the main RNG stream is untouched, so every other entity is unchanged.
import { describe, it, expect } from 'vitest';
import { generateSector } from '../../src/world/sector-generator.js';

// Values captured from generateSector(seed) with default options, rounded to 6 decimal places.
const GOLDEN = {
  12345: {
    asteroids: [
      {
        id: 'asteroid_0',
        pos: {
          x: -3482.426311,
          y: 346.735944,
          z: 0
        },
        radius: 103.742749
      },
      {
        id: 'asteroid_1',
        pos: {
          x: -210.06223,
          y: 987.952081,
          z: 260.66504
        },
        radius: 152.745847
      },
      {
        id: 'asteroid_2',
        pos: {
          x: 1386.573342,
          y: -1768.962405,
          z: -256.786671
        },
        radius: 103.600452
      },
      {
        id: 'asteroid_3',
        pos: {
          x: 192.8102,
          y: -1784.27154,
          z: -64.178334
        },
        radius: 170.878355
      },
      {
        id: 'asteroid_4',
        pos: {
          x: -439.064466,
          y: 2111.438772,
          z: 412.140793
        },
        radius: 73.070827
      },
      {
        id: 'asteroid_5',
        pos: {
          x: -564.29792,
          y: 2750.876996,
          z: -559.036174
        },
        radius: 105.591797
      },
      {
        id: 'asteroid_6',
        pos: {
          x: -2407.333394,
          y: -1831.371867,
          z: 103.692701
        },
        radius: 137.757653
      },
      {
        id: 'asteroid_7',
        pos: {
          x: 2060.2117,
          y: -696.060955,
          z: 787.213053
        },
        radius: 173.613898
      },
      {
        id: 'asteroid_8',
        pos: {
          x: -783.814713,
          y: -3806.178357,
          z: -244.660297
        },
        radius: 138.690305
      },
      {
        id: 'asteroid_9',
        pos: {
          x: 443.477878,
          y: -3001.551884,
          z: 69.240118
        },
        radius: 122.090696
      },
      {
        id: 'asteroid_10',
        pos: {
          x: 2863.217344,
          y: -1328.207705,
          z: 238.099209
        },
        radius: 152.75484
      },
      {
        id: 'asteroid_11',
        pos: {
          x: 182.676821,
          y: 2459.967304,
          z: -417.359485
        },
        radius: 169.364704
      },
      {
        id: 'asteroid_12',
        pos: {
          x: -1257.429348,
          y: -3109.591479,
          z: -94.338913
        },
        radius: 70.969058
      },
      {
        id: 'asteroid_13',
        pos: {
          x: -1588.901753,
          y: -1221.766561,
          z: 385.052301
        },
        radius: 86.955346
      },
      {
        id: 'asteroid_14',
        pos: {
          x: -110.405462,
          y: -1173.602119,
          z: -417.190737
        },
        radius: 134.400385
      },
      {
        id: 'asteroid_15',
        pos: {
          x: -437.055325,
          y: 750.125463,
          z: -20.149848
        },
        radius: 152.401152
      },
      {
        id: 'asteroid_16',
        pos: {
          x: -829.643379,
          y: -1059.686601,
          z: 355.106183
        },
        radius: 153.388348
      },
      {
        id: 'asteroid_17',
        pos: {
          x: -858.841354,
          y: -3219.161006,
          z: -217.457019
        },
        radius: 148.977656
      }
    ],
    gravityWells: [
      {
        id: 'singularity_0',
        pos: {
          x: 1070.919943,
          y: 1037.754262,
          z: 575.51903
        }
      },
      {
        id: 'singularity_1',
        pos: {
          x: 57.656995,
          y: 1425,
          z: -660.038952
        }
      }
    ],
    debrisFields: [
      {
        id: 'field_0',
        pos: {
          x: -1478.594429,
          y: -3393.529562,
          z: 294.370556
        },
        radius: 318.519504
      },
      {
        id: 'field_1',
        pos: {
          x: 1792.635262,
          y: -1605.426683,
          z: 340.073558
        },
        radius: 303.406226
      }
    ],
    munitionsDerelict: {
      pos: {
        x: 846.847959,
        y: 19.24832,
        z: 0
      },
      vel: {
        x: 1.311557,
        y: 1.035567,
        z: 0.974533
      }
    },
    ionNebulae: [
      {
        id: 'nebula_0',
        pos: {
          x: 149.191405,
          y: -3476.743175,
          z: 421.946498
        }
      }
    ],
  },
  42: {
    asteroids: [
      {
        id: 'asteroid_0',
        pos: {
          x: 1809.766938,
          y: -2411.46251,
          z: 0
        },
        radius: 119.311961
      },
      {
        id: 'asteroid_1',
        pos: {
          x: -897.147146,
          y: -173.101397,
          z: 670.128376
        },
        radius: 90.425791
      },
      {
        id: 'asteroid_2',
        pos: {
          x: -108.427094,
          y: 2150.371399,
          z: -322.514059
        },
        radius: 125.879592
      },
      {
        id: 'asteroid_3',
        pos: {
          x: -737.046525,
          y: -3811.406848,
          z: -101.380223
        },
        radius: 168.951377
      },
      {
        id: 'asteroid_4',
        pos: {
          x: -2372.679627,
          y: 1082.246308,
          z: 734.118878
        },
        radius: 179.341264
      },
      {
        id: 'asteroid_5',
        pos: {
          x: -1146.583025,
          y: 502.328072,
          z: -675.456385
        },
        radius: 105.901576
      },
      {
        id: 'asteroid_6',
        pos: {
          x: -527.75219,
          y: 2232.022215,
          z: 14.631396
        },
        radius: 88.791747
      },
      {
        id: 'asteroid_7',
        pos: {
          x: -345.324157,
          y: 1017.231878,
          z: 616.991718
        },
        radius: 88.623505
      },
      {
        id: 'asteroid_8',
        pos: {
          x: -3878.974318,
          y: -1144.467172,
          z: -433.786167
        },
        radius: 92.925062
      },
      {
        id: 'asteroid_9',
        pos: {
          x: 1171.474394,
          y: 1646.845203,
          z: 82.720765
        },
        radius: 106.226449
      },
      {
        id: 'asteroid_10',
        pos: {
          x: 317.848471,
          y: -1430.795534,
          z: 676.142868
        },
        radius: 148.800815
      },
      {
        id: 'asteroid_11',
        pos: {
          x: 2856.752435,
          y: 2042.584708,
          z: -501.479608
        },
        radius: 117.343863
      },
      {
        id: 'asteroid_12',
        pos: {
          x: -1731.558332,
          y: 1136.322104,
          z: -114.688112
        },
        radius: 177.431085
      },
      {
        id: 'asteroid_13',
        pos: {
          x: -2192.017191,
          y: -2421.048486,
          z: 385.231243
        },
        radius: 154.321787
      },
      {
        id: 'asteroid_14',
        pos: {
          x: 2156.490728,
          y: -3100.079995,
          z: -311.533866
        },
        radius: 148.631268
      },
      {
        id: 'asteroid_15',
        pos: {
          x: -527.20126,
          y: -1623.368266,
          z: -99.660116
        },
        radius: 145.168489
      },
      {
        id: 'asteroid_16',
        pos: {
          x: -1604.642668,
          y: 2472.657134,
          z: 704.002817
        },
        radius: 133.931927
      }
    ],
    gravityWells: [
      {
        id: 'singularity_0',
        pos: {
          x: -1575.55369,
          y: -1588.588609,
          z: 586.942372
        }
      },
      {
        id: 'singularity_1',
        pos: {
          x: -676.86487,
          y: 1296.633383,
          z: -272.598208
        }
      }
    ],
    debrisFields: [
      {
        id: 'field_0',
        pos: {
          x: -2076.08673,
          y: -1564.652557,
          z: -442.002894
        },
        radius: 359.186433
      }
    ],
    munitionsDerelict: {
      pos: {
        x: -803.874766,
        y: 1106.79542,
        z: 0
      },
      vel: {
        x: 1.263681,
        y: -1.662789,
        z: 0.5
      }
    },
    ionNebulae: [
      {
        id: 'nebula_0',
        pos: {
          x: 1853.51574,
          y: 2145.305823,
          z: 260.640543
        }
      },
      {
        id: 'nebula_1',
        pos: {
          x: -1384.890889,
          y: -1311.459041,
          z: -373.814625
        }
      }
    ],
  },
  444: {
    asteroids: [
      {
        id: 'asteroid_0',
        pos: {
          x: -318.689386,
          y: -866.984142,
          z: 0
        },
        radius: 178.99911
      },
      {
        id: 'asteroid_1',
        pos: {
          x: -806.009613,
          y: 3658.821142,
          z: 475.523893
        },
        radius: 134.765206
      },
      {
        id: 'asteroid_2',
        pos: {
          x: 1023.485662,
          y: 2148.512442,
          z: -615.308326
        },
        radius: 82.125853
      },
      {
        id: 'asteroid_3',
        pos: {
          x: -1370.007179,
          y: -1012.154468,
          z: 68.194683
        },
        radius: 110.540246
      },
      {
        id: 'asteroid_4',
        pos: {
          x: -1180.364124,
          y: 701.367673,
          z: 501.679508
        },
        radius: 133.626328
      },
      {
        id: 'asteroid_5',
        pos: {
          x: -1509.052267,
          y: -2524.913613,
          z: -581.414833
        },
        radius: 129.620875
      },
      {
        id: 'asteroid_6',
        pos: {
          x: -1180.333697,
          y: 2045.805554,
          z: -55.049556
        },
        radius: 146.280392
      },
      {
        id: 'asteroid_7',
        pos: {
          x: 2022.524221,
          y: -2864.924447,
          z: 446.455218
        },
        radius: 70.284567
      },
      {
        id: 'asteroid_8',
        pos: {
          x: 698.718816,
          y: 3363.820627,
          z: -215.1009
        },
        radius: 132.619768
      },
      {
        id: 'asteroid_9',
        pos: {
          x: -2530.243719,
          y: -2486.79692,
          z: 20.188687
        },
        radius: 83.213791
      },
      {
        id: 'asteroid_10',
        pos: {
          x: -1033.723608,
          y: 1371.551852,
          z: 244.537437
        },
        radius: 97.43204
      },
      {
        id: 'asteroid_11',
        pos: {
          x: 1137.128808,
          y: -362.690557,
          z: -666.024101
        },
        radius: 116.107972
      },
      {
        id: 'asteroid_12',
        pos: {
          x: 2386.998744,
          y: -2323.286958,
          z: 71.307176
        },
        radius: 151.467779
      },
      {
        id: 'asteroid_13',
        pos: {
          x: -1010.727722,
          y: 2116.452649,
          z: 380.572718
        },
        radius: 103.802831
      },
      {
        id: 'asteroid_14',
        pos: {
          x: -63.946825,
          y: -1748.54681,
          z: -370.098301
        },
        radius: 150.639247
      }
    ],
    gravityWells: [
      {
        id: 'singularity_0',
        pos: {
          x: -126.676676,
          y: 1666.258323,
          z: 539.970165
        }
      },
      {
        id: 'singularity_1',
        pos: {
          x: -2207.337796,
          y: 1913.296741,
          z: -363.720625
        }
      }
    ],
    debrisFields: [
      {
        id: 'field_0',
        pos: {
          x: 940.495314,
          y: -2227.330232,
          z: 325.987863
        },
        radius: 379.822264
      },
      {
        id: 'field_1',
        pos: {
          x: -1449.32204,
          y: -888.302941,
          z: 77.30529
        },
        radius: 352.597352
      }
    ],
    munitionsDerelict: {
      pos: {
        x: 902.212324,
        y: -556.063571,
        z: 0
      },
      vel: {
        x: 1.904208,
        y: 0.705641,
        z: -0.794176
      }
    },
    ionNebulae: [
      {
        id: 'nebula_0',
        pos: {
          x: 2310.575539,
          y: 1506.888309,
          z: 296.419281
        }
      },
      {
        id: 'nebula_1',
        pos: {
          x: 2220.647962,
          y: -2420.10486,
          z: -285.467643
        }
      }
    ],
  },
  8888: {
    asteroids: [
      {
        id: 'asteroid_0',
        pos: {
          x: 733.62581,
          y: -2467.461959,
          z: 0
        },
        radius: 93.033008
      },
      {
        id: 'asteroid_1',
        pos: {
          x: 1987.459815,
          y: 1903.994577,
          z: 358.550835
        },
        radius: 178.42069
      },
      {
        id: 'asteroid_2',
        pos: {
          x: -2011.302785,
          y: 966.533048,
          z: -213.826449
        },
        radius: 99.405512
      },
      {
        id: 'asteroid_3',
        pos: {
          x: 1194.696063,
          y: 871.878895,
          z: -118.021609
        },
        radius: 73.815318
      },
      {
        id: 'asteroid_4',
        pos: {
          x: -275.948425,
          y: -897.508149,
          z: 756.843313
        },
        radius: 133.93535
      },
      {
        id: 'asteroid_5',
        pos: {
          x: -1352.061413,
          y: 2196.339061,
          z: -327.515515
        },
        radius: 115.345143
      },
      {
        id: 'asteroid_6',
        pos: {
          x: -1644.609656,
          y: 2462.734353,
          z: 66.760068
        },
        radius: 98.082817
      },
      {
        id: 'asteroid_7',
        pos: {
          x: 3219.238649,
          y: -361.755497,
          z: 656.510468
        },
        radius: 166.709681
      },
      {
        id: 'asteroid_8',
        pos: {
          x: -3424.355707,
          y: 134.628854,
          z: -721.915009
        },
        radius: 171.407096
      },
      {
        id: 'asteroid_9',
        pos: {
          x: 256.313054,
          y: 1057.791386,
          z: -80.031708
        },
        radius: 85.693651
      },
      {
        id: 'asteroid_10',
        pos: {
          x: -2270.900684,
          y: -3124.487663,
          z: 578.207926
        },
        radius: 162.702214
      },
      {
        id: 'asteroid_11',
        pos: {
          x: 1991.899982,
          y: -931.479869,
          z: -464.423648
        },
        radius: 157.665584
      },
      {
        id: 'asteroid_12',
        pos: {
          x: -2209.785821,
          y: -2763.731286,
          z: -66.251156
        },
        radius: 96.705714
      },
      {
        id: 'asteroid_13',
        pos: {
          x: -231.600279,
          y: -2494.596104,
          z: 378.73922
        },
        radius: 84.704923
      },
      {
        id: 'asteroid_14',
        pos: {
          x: 2821.623329,
          y: -1145.500926,
          z: -735.077988
        },
        radius: 168.42846
      },
      {
        id: 'asteroid_15',
        pos: {
          x: 2288.049596,
          y: 980.838583,
          z: -27.057366
        },
        radius: 97.609491
      }
    ],
    gravityWells: [
      {
        id: 'singularity_0',
        pos: {
          x: 334.611109,
          y: -1694.189098,
          z: 480.560061
        }
      },
      {
        id: 'singularity_1',
        pos: {
          x: -623.956615,
          y: 2795.471735,
          z: -706.805497
        }
      }
    ],
    debrisFields: [],
    munitionsDerelict: {
      pos: {
        x: 1017.683417,
        y: 186.097243,
        z: 0
      },
      vel: {
        x: -0.61236,
        y: -0.704618,
        z: -0.434342
      }
    },
    ionNebulae: [
      {
        id: 'nebula_0',
        pos: {
          x: -2637.354112,
          y: -2317.22774,
          z: 432.632665
        }
      },
      {
        id: 'nebula_1',
        pos: {
          x: -1911.903498,
          y: 2983.565269,
          z: -662.253154
        }
      },
      {
        id: 'nebula_2',
        pos: {
          x: -1076.387627,
          y: -2601.224223,
          z: 578.613878
        }
      }
    ],
  },
};

const POS_DIGITS = 4;

function expectVec3Close(actual, expected) {
  expect(actual.x).toBeCloseTo(expected.x, POS_DIGITS);
  expect(actual.y).toBeCloseTo(expected.y, POS_DIGITS);
  expect(actual.z).toBeCloseTo(expected.z, POS_DIGITS);
}

describe('Sector layout determinism (golden fixture)', () => {
  for (const seed of Object.keys(GOLDEN).map(Number)) {
    describe(`seed ${seed}`, () => {
      const expected = GOLDEN[seed];
      const sector = generateSector(seed);

      it('matches asteroid ids, positions and radii', () => {
        expect(sector.asteroids.length).toBe(expected.asteroids.length);
        expected.asteroids.forEach((exp, i) => {
          const act = sector.asteroids[i];
          expect(act.id).toBe(exp.id);
          expectVec3Close(act.pos, exp.pos);
          expect(act.radius).toBeCloseTo(exp.radius, POS_DIGITS);
        });
      });

      it('matches gravity well ids and positions', () => {
        expect(sector.gravityWells.length).toBe(expected.gravityWells.length);
        expected.gravityWells.forEach((exp, i) => {
          const act = sector.gravityWells[i];
          expect(act.id).toBe(exp.id);
          expectVec3Close(act.pos, exp.pos);
        });
      });

      it('matches debris field ids, positions and radii', () => {
        expect(sector.debrisFields.length).toBe(expected.debrisFields.length);
        expected.debrisFields.forEach((exp, i) => {
          const act = sector.debrisFields[i];
          expect(act.id).toBe(exp.id);
          expectVec3Close(act.pos, exp.pos);
          expect(act.radius).toBeCloseTo(exp.radius, POS_DIGITS);
        });
      });

      it('matches munitions derelict position and velocity', () => {
        expectVec3Close(sector.munitionsDerelict.pos, expected.munitionsDerelict.pos);
        expectVec3Close(sector.munitionsDerelict.vel, expected.munitionsDerelict.vel);
      });

      it('matches ion nebula ids and positions (radius intentionally excluded)', () => {
        expect(sector.ionNebulae.length).toBe(expected.ionNebulae.length);
        expected.ionNebulae.forEach((exp, i) => {
          const act = sector.ionNebulae[i];
          expect(act.id).toBe(exp.id);
          expectVec3Close(act.pos, exp.pos);
        });
      });
    });
  }
});
