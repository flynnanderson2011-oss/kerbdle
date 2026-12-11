# Kerbdle

A daily 3D time-trial racer for the browser. One new track every day at **4:00 pm AEST** (06:00 UTC), the same for everyone worldwide.

- **Play:** https://kerbdle.netlify.app
- **Feature checklist:** `FEATURES.md` · **Choices I made:** `DECISIONS.md` · **Track format:** `TRACK_SCHEMA.md`

What's in it: 20 generated location types, mutators, deterministic physics, replays and ghosts, accounts, a server-checked daily leaderboard, seasons, coins, a shop, a creator paint editor, achievements, live multiplayer, an admin panel, the daily "top 100 at once" video, sound and offline play.

---

## Run it on your computer

You need **Node.js 20 or newer** (the LTS from https://nodejs.org).

```bash
npm install
npm run dev
```

Open the address it prints (usually http://localhost:5173). On your phone (same Wi-Fi), open the "Network" address.

## Controls

| Action | Keyboard | Gamepad | Touch |
|---|---|---|---|
| Steer | A / D or ← / → | Left stick | Drag on the left half |
| Accelerate | W or ↑ | RT or A | GAS |
| Brake / reverse | S or ↓ | LT or X | BRAKE |
| Drift | Space | B | DRIFT |
| Full restart | F | Y | F |
| Checkpoint restart (practice only) | R | View/Back | R |
| Pause | Esc | Menu/Start | II |

Everything can be rebound in **Settings**; mouse and tilt steering are there too.

---

## How the pieces fit

| Piece | Where it runs | Cost |
|---|---|---|
| The game (static files) | Netlify (`kerbdle.netlify.app`) | Free |
| Accounts, leaderboards, coins, shop, admin data, multiplayer messaging | Supabase project **kerbdle** (Tokyo) | Free tier |
| Run verifier (re-simulates every pending run) | GitHub Actions, every 30 min | Free (public repo) |
| Daily "everyone at once" video + auto-posting | GitHub Actions, 06:35 UTC daily → GitHub Releases → YouTube/TikTok/Instagram | Free (public repo) |

### Supabase
- Project URL and publishable key are in `src/net/supa.ts`. The publishable key is **meant** to be public; every table has row-level security and every write that matters goes through a database function that checks the caller (`supabase/schema.sql`).
- **To rebuild the database from scratch:** open the Supabase SQL editor, paste `supabase/schema.sql`, run it. It's safe to run again; it never overwrites your settings.
- The daily close (ranks → season points → coins → achievements → video job) runs at **06:05 UTC** via `pg_cron` (`kerbdle-nightly`).
- **Tomorrow's track is secret:** each day's seed is an HMAC of the date with a random salt stored in `private.secrets`, released by `get_daily()` only once the day has started.
- **Auth:** guest accounts (anonymous sign-in) are created when a player saves a name. They can add an email to keep the account, or sign in on another device with an email link.
  - Supabase's built-in email sender is limited to a few emails an hour. For real traffic add your own SMTP (Authentication → Emails → SMTP), e.g. Resend's free tier.
  - **Google / Discord sign-in:** create the OAuth app with that provider, paste its client id and secret in Supabase (Authentication → Sign In / Providers), then list it in Admin → Settings → Sign-in buttons (e.g. `google,discord`).

### GitHub Actions (one-time setup)
1. Open the game, go to **Admin → Videos**, copy the **render key**.
2. On GitHub: repository **Settings → Secrets and variables → Actions → New repository secret**. Name: `KERBDLE_RENDER_KEY`, value: the key.
3. `verify-runs.yml` then checks runs every 30 minutes, and `daily-video.yml` renders the daily video. Both can be run by hand from the **Actions** tab ("Run workflow"); the video one takes a date.

### The daily video and auto-posting
At **4:35 pm AEST** every day `daily-video.yml` renders **every player's best run racing at once** (plus the 5 house bots) as a vertical 720×1280 video: date + track title, the race with a live top 5, then a results card with the **top 5 times** and **who had the most attempts**. It's attached to a GitHub Release, shown in the game's Videos tab, and posted to each platform whose secrets you've added (same secrets page as above):

| Platform | Secrets | One-time setup |
|---|---|---|
| YouTube (as a Short) | `YT_CLIENT_ID`, `YT_CLIENT_SECRET`, `YT_REFRESH_TOKEN` | Google Cloud console → new project → enable **YouTube Data API v3** → OAuth consent screen (External) → **Publish app** (in Testing the refresh token dies after 7 days) → Clients → **Web application** with redirect URI `https://developers.google.com/oauthplayground`. Get a refresh token once with the [OAuth Playground](https://developers.google.com/oauthplayground) (gear → use your own client id/secret → scope `https://www.googleapis.com/auth/youtube.upload` → sign in and pick the Kerbdle channel → exchange code). **Uploads from an unaudited API project are locked to private**, so also submit the [YouTube API audit form](https://support.google.com/youtube/contact/yt_api_form). |
| TikTok | `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_REFRESH_TOKEN` | developers.tiktok.com → create an app → Login Kit + **Content Posting API** (Direct Post), scope `video.publish` → authorise @kerbdle once for a refresh token (valid 1 year). **Until TikTok audits the app it can only post to a private TikTok account, as private posts**, and the audit expects a posting screen the creator reviews, so fully automatic public posting isn't realistic. |
| Instagram (as a Reel) | `IG_USER_ID`, `IG_ACCESS_TOKEN` | Make @kerbdle a Professional (Creator/Business) account → developers.facebook.com → create an app with the Instagram use case → **API setup with Instagram login** → add `instagram_business_content_publish` → Generate access tokens → Add account → Generate token (long-lived, 60 days). The id shown next to the account is `IG_USER_ID`. The script refreshes the token each run; if posts stop after about 2 months, generate a new one. |

Without a platform's secrets, that platform is skipped and the video is still made. To post a past day again: Actions → Daily race video → Run workflow.

### Deploying a new version of the game
```bash
npm run build                     # output in dist/
```
Then either drag the `dist` folder (or a zip of it) onto the Netlify project's **Deploys** page, or connect the GitHub repo in Netlify (build command `npm run build`, publish directory `dist`) so every push deploys itself.

If you change anything in `handling.config.ts`, the physics version changes. Go to **Admin → Settings → Require current version** after deploying, so old cached clients can't post times.

---

## Running Kerbdle (admin)

**Become admin (once):** open the game → Profile → save a driver name → "Have an admin code?" → enter the code from the setup message. The code works once.

Then **Profile → Open admin panel** (or open `https://kerbdle.netlify.app/#admin`):

| Section | What it does |
|---|---|
| Dashboard | Players and runs today, sign-ups, flagged runs, runs awaiting re-sim, creator queue |
| Daily schedule | Queue a future day's place/mutator, or a whole custom track (paste JSON). Preview and drive it first |
| Leaderboards | Any day's runs: watch, remove, restore; recalculate a day |
| Anti-cheat | Flagged runs with reasons: watch, re-simulate, clear, remove, mark bot, ban. "Re-simulate pending runs in this browser" verifies the queue without GitHub |
| Users | Search, change role, grant/remove coins (with a reason), ban, mark bot, reset name |
| Creators | Approve/reject applications, review paint designs (set price, reject with a reason), feature or remove shop items |
| Economy | Coin rewards, season points table, season-end rewards, coin transaction log |
| Seasons | Edit dates/names, create, end a season now |
| Videos | Render jobs, download, copy YouTube title/description, channel/playlist ids, LIVE toggle + stream link, render key |
| Announcements | Banner on the main menu |
| Settings | Maintenance mode, feature switches, sign-in buttons, fastest allowed time, physics version, blocked words |
| Audit log | Every admin action |

**Prompt-to-track (Claude API)** is wired in the panel but switched off: it needs an Anthropic API key kept on a server. To turn it on, deploy a Supabase Edge Function that holds the key as a secret and forwards the prompt plus `TRACK_SCHEMA.md` to the API; until then, paste track JSON.

**Tuning the handling:** press **`** during a race (or open with `?admin` and tap TUNE). With `?admin`, **P** toggles the autopilot.

---

## Tests

```bash
npm test                       # determinism, generator and replay tests
DET_RUNS=1000 npm test         # full 1,000 re-run soak
npx tsx scripts/crosscheck.ts  # run fingerprints from Node (compare with __kerble.selftest() in the browser)
npx tsx scripts/gentest.ts     # generate and bot-validate a track for all 20 locations
KERBDLE_RENDER_KEY=… npx tsx scripts/verify-runs.ts   # verify pending runs from your computer
```
The database logic was tested against a local Postgres with Supabase stubs (submit, plausibility flags, PB coins, close-day twice, season end, shop, admin claim).

## Project layout

```
src/sim/            deterministic simulation (browser, Node verifier and video renderer all use it)
  handling.config.ts  every handling value, with comments
  sim.ts              Rapier world, car, arcade layer, checkpoints, hazards, obstacles
  generator.ts        seeded track generator + bot validation + daily recipe
  locations.ts        the 20 location kits and mutators
  track.ts terrain.ts geometry, scenery, terrain
  replay.ts           replay format, share links, trajectory re-simulation
src/game/           browser: renderer, world builder, HUD, input, audio, menus
  online.ts           accounts, profile, garage + shop, seasons, videos
  multiplayer.ts      Supabase Realtime lobbies and races
  painteditor.ts      creator paint editor
  admin.ts            admin panel
  broadcast.ts        daily video render mode (?render=YYYY-MM-DD)
  trailer.ts          trailer render mode (?trailer=1)
src/net/supa.ts     Supabase client + API wrappers
supabase/schema.sql the whole database: tables, security, functions, nightly job
scripts/            verifier, video renderer, auto-poster, test tools
.github/workflows/  tests, run verifier, daily video
```
