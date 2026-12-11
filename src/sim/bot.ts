/**
 * Auto-driver bot. Follows the centreline with pure pursuit and brakes for
 * tight corners. Used to check tracks are finishable (Phase 2 uses it to
 * validate generated tracks) and to make test replays.
 * Deterministic: only reads sim state and uses dmath.
 */
import { clamp, datan2, wrapAngle } from './dmath';
import type { InputFrame } from './input';
import { rotate, type Sim } from './sim';

export class Bot {
  private idx = 0;
  constructor(private sim: Sim, private aggression = 1) {}

  reset() {
    this.idx = 0;
  }

  input(): InputFrame {
    const sim = this.sim;
    const S = sim.track.samples;
    const { p, q } = sim.carPose();
    // nearest sample (search forward window)
    let best = this.idx, bestD = 1e9;
    for (let i = Math.max(0, this.idx - 10); i < Math.min(S.length, this.idx + 40); i++) {
      const dx = S[i].x - p.x, dz = S[i].z - p.z;
      const d = dx * dx + dz * dz;
      if (d < bestD) { bestD = d; best = i; }
    }
    this.idx = best;
    const speed = Math.max(0, sim.forwardSpeed());
    const look = Math.round((7 + speed * 0.45) / 2);
    const t = S[Math.min(S.length - 1, best + look)];
    const f = rotate(q, { x: 0, y: 0, z: 1 });
    const heading = datan2(f.x, f.z);
    const want = datan2(t.x - p.x, t.z - p.z);
    const err = wrapAngle(want - heading); // + = target is to the left
    const steer = clamp(-err * 2.6, -1, 1);

    // corner speed: biggest heading change over the next stretch
    let maxTurn = 0;
    const span = Math.round((20 + speed * 1.2) / 2);
    const h0 = datan2(S[best].fx, S[best].fz);
    for (let i = best; i < Math.min(S.length, best + span); i += 2) {
      const d = Math.abs(wrapAngle(datan2(S[i].fx, S[i].fz) - h0));
      if (d > maxTurn) maxTurn = d;
    }
    const safe = (sim.h.topSpeed + 4) * clamp(1.15 - maxTurn * 0.55 / this.aggression, 0.45, 1.2);
    let throttle = 1, brake = 0;
    if (speed > safe + 2) { throttle = 0; brake = clamp((speed - safe) / 8, 0.2, 1); }
    else if (speed > safe) throttle = 0.3;
    return {
      steer: Math.round(steer * 100),
      throttle: Math.round(throttle * 100),
      brake: Math.round(brake * 100),
      drift: 0,
    };
  }
}
