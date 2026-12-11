# Decisions log

Choices made where the brief left room. Each one can be changed.

## Name
- **Renamed to Kerbdle (11 Dec)** to match the domain and the YouTube/TikTok/Instagram accounts. The wordmark is KERB + DLE in the accent colour. Internal storage keys still start with `kerble.` so nobody loses saved times.
- **Kerble**: "kerb" (the Australian spelling, and kerbs are your jumps and corners) plus the "-le" ending shared by daily games like Swervle and Hitchle. The wordmark is KERB + LE in the accent colour.

## Physics and determinism (Phase 1)
- **Rapier 0.21.0, deterministic "compat" build** (`@dimforge/rapier3d-deterministic-compat`). The compat build inlines the WebAssembly, so the same import works in the browser, Node and a single-file build. Cost: about 1.8 MB gzipped. In Phase 10 we'll switch the browser build to the separate `.wasm` file to cut first-load size, keeping the same Rapier version.
- **JavaScript maths is not deterministic across browsers.** Only `+ - * /` and `Math.sqrt` are guaranteed bit-identical. `Math.sin`, `cos`, `atan2`, `exp` and `pow` can differ between Chrome, Safari, Firefox and Node. So the sim uses its own `dsin/dcos/datan2/powCurve` (in `dmath.ts`), and that includes track geometry, because colliders are built from it.
- **Proof:** the same 25-second chaotic input stream and a full bot run give identical fingerprints in Node and in headless Chrome (`b75849a3a36acb6b` / `fb720c2cb8b1b742` at physics version `rapier-0.21.0+h37039d27`). The automated suite re-runs 50 times by default, and `DET_RUNS=1000` runs the full 1,000.
- **Each attempt restores a world snapshot** (Rapier `takeSnapshot`/`restoreSnapshot`), so the 1st attempt and the 50th start bit-identically. F-restart takes about 8 ms.
- **Physics version** = `rapier-<version>+h<hash of handling config>`. Any tuning change makes a new version, which invalidates old replays (intended).
- **Inputs are quantised** to integers per tick: steer −100..100, throttle 0..100, brake 0..100, drift 0/1. That's 4 bytes per tick, so a 40 s run is about 19 KB raw and much less compressed.
- **Times are sub-tick accurate.** The finish/checkpoint crossing is interpolated within the tick, then rounded to the millisecond, so you get real `32.137`-style times, not multiples of 8.3 ms.

## Handling model
- The raycast vehicle handles suspension and tyre contact. An **arcade layer** on top does the feel: direct engine acceleration along the nose (power curve to top speed), lateral grip that turns part of a slide back into forward speed, a yaw assist that makes the car rotate at a set rate for a given steer input, downforce, air control (steer = yaw, gas/brake = pitch), self-levelling in the air, and anti-roll.
- **Drift** is a held button (Space / B / DRIFT) that lowers lateral grip and raises turn rate. There's no drift-charge or boost meter.
- **Walls:** the kerb barriers are one smooth continuous collision mesh per run. Separate boxes made the car snag on corners and stop dead. While scraping, the car loses grip and swings to run along the wall. Measured from 115 km/h: a light glance costs about 10–20 km/h, full lock into the wall about 40 km/h, and a head-on hit bounces you.
- **Falling** (into the canal, flipped for 1.5 s, or out of the map) respawns you at the last checkpoint with your speed there and a **+2.000 s** penalty. The run stays valid.
- **R (checkpoint restart)** respawns at the last checkpoint with your speed there and marks the run PRACTICE. Practice runs never save as PBs.
- **Starting values are my best guess at a Swervle-like feel** (quick turn-in, grippy, light slides, short airtime). They need your reference clips/notes to match properly.

## Track format (preview of Phase 2)
- Centreline = Catmull-Rom spline through control points (x, z). Height, width and banking are linear between points, so a ramp can have a sharp lip. A `gap: true` segment has no road (jumps).
- Checkpoints are control point indices: `[start, cp1, …, finish]`.
- Suburban scenery (houses, trees, bins, lights, driveways) is generated from a seed. Houses and trees are solid. Bins and lights are cosmetic for now.

## UI and controls
- Fonts: Space Grotesk (headings/UI) + JetBrains Mono (times), bundled locally (no Google Fonts call).
- Accent colour per track is used for barrier caps, checkpoint gates, the speed arc and buttons.
- Until there's a leaderboard (Phase 4), the second split line compares you against a **target** (author time spread across the track by distance) instead of the daily #1.
- The admin tuner is opened with **`** for now, or a TUNE button with `?admin=1`. It gets locked to the admin role in Phase 4.
- Touch controls appear automatically on touch screens. They can be forced on or off in Settings.

## Update — hills, rollover, menu, leaderboard (11 Dec)
- **Terrain:** deterministic value-noise hills (`src/sim/terrain.ts`) on a 2.5 m grid, one collision mesh shared with the renderer. The road follows a smoothed ground profile. The ground blends into the road over about 16 m each side. The creek under the jump is carved below the water level, and falling in counts as falling off.
- **No kerb walls:** removed at your request. Running wide puts you on grass, which has 55% grip and 60% top speed. Houses and trees are still solid, so the old wall-glance handling still applies to them.
- **Rollover:** cornering load (yaw rate × speed) rolls the car around its long axis. Above `rollThreshold` (50 m/s²) it gets much stronger, so full lock at high speed tips the car. Being upside down or on your side for 1.5 s respawns you with the fall penalty.
- **Leaderboard (preview):** on the Claude-hosted page, times go to the page's shared database. Each signed-in player has one row, which only they can write, and only improvements are saved. This is client-trusted, so it isn't cheat-proof. Phase 4 replaces it with Supabase plus server re-simulation. Elsewhere it falls back to this-device storage.
- **Splits vs #1:** the second split line now uses the current #1's splits when the board has any, otherwise the target time.
- **Author/target time** lowered to 29.0 s (the bot does 30.3 s).

## Online (Phases 3–10, 11 Dec)
- **Replays:** inputs only, run-length encoded and base64url'd (a 40 s run is a few KB). Share links are `#r=<track>~<physics>~<time>~<data>`; opening one rebuilds the track and re-simulates the run. The replay viewer has play/pause, 0.25–4× speed, scrubbing, and chase / orbit / track-side / overhead cameras.
- **Ghosts:** your PB ghost is always on (Settings can hide ghosts and name tags), plus up to 3 picked from the leaderboard. Ghost paths are re-simulated from inputs, so a ghost can only do what the physics allows.
- **No separate multiplayer server.** Instead of Colyseus on Fly.io (you chose not to set up Fly), multiplayer uses **Supabase Realtime** channels: presence for the lobby, broadcast for chat, start/GO and 10 Hz car poses. Everyone builds the same seeded track locally, so only poses travel. Remote cars are drawn 150 ms behind real time for smoothness. Fine for 10 players; it isn't authoritative, so multiplayer results only give capped podium coins and never touch the daily board.
- **Run validator:** the Node service from the brief runs as a **GitHub Actions job every 30 minutes** (`scripts/verify-runs.ts`), re-simulating each pending run with the shared physics code. Supabase Edge Functions were measured and ruled out: track generation takes ~2.6 s of CPU and a re-sim ~1.5 s, over Edge Functions' 2 s CPU limit. Two more checks run alongside it: the admin can verify the queue from their own browser, and every player who downloads a pending run as a ghost re-simulates it anyway and reports a mismatch.
- **Instant server checks** on every submission (in `submit_run`): signed in, not banned, rate limits (8/min, 200/h), current physics version (once the admin requires one), today's track only, splits strictly increasing and matching the time, enough inputs for the time, not faster than the configured minimum, and not 3 s+ ahead of #1 (flags `big_jump`). Flagged runs are hidden and go to the review queue. Nothing is auto-banned.
- **Pending runs count** on the board (marked with a dot) until verified, so the board works even before the GitHub secret is added. A failed re-sim flags the run.
- **Guest accounts = Supabase anonymous sign-in.** Saving a driver name creates one, so players can post times without an email. Adding an email upgrades the same account. Local PBs and stats stay on each device; merging two existing accounts isn't supported.
- **Archive runs** are saved as local PBs and not posted; past days' boards only ever contain runs made on that day.
- **Admin access** uses a one-time claim code (in `private.secrets`) instead of hard-coding your email.
- **Coins:** daily first finish 10, PB 3 (max 5 a day), participation 5, top 100 +25, top 10 +75, #1 +200, achievements 20 each, multiplayer podium 30/20/10 (max 3 a day), season end 1000 / 400 / 100 for #1 / top 10 / top 100. All editable in Admin → Economy. Every change is a row in `coin_transactions`.
- **Paints:** the two starter paints are free; the other six built-ins cost 150–600. Creator liveries are a 512×512 PNG laid out on a UV template (left side, right side, bonnet, roof), drawn as decal panels over the paint. Uploads go to the public `liveries` bucket (PNG only, 512 KB max, creators only, own folder only).
- **Videos:** the daily render is uploaded as a **GitHub Release** asset rather than Supabase Storage, because writing to Storage from GitHub would need your Supabase secret key in GitHub. Releases are free and handle big files. The Videos tab embeds your channel's uploads playlist (no API key needed) and lists the daily renders. LIVE is a manual toggle; automatic live detection needs a YouTube Data API key.
- **Sound** is all synthesised (WebAudio): a 5-gear engine model, tyre squeal from sideways slip, surface rumble, wind, location ambience (birds, crickets, surf, city hum, wind, rain), generative music and SFX. There are no audio files to download.
- **Offline:** a service worker precaches the whole game. Offline you can race today's track (if you opened it once online) and any practice track; times are kept on the device.

## Polish round (11 Dec)
- **Bots:** five gamer-tag drivers per daily track, generated from the track id so every player sees the same five. Each is a real run driven through the shared physics with its own skill level and mistakes, so the times are believable and the ghosts can only do what the car can do. They live only in the browser: they're merged into the board for display, never written to the database, and never take a real player's coins, rank rewards or season points.
- **Daily video** now shows every player at once (the leader drives, places 2–5 are ghosts, everyone else is a simple instanced car), is vertical for Shorts/TikTok/Reels, and ends on the top 5 with times plus the player with the most attempts (`attempts` table, `record_attempt`, `get_day_summary`). It renders at 06:35 UTC (4:35 pm AEST, after the 4 pm close), is attached to a GitHub Release, then `scripts/post-video.mjs` posts it to each platform whose secrets are set.
- **Art style:** everything built with the shared builder is pulled toward one warm palette (capped saturation, lifted darks) with a soft base shade, plus framed windows and roof trims, so the props read as one set.
- **Fixes:** checkpoint posts go deep into the ground and the gate line follows the road's slope and banking; boost pads point along the direction of travel; ghosts stay hidden on the menu and their name tags hide when they're right next to you.
- **Ghost picker:** you choose which ghosts you race (up to 6), from the menu's Ghosts button, the finish screen or the leaderboard. Picks are saved per track; until you pick, it's your PB plus the 3 fastest bots.
- **Bug fixes (11 Dec evening):** buttons without a `data-a` attribute (Solo → Past tracks / Practice, and the leaderboard's Ghost / Watch) did nothing because the click handler bailed out early. The Videos tab now embeds the channel's Shorts list (`UUSH…`): YouTube's plain uploads list won't embed for a Shorts-only channel. Bot and ghost re-simulation now yield every ~20 ms so the menu doesn't stutter while they build.
