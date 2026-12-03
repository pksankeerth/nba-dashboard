# NBA Morning Triage — standalone React + Vite app (Vercel-ready)

A standalone export of the Muse "NBA Morning Triage" Space. No Muse
backend: a lightweight Vercel serverless route fetches the games, and all
watch-mode tags are stored in browser `localStorage`.

## Run locally

```bash
npm install
npx vercel dev   # recommended — runs Vite + the /api/games function together
# or: npm run dev  # Vite only; the UI falls back to direct browser fetching
```

## Deploy to Vercel

1. Push this folder to a GitHub repo, or run `npx vercel` in this folder.
2. In Vercel: Framework = **Vite**, Build = `npm run build`, Output = `dist`.
   (`vercel.json` already sets those.) The `api/` folder deploys
   automatically as serverless functions — no extra config.

## API route — `GET /api/games`

`api/games.js` is a Vercel Serverless Function. It fetches the daily NBA
schedule / box scores server-side from the public NBA live scoreboard
feed (`cdn.nba.com/.../todaysScoreboard_00.json`), falling back to ESPN's
public scoreboard endpoint — so the browser never hits NBA CORS limits.

- Optional query: `?date=YYYY-MM-DD` (specific dates are served by ESPN;
  the NBA live feed only carries today).
- Returns per game: `gameId` (unique NBA game ID), `startTimeUtc`,
  `startTimeIst`, `istDate`, `status` (`scheduled` / `live` / `final`),
  `statusText`, `period`, `clock`, `overtime`, home/away team + scores,
  and `pointMargin` (absolute score difference, `null` before tip-off).
- Response is edge-cached for 60s (`s-maxage`).

The React app calls `/api/games` first, and only falls back to direct
browser fetching if the route is unavailable (e.g. plain `vite dev`).

## UI

Basketball black & leather-brown theme (obsidian `#080706` / `#0E0B09`,
leather `#C8641D`, burnt amber `#E07A2E`, cream text) with frosted
dark-leather glassmorphism cards over a slowly drifting ambient
court-glow background. Watch modes are 1-click pills on each card (no
dropdown). Games are grouped into collapsible sections in this order —
To Triage, Recaps Only, YouTube Highlights Only, All Possessions,
Full Game — with live counts, and Watched as a collapsible drawer at the
bottom. Top filter pills follow the same order (All first).

## How the dashboard works

- **Times:** every tip-off is converted to IST (`Asia/Kolkata`), in the
  API response and in the UI.
- **Spoiler-Free Mode:** ON by default. Final scores stay hidden behind
  an Excitement Cue — Overtime / Clutch (≤5 pts) / Competitive / Blowout,
  derived from `pointMargin` and period — until you click **Reveal score**
  on that card (or turn the toggle off). Live games show "In Progress";
  quarter/clock only appear when spoiler mode is off. Upcoming games
  show "Starts at … IST".
- **Tags (persistent, localStorage):** each card has the 6 watch modes —
  To Triage (default), YouTube Highlights Only, Recaps Only,
  All Possessions, Full Game, Watched. Tags live in their own
  `localStorage` map (`nba-triage-tags-v1`) **keyed by gameId**, separate
  from game data, so a refresh can never overwrite them. Games accumulate
  in a local cache (`nba-triage-games-v1`) for multi-day backlogs; filter
  by tag pill or date pill. Games tagged **Watched** move to the
  collapsible **Completed** section at the bottom.
- **Launchers:** "Open on NBA.com" goes to that game's official
  nba.com/game page (League Pass replay / All Possessions / Recap);
  "YouTube Highlights" opens a YouTube search for
  `[Away] vs [Home] Full Game Highlights [Date]`.
- **Refresh:** the **Refresh Games** button re-calls `/api/games` anytime.
  (The Muse Space's 7:30 / 11:30 AM IST background syncs become fetch-on-open
  + manual refresh in this standalone version.)

## Notes

- Clearing browser site data clears tags/reveals, as with any
  localStorage app. Tags are per-browser/per-device.
