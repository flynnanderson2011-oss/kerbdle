# Kerbdle track format (version 2)

A track is one JSON object. The game, the server validator and the video renderer all build exactly the same world from it, so **every field affects physics** unless marked *cosmetic*.

```jsonc
{
  "version": 2,
  "id": "daily-2026-12-11",          // unique id; leaderboards and PBs are keyed by it
  "name": "Castle Way",
  "location": "themepark",            // one of the 20 location ids (see below)
  "placeName": "Castle Way",          // shown on the pre-race screen
  "timeOfDay": "sunset",              // morning | midday | sunset | night   (cosmetic)
  "weather": "clear",                 // clear | rain | fog                  (cosmetic)
  "mutator": "none",                  // none | rain | night | fog | lowgrav | mirror
  "roadType": "brick",                // optional override: asphalt | concrete | dirt | redDirt | snow | brick | boardwalk
  "accent": "#ff5a1f",                // checkpoint / kerb / barrier colour   (cosmetic)
  "authorTime": 34.2,                 // target time in seconds
  "extent": 320,                      // half-size of the map in metres
  "scenerySeed": 123456,              // seeds the buildings, trees and props
  "terrain": { "seed": 99, "amp": 4, "scale": 200 },   // rolling hills: height (m) and size (m)

  // The course: a Catmull-Rom spline through these points (x, z in metres).
  "points": [
    { "x": 0, "z": -260, "w": 11 },              // w = road width
    { "x": 0, "z": -240, "w": 11, "bank": -0.08 },// bank (radians): + raises the left edge
    { "x": 0, "z": -200, "y": 3.0, "gap": true }, // y = road lifted above the ground (ramps); gap = no road on the next segment (a jump)
    ...
  ],
  "checkpoints": [1, 6, 12, 18, 25],   // point indices: start, checkpoints…, finish (at least 3 checkpoints)

  "boosts":   [{ "point": 9, "offset": 4, "length": 6 }],                         // offset/length in metres along the road
  "hazards":  [{ "point": 5, "offset": 0, "length": 40, "type": "sand" }],        // sand | gravel | wet | puddle | ice | dirt
  "obstacles":[{ "type": "boomGate", "point": 14, "offset": 8, "period": 6, "phase": 1.5 }], // boomGate | slidingGate | train | swingSign; period/phase in seconds
  "branches": [{ "from": 7, "to": 11, "side": 1, "offset": 24, "width": 6.5 }],  // a paved side route between two points
  "water":    [[x0, z0, x1, z1]]                                                  // water areas (falling in = respawn + penalty)
}
```

## Rules the generator and validator enforce
- 30–50 s for the auto-driver bot, at most one fall.
- No part of the course passes within roadWidth + 30 m of another part (no self-intersections).
- Jumps are straight: approach, lip (`y` 3, `gap`), 13 m gap, landing (`y` 2.2), run-out.
- Checkpoints are never placed on a jump or raised section.
- Moving obstacles are driven only by the tick counter, so they're identical in every replay.

## Location ids
suburbs · cbd · laneways · parklands · beach · harbour · industrial · carpark · countrytown · farmland · mountain · rainforest · outback · alpine · campus · stadium · airport · themepark · station · neon

Each location's kit (roads, widths, hills, buildings, hazards, obstacles, colours, names) is in `src/sim/locations.ts`.

## Making tracks
- **Generator:** `generateTrack(seed, { location, mutator })` in `src/sim/generator.ts`. `buildValidTrack()` adds the bot check.
- **Daily:** `dailyTrack('2026-12-11')`. The location cycles through all 20 so none repeats within 20 days; about 1 day in 4 gets a mutator.
- **By hand / by prompt (Phase 8 admin):** write or paste JSON in this format; the admin panel validates it with the same bot.
