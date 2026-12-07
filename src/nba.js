// Data fetching & IST formatting utilities.
//
// Primary source: our own Vercel / Vite route GET /api/games (api/games.js),
// which loads the complete NBA season schedule (scheduleLeagueV2.json)
// overlaid with today's live scoreboard (todaysScoreboard_00.json) server-side,
// bypassing browser CORS limits on cdn.nba.com.
//
// Games are normalised to a single shape and keyed by their unique NBA
// gameId everywhere in the app, so a refresh upserts by gameId and can
// never create duplicates or overwrite saved watch-mode tags.

const SCHEDULE_URL =
  'https://cdn.nba.com/static/json/staticData/scheduleLeagueV2.json'
const SCOREBOARD_URL =
  'https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json'

function team(t, status) {
  if (!t || (!t.teamName && !t.teamCity && !t.teamTricode)) {
    return { name: 'TBD', city: '', tricode: 'TBD', fullName: 'TBD', score: null }
  }
  const city = t.teamCity || ''
  const name = t.teamName || ''
  const fullName = `${city} ${name}`.trim() || 'TBD'
  return {
    name: name || 'TBD',
    city,
    tricode: t.teamTricode || 'TBD',
    fullName,
    score: status !== 'scheduled' && typeof t.score === 'number' ? t.score : null,
  }
}

function inferSchedulePeriod(status, statusText) {
  if (status !== 'final') return 0
  const m = String(statusText || '').match(/final\/(\d*)ot/i)
  if (m) {
    const otCount = m[1] ? Number(m[1]) : 1
    return 4 + (Number.isFinite(otCount) && otCount > 0 ? otCount : 1)
  }
  return 4
}

export function normaliseNbaGame(g) {
  // gameStatus: 1 = scheduled, 2 = live, 3 = final
  const status = g.gameStatus === 3 ? 'final' : g.gameStatus === 2 ? 'live' : 'scheduled'
  const statusText = g.gameStatusText || ''
  return {
    gameId: String(g.gameId),
    status,
    statusText,
    period: g.period || inferSchedulePeriod(status, statusText),
    clock: g.gameClock || '',
    tipoffUtc: g.gameDateTimeUTC || g.gameTimeUTC || g.gameDateUTC || null,
    home: team(g.homeTeam, status),
    away: team(g.awayTeam, status),
    source: 'nba',
  }
}

// ESPN fallback (CORS-open) — used only if /api/games and NBA feeds are unreachable.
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
    const status = state === 'post' ? 'final' : state === 'in' ? 'live' : 'scheduled'
    const mk = (c) => ({
      name: c.team?.name || 'TBD',
      city: c.team?.location || '',
      tricode: c.team?.abbreviation || '',
      fullName: c.team?.displayName || 'TBD',
      score:
        status !== 'scheduled' && c.score != null && c.score !== ''
          ? Number(c.score)
          : null,
    })
    return {
      gameId: `espn-${e.id}`,
      status,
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
  const ct = res.headers.get('content-type') || ''
  if (!res.ok || !ct.includes('application/json')) {
    throw new Error(`api/games failed: ${res.status}`)
  }
  const data = await res.json()
  if (!data.games?.length) throw new Error('api/games returned no games')
  return data.games.map(normaliseApiGame)
}

export async function fetchSeasonGames() {
  try {
    return await fetchViaApi()
  } catch (apiErr) {
    console.warn('/api/games unavailable, falling back to direct fetch:', apiErr)
  }
  try {
    const [scheduleRes, todayRes] = await Promise.allSettled([
      fetch(SCHEDULE_URL, { cache: 'no-store' }),
      fetch(SCOREBOARD_URL, { cache: 'no-store' }),
    ])
    const byId = new Map()
    if (scheduleRes.status === 'fulfilled' && scheduleRes.value.ok) {
      const data = await scheduleRes.value.json()
      const rawGames = (data?.leagueSchedule?.gameDates || []).flatMap((d) => d.games || [])
      for (const g of rawGames) {
        const norm = normaliseNbaGame(g)
        byId.set(norm.gameId, norm)
      }
    }
    if (todayRes.status === 'fulfilled' && todayRes.value.ok) {
      const data = await todayRes.value.json()
      for (const g of data?.scoreboard?.games || []) {
        const norm = normaliseNbaGame(g)
        byId.set(norm.gameId, norm)
      }
    }
    if (byId.size > 0) return Array.from(byId.values())
    throw new Error('Direct NBA feeds returned no games')
  } catch (err) {
    console.warn('NBA feeds unavailable, using ESPN fallback:', err)
    return fetchEspnFallback()
  }
}

export const fetchTodaysGames = fetchSeasonGames

export function nbaComUrl(game) {
  if (game.source === 'espn') return 'https://www.nba.com/games'
  const awayTri = game.away?.tricode
  const homeTri = game.home?.tricode
  if (!awayTri || !homeTri || awayTri === 'TBD' || homeTri === 'TBD') {
    return `https://www.nba.com/game/${game.gameId}`
  }
  const slug = `${awayTri.toLowerCase()}-vs-${homeTri.toLowerCase()}-${game.gameId}`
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
const calMonthFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC', month: 'long', year: 'numeric',
})
const calWeekdayFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' })
const calDayNumFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', day: 'numeric' })
const calShortMonthFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short' })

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
export function formatCalendarTrigger(dateKey) {
  if (!dateKey || dateKey === 'All') return null
  const d = new Date(`${dateKey}T12:00:00Z`)
  if (Number.isNaN(d.getTime())) return null
  return {
    monthYear: calMonthFmt.format(d),
    dayLabel: `${calWeekdayFmt.format(d)}, ${calDayNumFmt.format(d)} ${calShortMonthFmt.format(d)}`,
  }
}
export function formatMonthYear(year, month) {
  return calMonthFmt.format(new Date(Date.UTC(year, month, 1)))
}
export function parseDateKeyParts(dateKey) {
  const m = String(dateKey || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return null
  return { year: Number(m[1]), month: Number(m[2]) - 1, day: Number(m[3]) }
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
