// Data fetching.
//
// Primary source: our own Vercel serverless route GET /api/games
// (api/games.js), which fetches the public NBA live scoreboard feed
// server-side — bypassing browser CORS limits on cdn.nba.com — and
// returns gameId, IST start time, status and point margin per game.
//
// Fallbacks (used under plain `vite dev`, where /api isn't running, or
// if the route is down): direct browser fetch of the NBA feed, then
// ESPN's CORS-open scoreboard.
//
// Games are normalised to a single shape and keyed by their unique NBA
// gameId everywhere in the app, so a refresh upserts by gameId and can
// never create duplicates or overwrite a saved watch-mode tag (tags live
// in a separate localStorage map — see App.jsx).

const SCOREBOARD_URL =
  'https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json'

function team(t) {
  if (!t) return { name: 'TBD', city: '', tricode: '???', fullName: 'TBD', score: null }
  const city = t.teamCity || ''
  const name = t.teamName || ''
  return {
    name,
    city,
    tricode: t.teamTricode || '',
    fullName: `${city} ${name}`.trim(),
    score: typeof t.score === 'number' ? t.score : null,
  }
}

export function normaliseNbaGame(g) {
  const home = team(g.homeTeam)
  const away = team(g.awayTeam)
  // gameStatus: 1 = scheduled, 2 = live, 3 = final
  const status = g.gameStatus === 3 ? 'final' : g.gameStatus === 2 ? 'live' : 'scheduled'
  return {
    gameId: String(g.gameId),
    status,
    statusText: g.gameStatusText || '',
    period: g.period || 0,
    clock: g.gameClock || '',
    tipoffUtc: g.gameTimeUTC || null,
    home,
    away,
    source: 'nba',
  }
}

// ESPN fallback (CORS-open) — used only if the NBA feed is unreachable
// from the browser. gameIds are namespaced so they never collide with
// real NBA gameIds in the cache / tag maps.
async function fetchEspnFallback() {
  const res = await fetch(
    'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard',
  )
  if (!res.ok) throw new Error(`ESPN fallback failed: ${res.status}`)
  const data = await res.json()
  return (data.events || []).map((e) => {
    const comp = e.competitions?.[0]
    const competitors = comp?.competitors || []
    const homeC = competitors.find((c) => c.homeAway === 'home') || {}
    const awayC = competitors.find((c) => c.homeAway === 'away') || {}
    const state = e.status?.type?.state
    const mk = (c) => ({
      name: c.team?.name || 'TBD',
      city: c.team?.location || '',
      tricode: c.team?.abbreviation || '',
      fullName: c.team?.displayName || 'TBD',
      score: c.score != null && c.score !== '' ? Number(c.score) : null,
    })
    return {
      gameId: `espn-${e.id}`,
      status: state === 'post' ? 'final' : state === 'in' ? 'live' : 'scheduled',
      statusText: e.status?.type?.shortDetail || '',
      period: e.status?.period || 0,
      clock: e.status?.displayClock || '',
      tipoffUtc: e.date || null,
      home: mk(homeC),
      away: mk(awayC),
      source: 'espn',
    }
  })
}

function normaliseApiGame(g) {
  return {
    gameId: String(g.gameId),
    status: g.status,
    statusText: g.statusText || '',
    period: g.period || 0,
    clock: g.clock || '',
    tipoffUtc: g.startTimeUtc || null,
    pointMargin: g.pointMargin ?? null,
    home: g.homeTeam,
    away: g.awayTeam,
    source: g.gameId && String(g.gameId).startsWith('espn-') ? 'espn' : 'nba',
  }
}

async function fetchViaApi() {
  const res = await fetch('/api/games', { cache: 'no-store' })
  if (!res.ok) throw new Error(`api/games failed: ${res.status}`)
  const data = await res.json()
  if (!data.games?.length) throw new Error('api/games returned no games')
  return data.games.map(normaliseApiGame)
}

export async function fetchTodaysGames() {
  try {
    return await fetchViaApi()
  } catch (apiErr) {
    console.warn('/api/games unavailable, falling back to direct fetch:', apiErr)
  }
  try {
    const res = await fetch(SCOREBOARD_URL, { cache: 'no-store' })
    if (!res.ok) throw new Error(`NBA feed failed: ${res.status}`)
    const data = await res.json()
    const games = data?.scoreboard?.games || []
    if (!games.length) throw new Error('NBA feed returned no games')
    return games.map(normaliseNbaGame)
  } catch (err) {
    console.warn('NBA feed unavailable, using ESPN fallback:', err)
    return fetchEspnFallback()
  }
}

export function nbaComUrl(game) {
  if (game.source === 'espn') return 'https://www.nba.com/games'
  const slug = `${game.away.tricode.toLowerCase()}-vs-${game.home.tricode.toLowerCase()}-${game.gameId}`
  return `https://www.nba.com/game/${slug}`
}

export function youtubeUrl(game, dateLabel) {
  const q = `${game.away.fullName} vs ${game.home.fullName} Full Game Highlights ${dateLabel}`
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`
}

export function excitementCue(game) {
  if (game.status !== 'final') return null
  if (game.period > 4) return 'Overtime'
  const diff = game.pointMargin ?? (
    game.home.score != null && game.away.score != null
      ? Math.abs(game.home.score - game.away.score)
      : null
  )
  if (diff == null) return null
  if (diff <= 5) return 'Clutch'
  if (diff <= 15) return 'Competitive'
  return 'Blowout'
}

const istDateFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
})
const istTimeFmt = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true,
})
const istLongFmt = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
})
const ytDateFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Kolkata', month: 'long', day: 'numeric', year: 'numeric',
})

export function istDateKey(iso) {
  if (!iso) return 'unknown'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? 'unknown' : istDateFmt.format(d)
}
export function istTime(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : istTimeFmt.format(d).toUpperCase()
}
export function istLongDate(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : istLongFmt.format(d)
}
export function youtubeDateLabel(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : ytDateFmt.format(d)
}

// Primary signature broadcast colors for all 30 NBA teams (crisp white #F8FAFC
// for light/white-accent identities like Washington Wizards and Brooklyn Nets).
export const NBA_TEAM_COLORS = {
  ATL: '#E03A3E', // Atlanta Hawks
  BOS: '#007A33', // Boston Celtics
  BKN: '#F8FAFC', // Brooklyn Nets
  CHA: '#00788C', // Charlotte Hornets
  CHI: '#CE1141', // Chicago Bulls
  CLE: '#860038', // Cleveland Cavaliers
  DAL: '#00538C', // Dallas Mavericks
  DEN: '#FEC524', // Denver Nuggets
  DET: '#C8102E', // Detroit Pistons
  GSW: '#1D428A', // Golden State Warriors
  HOU: '#CE1141', // Houston Rockets
  IND: '#FDBB30', // Indiana Pacers
  LAC: '#C8102E', // LA Clippers
  LAL: '#552583', // Los Angeles Lakers
  MEM: '#5D76A9', // Memphis Grizzlies
  MIA: '#98002E', // Miami Heat
  MIL: '#00471B', // Milwaukee Bucks
  MIN: '#236192', // Minnesota Timberwolves
  NOP: '#B4975A', // New Orleans Pelicans
  NYK: '#F58426', // New York Knicks
  OKC: '#007AC1', // Oklahoma City Thunder
  ORL: '#0077C0', // Orlando Magic
  PHI: '#006BB6', // Philadelphia 76ers
  PHX: '#E56020', // Phoenix Suns
  POR: '#E03A3E', // Portland Trail Blazers
  SAC: '#5A2D81', // Sacramento Kings
  SAS: '#C4CED4', // San Antonio Spurs
  TOR: '#CE1141', // Toronto Raptors
  UTA: '#753BBD', // Utah Jazz
  WAS: '#F8FAFC', // Washington Wizards
}

// ESPN / alternate tricode aliases mapped to standard 3-letter NBA tricodes.
const TRICODE_ALIASES = {
  BRK: 'BKN',
  CHO: 'CHA',
  GS: 'GSW',
  NO: 'NOP',
  NY: 'NYK',
  PHO: 'PHX',
  SA: 'SAS',
  UTAH: 'UTA',
  WSH: 'WAS',
}

const TEAM_NAME_TO_TRICODE = {
  hawks: 'ATL',
  celtics: 'BOS',
  nets: 'BKN',
  hornets: 'CHA',
  bulls: 'CHI',
  cavaliers: 'CLE',
  mavericks: 'DAL',
  nuggets: 'DEN',
  pistons: 'DET',
  warriors: 'GSW',
  rockets: 'HOU',
  pacers: 'IND',
  clippers: 'LAC',
  lakers: 'LAL',
  grizzlies: 'MEM',
  heat: 'MIA',
  bucks: 'MIL',
  timberwolves: 'MIN',
  pelicans: 'NOP',
  knicks: 'NYK',
  thunder: 'OKC',
  magic: 'ORL',
  '76ers': 'PHI',
  sixers: 'PHI',
  suns: 'PHX',
  'trail blazers': 'POR',
  blazers: 'POR',
  kings: 'SAC',
  spurs: 'SAS',
  raptors: 'TOR',
  jazz: 'UTA',
  wizards: 'WAS',
}

export function getTeamColor(teamObj) {
  if (!teamObj) return '#E07A2E'
  const rawCode = String(teamObj.tricode || '').trim().toUpperCase()
  const code = TRICODE_ALIASES[rawCode] || rawCode
  if (NBA_TEAM_COLORS[code]) return NBA_TEAM_COLORS[code]

  const nameKey = String(teamObj.name || '').trim().toLowerCase()
  if (TEAM_NAME_TO_TRICODE[nameKey]) {
    return NBA_TEAM_COLORS[TEAM_NAME_TO_TRICODE[nameKey]]
  }

  const full = String(teamObj.fullName || '').toLowerCase()
  for (const [k, tri] of Object.entries(TEAM_NAME_TO_TRICODE)) {
    if (full.includes(k)) return NBA_TEAM_COLORS[tri]
  }
  return '#E07A2E'
}
