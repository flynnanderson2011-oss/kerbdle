/**
 * KERBDLE — every handling value lives here.
 *
 * Units: metres, seconds, kilograms, radians. Speeds are m/s (x3.6 = km/h).
 * The live tuning panel (press ` or add ?admin=1 on mobile) edits a copy of
 * this object while you drive. When you're happy, hit "Copy config" in the
 * panel and paste it over DEFAULT_HANDLING below.
 *
 * IMPORTANT: changing ANY value changes the physics version, which makes old
 * replays invalid. That's intended — a replay only means something with the
 * exact handling it was driven with.
 */

export interface HandlingConfig {
  [key: string]: number;
}

export const DEFAULT_HANDLING = {
  // ── World ────────────────────────────────────────────────────────────
  /** Gravity. Real life is 9.81; arcade racers run heavier so jumps land quickly. */
  gravity: 24,

  // ── Chassis ──────────────────────────────────────────────────────────
  /** Car mass in kg. Mostly affects how hard walls/props push you. */
  mass: 1000,
  /** Centre of mass height relative to the body centre. Lower = harder to roll. */
  comHeight: -0.45,
  /** Rotational inertia multipliers (yaw is how lazy the car is to rotate). */
  inertiaPitch: 900,
  inertiaYaw: 1100,
  inertiaRoll: 600,
  /** Linear air drag per second (fraction of speed lost each second, small). */
  airDrag: 0.04,

  // ── Engine ───────────────────────────────────────────────────────────
  /** Top speed on asphalt, m/s (36 m/s ≈ 130 km/h). */
  topSpeed: 36,
  /** Peak engine acceleration at standstill, m/s². */
  accel: 19,
  /** Shape of the power curve: higher = keeps pulling closer to top speed. */
  accelCurve: 1.6,
  /** Braking deceleration, m/s². */
  brakeDecel: 30,
  /** Reverse top speed and acceleration. */
  reverseSpeed: 9,
  reverseAccel: 10,
  /** Coasting deceleration with no throttle, m/s². */
  coastDecel: 2.5,

  // ── Steering ─────────────────────────────────────────────────────────
  /** Front wheel steer angle at low speed (radians, 0.6 ≈ 34°). */
  steerAngleLow: 0.6,
  /** Front wheel steer angle at top speed. */
  steerAngleHigh: 0.2,
  /** How fast the wheels turn toward your input (radians/second). */
  steerRate: 9,
  /** How fast they return to centre when you let go (radians/second). */
  steerReturnRate: 14,
  /** Arcade yaw assist: target turn rate at full lock (radians/second). */
  yawRateMax: 2.5,
  /** Turn rate is reduced by this fraction at top speed. */
  yawRateHighSpeedCut: 0.35,
  /** How strongly the assist pulls the car's rotation to the target (per second). */
  yawAssist: 15,

  // ── Grip ─────────────────────────────────────────────────────────────
  /** Raycast tyre friction (Rapier frictionSlip) on asphalt. */
  tyreFriction: 3.2,
  /** Raycast tyre side stiffness. */
  tyreSideStiffness: 1.0,
  /** Arcade lateral grip: fraction of sideways slide removed per second when grounded. */
  lateralGrip: 11,
  /** Lateral grip while drifting (Space / drift button). Lower = longer slides. */
  driftGrip: 1.6,
  /** Extra turn rate while drifting (multiplier on yawRateMax). */
  driftYawBoost: 1.45,
  /** Speed kept while drifting each second (1 = no loss). */
  driftSpeedKeep: 0.96,
  /** Grip multiplier for each surface. */
  gripAsphalt: 1.0,
  gripGrass: 0.55,
  /** Top-speed multiplier on grass. */
  grassSpeed: 0.6,
  /** Road surface grip by type (1 = asphalt). */
  gripDirt: 0.86,
  gripSnow: 0.78,
  /** Hazard patches: grip and top-speed multipliers. */
  gripSand: 0.62,
  speedSand: 0.78,
  gripGravel: 0.76,
  speedGravel: 0.9,
  gripWet: 0.8,
  gripPuddle: 0.68,
  speedPuddle: 0.88,
  gripIce: 0.42,
  /** Rain mutator: grip multiplier everywhere. */
  rainGrip: 0.85,
  /** Low-gravity mutator: gravity multiplier. */
  lowGravity: 0.55,

  // ── Suspension ───────────────────────────────────────────────────────
  suspensionRest: 0.32,
  suspensionTravel: 0.28,
  suspensionStiffness: 55,
  suspensionCompression: 3.2,
  suspensionRelaxation: 3.6,
  wheelRadius: 0.36,
  /** Downforce per (m/s)², keeps the car planted at speed. */
  downforce: 0.006,

  // ── Body roll / rollover ─────────────────────────────────────────────
  /** How far below the centre of mass the tyre grip acts (m). Bigger = leans more, tips easier. */
  rollHeight: 0.6,
  /** Cornering force (m/s²) above which the car starts to really lift. ~45 means full lock above ~100 km/h. */
  rollThreshold: 56,
  /** Anti-roll bar strength. Bigger = flatter cornering, harder to tip. */
  antiRoll: 1.4,

  // ── Air ──────────────────────────────────────────────────────────────
  /** Steering in the air rotates the car (radians/second at full input). */
  airYawRate: 1.6,
  /** Throttle/brake in the air pitches the nose (radians/second). */
  airPitchRate: 1.4,
  /** How strongly the car self-levels in the air (per second). */
  airLevel: 2.0,

  // ── Walls ────────────────────────────────────────────────────────────
  /** Speed lost per second while scraping a wall. */
  wallScrape: 0.35,
  wallFriction: 0.05,
  wallBounce: 0.35,
  /** How quickly the car turns to run along a wall it's scraping (per second). */
  wallAlign: 6,

  // ── Course ───────────────────────────────────────────────────────────
  /** Boost pad: instant speed added (m/s) and allowed overspeed above top speed. */
  boostKick: 9,
  boostOverspeed: 1.3,
  /** Time added when you fall off the course (seconds). */
  fallPenalty: 2,
} satisfies HandlingConfig;

export type Handling = typeof DEFAULT_HANDLING;

/** Ranges for the tuning panel sliders: [min, max, step]. */
export const HANDLING_RANGES: Record<keyof Handling, [number, number, number]> = {
  gravity: [5, 50, 0.5],
  mass: [400, 2500, 10],
  comHeight: [-1, 0.3, 0.01],
  inertiaPitch: [100, 4000, 10],
  inertiaYaw: [100, 4000, 10],
  inertiaRoll: [100, 4000, 10],
  airDrag: [0, 0.5, 0.005],
  topSpeed: [10, 80, 0.5],
  accel: [2, 60, 0.5],
  accelCurve: [0.3, 5, 0.05],
  brakeDecel: [5, 80, 0.5],
  reverseSpeed: [2, 30, 0.5],
  reverseAccel: [2, 40, 0.5],
  coastDecel: [0, 15, 0.1],
  steerAngleLow: [0.1, 1.0, 0.01],
  steerAngleHigh: [0.02, 0.8, 0.01],
  steerRate: [0.5, 20, 0.1],
  steerReturnRate: [0.5, 30, 0.1],
  yawRateMax: [0.3, 6, 0.05],
  yawRateHighSpeedCut: [0, 0.9, 0.01],
  yawAssist: [0, 30, 0.1],
  tyreFriction: [0.2, 15, 0.1],
  tyreSideStiffness: [0.1, 5, 0.05],
  lateralGrip: [0, 30, 0.1],
  driftGrip: [0, 15, 0.05],
  driftYawBoost: [1, 3, 0.01],
  driftSpeedKeep: [0.5, 1, 0.005],
  gripAsphalt: [0.2, 2, 0.01],
  gripGrass: [0.1, 2, 0.01],
  grassSpeed: [0.2, 1, 0.01],
  gripDirt: [0.2, 1.5, 0.01],
  gripSnow: [0.2, 1.5, 0.01],
  gripSand: [0.1, 1.5, 0.01],
  speedSand: [0.2, 1, 0.01],
  gripGravel: [0.1, 1.5, 0.01],
  speedGravel: [0.2, 1, 0.01],
  gripWet: [0.1, 1.5, 0.01],
  gripPuddle: [0.1, 1.5, 0.01],
  speedPuddle: [0.2, 1, 0.01],
  gripIce: [0.05, 1.5, 0.01],
  rainGrip: [0.3, 1, 0.01],
  lowGravity: [0.2, 1, 0.01],
  suspensionRest: [0.1, 0.8, 0.01],
  suspensionTravel: [0.05, 0.8, 0.01],
  suspensionStiffness: [5, 200, 1],
  suspensionCompression: [0.1, 15, 0.05],
  suspensionRelaxation: [0.1, 15, 0.05],
  wheelRadius: [0.2, 0.6, 0.01],
  downforce: [0, 0.05, 0.0005],
  rollHeight: [0, 2, 0.01],
  rollThreshold: [10, 100, 0.5],
  antiRoll: [0, 10, 0.05],
  airYawRate: [0, 6, 0.05],
  airPitchRate: [0, 6, 0.05],
  airLevel: [0, 10, 0.1],
  wallScrape: [0, 3, 0.01],
  wallFriction: [0, 1, 0.01],
  wallBounce: [0, 1, 0.01],
  wallAlign: [0, 20, 0.1],
  boostKick: [0, 30, 0.5],
  boostOverspeed: [1, 2, 0.01],
  fallPenalty: [0, 10, 0.1],
};
