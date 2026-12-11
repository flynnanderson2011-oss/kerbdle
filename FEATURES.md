# Kerbdle feature checklist

Every feature from the build brief and our chats, with where it stands. Updated 11 Dec 2026.

✅ done · 🟡 done with a difference (see note) · ⚙️ needs a one-time setting from you

## Core game
| Feature | Status |
|---|---|
| Vite + TypeScript + Three.js, Rapier deterministic physics at 120 Hz | ✅ |
| Determinism across machines (browser = Node), 1,000-run soak | ✅ |
| Raycast car + arcade handling, all values in `handling.config.ts`, live tuner | ✅ Snappier steering since your "too smooth" note |
| Rollover when steering too hard at speed | ✅ |
| Checkpoints, ms timer, splits vs PB and #1, CLEAN sectors, F restart, R practice restart, fall penalty | ✅ |
| Keyboard, gamepad, mouse, touch, tilt, all rebindable | ✅ |
| 20 location types, seeded generator, bot validation, hazards, moving obstacles, route splits, water | ✅ |
| Mutators: rain, night, fog, low gravity, mirror | ✅ |
| Non-flat, varied terrain; no road-edge walls | ✅ |

## Replays and ghosts
| Feature | Status |
|---|---|
| Every run recorded (inputs only) | ✅ |
| Replay viewer: speed, scrub, 4 cameras | ✅ |
| PB ghost + up to 3 leaderboard ghosts, name tags | ✅ |
| Share replay links | ✅ |

## Online
| Feature | Status |
|---|---|
| Supabase backend, row-level security on everything | ✅ |
| Guest accounts, email sign-in links, unique names, profanity filter | ✅ |
| Google / Discord sign-in | ⚙️ Needs OAuth apps from Google/Discord (README) |
| Daily drop at 4 pm AEST, secret seeds, admin schedule queue | ✅ |
| Server checks on every run + rate limits | ✅ |
| Re-simulation of every run | ⚙️ Runs in GitHub Actions once you add the `KERBDLE_RENDER_KEY` secret. The admin browser verifier and ghost cross-checks work now |
| Flag → review queue (clear / remove / bot / ban), never auto-ban | ✅ |
| Daily leaderboard (top 100 + your row), archive of past days | ✅ |
| Seasons (6 weeks, points table, end-of-season coins + badges, archive) | ✅ |
| Coins ledger, rewards config | ✅ |
| Garage with 3D preview, shop (Featured / New / Popular / By creator) | ✅ |
| Achievements (9) with coin rewards | ✅ |
| Stats: attempts, completion rate, PB history chart, theoretical best, best sectors, placements, season points, multiplayer | ✅ |

## Multiplayer
| Feature | Status |
|---|---|
| Quick play, private lobbies with 6-character codes, up to 10 racers | 🟡 Supabase Realtime instead of a Colyseus server (DECISIONS.md) |
| Chat, live position board, results, rematch, podium coins | ✅ Tested live with two clients |

## Creators
| Feature | Status |
|---|---|
| Apply from Profile, admin approves | ✅ |
| Paint editor: colours, decal library, your own PNG decals, UV template download, full livery upload, live 3D preview | ✅ |
| Approval queue with price + reason; creator pages with sales counts | ✅ |

## Admin panel (all 12 sections)
| Feature | Status |
|---|---|
| Dashboard, schedule, leaderboards, anti-cheat, users, creators, economy, seasons, videos, announcements, settings, audit log | ✅ |
| Prompt-to-track with the Claude API | ⚙️ Needs an Anthropic API key on a server (you chose not to add one yet). Paste-JSON tracks work |

## Videos and livestream
| Feature | Status |
|---|---|
| Videos tab: official channel playlist, daily renders | ✅ ⚙️ Set the channel id in Admin → Videos |
| LIVE banner + embedded stream | 🟡 Manual toggle (auto-detect needs a YouTube API key) |
| Daily "everyone at once" video at 4 pm AEST: every player's run in one race (vertical 720×1280), live top 5, results card with the top 5 times and most attempts | ✅ GitHub Actions → GitHub Releases |
| Auto-posting the daily video to YouTube Shorts, TikTok and Instagram Reels | ✅ ⚙️ Needs the platform secrets in GitHub (see README) |
| 5 bot drivers on every daily track (real simulated runs, shown on the board and as ghosts) | ✅ |
| Ghost picker: choose up to 6 ghosts (your PB, bots, any player with a replay), saved per track | ✅ |
| Wordle-style "Share result" (day number, time, rank, a square per sector vs #1) | ✅ |
| Trailer render (`?trailer=1`, `node scripts/render-video.mjs trailer`) | ✅ |
| Upload to YouTube | ⚙️ Optional auto-upload with your OAuth secrets; otherwise download + copy title/description |

## Polish
| Feature | Status |
|---|---|
| Sound: engine, tyres, surfaces, wind, location ambience, music, SFX, volume sliders | ✅ |
| Installable app (PWA) + offline play | ✅ |
| Website: kerbdle.netlify.app | ✅ |
| kerbdle.com | ⚙️ Owned by someone else. Cancel the backorder (email drafted earlier) and buy kerbdle.au or kerbdle.com.au, then add it in Netlify |

## Extras I added
- Autopilot bot (**P**, admin), photo mode for marketing stills, a cross-machine determinism self-test, and crowd verification (anyone who downloads a pending run re-simulates it and reports mismatches).
