import type { TrackDef } from '../track';

/**
 * Phase 1 hand-built test track: a suburban loop-ish sprint with a long
 * straight, a banked left sweeper, a boost pad into a kicker ramp over a
 * canal, a chicane, an S-section and a finish straight.
 */
export const TEST_TRACK: TrackDef = {
  version: 2,
  id: 'test-wattle-grove',
  name: 'Test Track',
  location: 'suburbs',
  placeName: 'Wattle Grove',
  timeOfDay: 'midday',
  weather: 'clear',
  accent: '#ff5a1f',
  authorTime: 29.0,
  extent: 300,
  scenerySeed: 20261211,
  terrain: { seed: 7319, amp: 9, scale: 210 },
  points: [
    { x: 0, z: -30, w: 12 },
    { x: 0, z: 0, w: 12 },              // 1 start
    { x: 0, z: 90, w: 12 },
    { x: 5, z: 140 },
    { x: 22, z: 178, bank: -0.08 },
    { x: 55, z: 198, bank: -0.14 },
    { x: 92, z: 192, bank: -0.16 },     // 6 checkpoint 1
    { x: 114, z: 165, bank: -0.16 },
    { x: 112, z: 130, bank: -0.04 },
    { x: 110, z: 100 },
    { x: 110, z: 76 },
    { x: 110, z: 58, y: 3.2, gap: true }, // ramp lip
    { x: 110, z: 44, y: 2.4 },            // landing
    { x: 110, z: 20 },
    { x: 110, z: -15 },                  // 14 checkpoint 2
    { x: 98, z: -48 },
    { x: 76, z: -60 },
    { x: 66, z: -88 },
    { x: 80, z: -118 },
    { x: 118, z: -132 },
    { x: 156, z: -118 },                 // 20 checkpoint 3
    { x: 168, z: -84 },
    { x: 158, z: -52 },
    { x: 172, z: -20 },
    { x: 198, z: 2, w: 12 },
    { x: 202, z: 60, w: 12 },            // 25 finish
    { x: 202, z: 95, w: 12 },
  ],
  checkpoints: [1, 6, 14, 20, 25],
  boosts: [{ point: 9, offset: 4, length: 6 }],
  water: [[70, 45, 150, 57]],
};
