// Golden layout fixture captured before the sector hazards overhaul (PLAN.md WI-0). Positions must not change; nebula radius intentionally excluded.
// Asteroids too close to black holes are pushed radially out of the black-hole pull zone (PLAN.md WI-8, with a deterministic angular sweep and a per-asteroid PRNG as fallbacks), so the fixture's relocated asteroid positions were regenerated on 2026-11-17; the main RNG stream is untouched, so every other entity is unchanged.
import { describe, it, expect } from 'vitest';
import { generateSector } from '../../src/world/sector-generator.js';

// Values captured from generateSector(seed) with default options, rounded to 6 decimal places.
const GOLDEN = {
  "42": {
    "asteroids": [
      {
        "id": "asteroid_0",
        "pos": {
          "x": 2714.650406,
          "y": -3617.193764,
          "z": 0
        },
        "radius": 238.623923
      },
      {
        "id": "asteroid_1",
        "pos": {
          "x": -1345.720719,
          "y": -259.652096,
          "z": 1005.192564
        },
        "radius": 180.851582
      },
      {
        "id": "asteroid_2",
        "pos": {
          "x": 80.017787,
          "y": 3590.006353,
          "z": -483.771088
        },
        "radius": 251.759184
      },
      {
        "id": "asteroid_3",
        "pos": {
          "x": -1105.569787,
          "y": -5717.110272,
          "z": -152.070334
        },
        "radius": 337.902754
      },
      {
        "id": "asteroid_4",
        "pos": {
          "x": -3559.01944,
          "y": 1623.369462,
          "z": 1101.178317
        },
        "radius": 358.682527
      },
      {
        "id": "asteroid_5",
        "pos": {
          "x": -1952.482275,
          "y": 360.146526,
          "z": -1013.184577
        },
        "radius": 211.803152
      },
      {
        "id": "asteroid_6",
        "pos": {
          "x": -723.402569,
          "y": 3776.015525,
          "z": 21.947094
        },
        "radius": 177.583494
      },
      {
        "id": "asteroid_7",
        "pos": {
          "x": 158.552055,
          "y": 1263.889261,
          "z": 925.487577
        },
        "radius": 177.247011
      },
      {
        "id": "asteroid_8",
        "pos": {
          "x": -5818.461477,
          "y": -1716.700758,
          "z": -650.67925
        },
        "radius": 185.850124
      },
      {
        "id": "asteroid_9",
        "pos": {
          "x": 1757.21159,
          "y": 2470.267804,
          "z": 124.081147
        },
        "radius": 212.452897
      },
      {
        "id": "asteroid_10",
        "pos": {
          "x": 476.772706,
          "y": -2146.1933,
          "z": 1014.214301
        },
        "radius": 297.601629
      },
      {
        "id": "asteroid_11",
        "pos": {
          "x": 4285.128653,
          "y": 3063.877062,
          "z": -752.219411
        },
        "radius": 234.687727
      },
      {
        "id": "asteroid_12",
        "pos": {
          "x": -3059.159055,
          "y": 1634.28721,
          "z": -172.032168
        },
        "radius": 354.862169
      },
      {
        "id": "asteroid_13",
        "pos": {
          "x": -3560.72323,
          "y": -3999.817854,
          "z": 577.846864
        },
        "radius": 308.643574
      },
      {
        "id": "asteroid_14",
        "pos": {
          "x": 3234.736093,
          "y": -4650.119992,
          "z": -467.3008
        },
        "radius": 297.262536
      },
      {
        "id": "asteroid_15",
        "pos": {
          "x": -630.81517,
          "y": -2440.360045,
          "z": -149.490173
        },
        "radius": 290.336978
      },
      {
        "id": "asteroid_16",
        "pos": {
          "x": -2406.964002,
          "y": 3708.985701,
          "z": 1056.004226
        },
        "radius": 267.863855
      }
    ],
    "gravityWells": [
      {
        "id": "singularity_0",
        "pos": {
          "x": -2363.330535,
          "y": -2382.882914,
          "z": 880.413559
        }
      },
      {
        "id": "singularity_1",
        "pos": {
          "x": -1015.297305,
          "y": 1944.950075,
          "z": -408.897313
        }
      }
    ],
    "debrisFields": [
      {
        "id": "field_0",
        "pos": {
          "x": -3114.130095,
          "y": -2346.978835,
          "z": -663.004342
        },
        "radius": 359.186433
      }
    ],
    "munitionsDerelict": {
      "pos": {
        "x": -1205.812149,
        "y": 1660.19313,
        "z": 0
      },
      "vel": {
        "x": 1.263681,
        "y": -1.662789,
        "z": 0.5
      }
    },
    "ionNebulae": [
      {
        "id": "nebula_0",
        "pos": {
          "x": 2780.27361,
          "y": 3217.958734,
          "z": 390.960814
        }
      },
      {
        "id": "nebula_1",
        "pos": {
          "x": -2077.336333,
          "y": -1967.188561,
          "z": -560.721938
        }
      }
    ]
  },
  "444": {
    "asteroids": [
      {
        "id": "asteroid_0",
        "pos": {
          "x": -478.034079,
          "y": -1300.476213,
          "z": 0
        },
        "radius": 357.99822
      },
      {
        "id": "asteroid_1",
        "pos": {
          "x": -1209.014419,
          "y": 5488.231713,
          "z": 713.285839
        },
        "radius": 269.530411
      },
      {
        "id": "asteroid_2",
        "pos": {
          "x": 1535.228493,
          "y": 3222.768662,
          "z": -922.962488
        },
        "radius": 164.251706
      },
      {
        "id": "asteroid_3",
        "pos": {
          "x": -2055.010769,
          "y": -1518.231702,
          "z": 102.292025
        },
        "radius": 221.080492
      },
      {
        "id": "asteroid_4",
        "pos": {
          "x": -1770.546186,
          "y": 1052.05151,
          "z": 752.519261
        },
        "radius": 267.252655
      },
      {
        "id": "asteroid_5",
        "pos": {
          "x": -2263.578401,
          "y": -3787.370419,
          "z": -872.122249
        },
        "radius": 259.241749
      },
      {
        "id": "asteroid_6",
        "pos": {
          "x": -1565.920531,
          "y": 3772.65592,
          "z": -82.574334
        },
        "radius": 292.560784
      },
      {
        "id": "asteroid_7",
        "pos": {
          "x": 3033.786332,
          "y": -4297.386671,
          "z": 669.682827
        },
        "radius": 140.569134
      },
      {
        "id": "asteroid_8",
        "pos": {
          "x": 1048.078225,
          "y": 5045.73094,
          "z": -322.65135
        },
        "radius": 265.239536
      },
      {
        "id": "asteroid_9",
        "pos": {
          "x": -3795.365578,
          "y": -3730.19538,
          "z": 30.283031
        },
        "radius": 166.427582
      },
      {
        "id": "asteroid_10",
        "pos": {
          "x": -1840.295377,
          "y": 1621.940951,
          "z": 366.806155
        },
        "radius": 194.86408
      },
      {
        "id": "asteroid_11",
        "pos": {
          "x": 1705.693212,
          "y": -544.035835,
          "z": -999.036151
        },
        "radius": 232.215944
      },
      {
        "id": "asteroid_12",
        "pos": {
          "x": 3580.498115,
          "y": -3484.930437,
          "z": 106.960763
        },
        "radius": 302.935558
      },
      {
        "id": "asteroid_13",
        "pos": {
          "x": -1722.671364,
          "y": 3653.782733,
          "z": 570.859077
        },
        "radius": 207.605663
      },
      {
        "id": "asteroid_14",
        "pos": {
          "x": -95.920238,
          "y": -2622.820214,
          "z": -555.147452
        },
        "radius": 301.278495
      }
    ],
    "gravityWells": [
      {
        "id": "singularity_0",
        "pos": {
          "x": -190.015013,
          "y": 2499.387485,
          "z": 809.955248
        }
      },
      {
        "id": "singularity_1",
        "pos": {
          "x": -3311.006695,
          "y": 2869.945111,
          "z": -545.580937
        }
      }
    ],
    "debrisFields": [
      {
        "id": "field_0",
        "pos": {
          "x": 1410.74297,
          "y": -3340.995348,
          "z": 488.981795
        },
        "radius": 379.822264
      },
      {
        "id": "field_1",
        "pos": {
          "x": -2173.98306,
          "y": -1332.454411,
          "z": 115.957934
        },
        "radius": 352.597352
      }
    ],
    "munitionsDerelict": {
      "pos": {
        "x": 1353.318487,
        "y": -834.095357,
        "z": 0
      },
      "vel": {
        "x": 1.904208,
        "y": 0.705641,
        "z": -0.794176
      }
    },
    "ionNebulae": [
      {
        "id": "nebula_0",
        "pos": {
          "x": 3520.290791,
          "y": 2174.59515,
          "z": 444.628921
        }
      },
      {
        "id": "nebula_1",
        "pos": {
          "x": 3330.971942,
          "y": -3630.15729,
          "z": -428.201465
        }
      }
    ]
  },
  "8888": {
    "asteroids": [
      {
        "id": "asteroid_0",
        "pos": {
          "x": 1314.015284,
          "y": -4115.094895,
          "z": 0
        },
        "radius": 186.066016
      },
      {
        "id": "asteroid_1",
        "pos": {
          "x": 2981.189722,
          "y": 2855.991865,
          "z": 537.826252
        },
        "radius": 356.841381
      },
      {
        "id": "asteroid_2",
        "pos": {
          "x": -3016.954178,
          "y": 1449.799571,
          "z": -320.739674
        },
        "radius": 198.811024
      },
      {
        "id": "asteroid_3",
        "pos": {
          "x": 1792.044094,
          "y": 1307.818343,
          "z": -177.032413
        },
        "radius": 147.630637
      },
      {
        "id": "asteroid_4",
        "pos": {
          "x": -935.227842,
          "y": -1222.804198,
          "z": 1135.264969
        },
        "radius": 267.8707
      },
      {
        "id": "asteroid_5",
        "pos": {
          "x": -2381.575513,
          "y": 3003.63913,
          "z": -491.273272
        },
        "radius": 230.690285
      },
      {
        "id": "asteroid_6",
        "pos": {
          "x": -2466.914484,
          "y": 3694.10153,
          "z": 100.140102
        },
        "radius": 196.165633
      },
      {
        "id": "asteroid_7",
        "pos": {
          "x": 4828.857974,
          "y": -542.633246,
          "z": 984.765701
        },
        "radius": 333.419362
      },
      {
        "id": "asteroid_8",
        "pos": {
          "x": -5136.533561,
          "y": 201.943281,
          "z": -1082.872513
        },
        "radius": 342.814193
      },
      {
        "id": "asteroid_9",
        "pos": {
          "x": 384.469581,
          "y": 1586.687079,
          "z": -120.047561
        },
        "radius": 171.387302
      },
      {
        "id": "asteroid_10",
        "pos": {
          "x": -3406.351025,
          "y": -4686.731495,
          "z": 867.311889
        },
        "radius": 325.404428
      },
      {
        "id": "asteroid_11",
        "pos": {
          "x": 2987.849973,
          "y": -1397.219804,
          "z": -696.635472
        },
        "radius": 315.331168
      },
      {
        "id": "asteroid_12",
        "pos": {
          "x": -3314.678731,
          "y": -4145.596929,
          "z": -99.376734
        },
        "radius": 193.411427
      },
      {
        "id": "asteroid_13",
        "pos": {
          "x": -589.146142,
          "y": -4083.630431,
          "z": 568.108831
        },
        "radius": 169.409846
      },
      {
        "id": "asteroid_14",
        "pos": {
          "x": 4232.434993,
          "y": -1718.25139,
          "z": -1102.616982
        },
        "radius": 336.856919
      },
      {
        "id": "asteroid_15",
        "pos": {
          "x": 3432.074394,
          "y": 1471.257874,
          "z": -40.586049
        },
        "radius": 195.218982
      }
    ],
    "gravityWells": [
      {
        "id": "singularity_0",
        "pos": {
          "x": 501.916664,
          "y": -2541.283647,
          "z": 720.840091
        }
      },
      {
        "id": "singularity_1",
        "pos": {
          "x": -935.934922,
          "y": 4193.207602,
          "z": -1060.208246
        }
      }
    ],
    "debrisFields": [],
    "munitionsDerelict": {
      "pos": {
        "x": 1526.525126,
        "y": 279.145865,
        "z": 0
      },
      "vel": {
        "x": -0.61236,
        "y": -0.704618,
        "z": -0.434342
      }
    },
    "ionNebulae": [
      {
        "id": "nebula_0",
        "pos": {
          "x": -3956.031169,
          "y": -3475.84161,
          "z": 648.948998
        }
      },
      {
        "id": "nebula_1",
        "pos": {
          "x": -2867.855247,
          "y": 4475.347904,
          "z": -993.379731
        }
      },
      {
        "id": "nebula_2",
        "pos": {
          "x": -1614.581441,
          "y": -3901.836335,
          "z": 867.920818
        }
      }
    ]
  },
  "12345": {
    "asteroids": [
      {
        "id": "asteroid_0",
        "pos": {
          "x": -5223.639467,
          "y": 520.103916,
          "z": 0
        },
        "radius": 207.485498
      },
      {
        "id": "asteroid_1",
        "pos": {
          "x": -900.5235,
          "y": 1021.499954,
          "z": 390.997561
        },
        "radius": 305.491693
      },
      {
        "id": "asteroid_2",
        "pos": {
          "x": 2079.860014,
          "y": -2653.443607,
          "z": -385.180006
        },
        "radius": 207.200904
      },
      {
        "id": "asteroid_3",
        "pos": {
          "x": 289.215299,
          "y": -2676.407311,
          "z": -96.267501
        },
        "radius": 341.75671
      },
      {
        "id": "asteroid_4",
        "pos": {
          "x": -658.5967,
          "y": 3167.158158,
          "z": 618.21119
        },
        "radius": 146.141653
      },
      {
        "id": "asteroid_5",
        "pos": {
          "x": -846.44688,
          "y": 4126.315494,
          "z": -838.55426
        },
        "radius": 211.183594
      },
      {
        "id": "asteroid_6",
        "pos": {
          "x": -3611.00009,
          "y": -2747.0578,
          "z": 155.539051
        },
        "radius": 275.515306
      },
      {
        "id": "asteroid_7",
        "pos": {
          "x": 3090.317549,
          "y": -1044.091432,
          "z": 1180.819579
        },
        "radius": 347.227795
      },
      {
        "id": "asteroid_8",
        "pos": {
          "x": -1175.72207,
          "y": -5709.267535,
          "z": -366.990446
        },
        "radius": 277.380611
      },
      {
        "id": "asteroid_9",
        "pos": {
          "x": 665.216816,
          "y": -4502.327825,
          "z": 103.860177
        },
        "radius": 244.181392
      },
      {
        "id": "asteroid_10",
        "pos": {
          "x": 4294.826016,
          "y": -1992.311558,
          "z": 357.148813
        },
        "radius": 305.50968
      },
      {
        "id": "asteroid_11",
        "pos": {
          "x": 330.217778,
          "y": 4155.219536,
          "z": -626.039228
        },
        "radius": 338.729409
      },
      {
        "id": "asteroid_12",
        "pos": {
          "x": -1886.144022,
          "y": -4664.387218,
          "z": -141.508369
        },
        "radius": 141.938116
      },
      {
        "id": "asteroid_13",
        "pos": {
          "x": -2383.352629,
          "y": -1832.649841,
          "z": 577.578452
        },
        "radius": 173.910692
      },
      {
        "id": "asteroid_14",
        "pos": {
          "x": -165.608193,
          "y": -1760.403179,
          "z": -625.786105
        },
        "radius": 268.800769
      },
      {
        "id": "asteroid_15",
        "pos": {
          "x": -1401.440215,
          "y": 1143.038117,
          "z": -30.224772
        },
        "radius": 304.802304
      },
      {
        "id": "asteroid_16",
        "pos": {
          "x": -1244.465069,
          "y": -1589.529901,
          "z": 532.659275
        },
        "radius": 306.776696
      },
      {
        "id": "asteroid_17",
        "pos": {
          "x": -1288.262031,
          "y": -4828.741508,
          "z": -326.185528
        },
        "radius": 297.955311
      }
    ],
    "gravityWells": [
      {
        "id": "singularity_0",
        "pos": {
          "x": 1606.379914,
          "y": 1556.631393,
          "z": 863.278545
        }
      },
      {
        "id": "singularity_1",
        "pos": {
          "x": 86.485493,
          "y": 2137.5,
          "z": -990.058429
        }
      }
    ],
    "debrisFields": [
      {
        "id": "field_0",
        "pos": {
          "x": -2217.891643,
          "y": -5090.294343,
          "z": 441.555834
        },
        "radius": 318.519504
      },
      {
        "id": "field_1",
        "pos": {
          "x": 2688.952893,
          "y": -2408.140024,
          "z": 510.110337
        },
        "radius": 303.406226
      }
    ],
    "munitionsDerelict": {
      "pos": {
        "x": 1270.271938,
        "y": 28.87248,
        "z": 0
      },
      "vel": {
        "x": 1.311557,
        "y": 1.035567,
        "z": 0.974533
      }
    },
    "ionNebulae": [
      {
        "id": "nebula_0",
        "pos": {
          "x": 223.787107,
          "y": -5215.114763,
          "z": 632.919748
        }
      }
    ]
  }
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
