// Vercel Serverless Function — GET /api/games
//
// Fetches the complete NBA season schedule (past + today + future games)
// server-side from NBA.com's static full-season schedule feed and overlays
// today's live scoreboard for real-time quarter/clock/score updates.
// Falls back to NBA today's scoreboard or ESPN if needed.
//
// Query params:
//   ?date=YYYY-MM-DD   Optional. Filters the returned games to a specific
//                      IST (Asia/Kolkata) date. Omit for the full season.

const SCHEDULE_URL =
  'https://cdn.nba.com/static/json/staticData/scheduleLeagueV2.json'
const TODAY_URL =
  'https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json'
const ESPN_URL =
  'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard'

const NBA_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  Referer: 'https://www.nba.com/',
  Origin: 'https://www.nba.com',
}

const istTimeFmt = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
})
const istDateFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

function istFields(iso) {
  if (!iso) return { startTimeIst: null, istDate: null }
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return { startTimeIst: null, istDate: null }
  return {
    startTimeIst: istTimeFmt.format(d).toUpperCase(),
    istDate: istDateFmt.format(d),
  }
}

function finish(game) {
  const { startTimeIst, istDate } = istFields(game.startTimeUtc)
  const hasScores =
    game.status !== 'scheduled' &&
    game.homeTeam.score != null &&
    game.awayTeam.score != null
  return {
    ...game,
    startTimeIst,
    istDate,
    pointMargin: hasScores ? Math.abs(game.homeTeam.score - game.awayTeam.score) : null,
    overtime: (game.period || 0) > 4,
  }
}

function nbaTeam(t, status) {
  if (!t || (!t.teamName && !t.teamCity && !t.teamTricode)) {
    return { name: 'TBD', city: '', tricode: 'TBD', fullName: 'TBD', score: null }
  }
  const city = t.teamCity || ''
  const name = t.teamName || ''
  const fullName = `${city} ${name}`.trim() || 'TBD'
  // scheduleLeagueV2 sets score=0 on unplayed games; keep scheduled scores null.
  const score =
    status !== 'scheduled' && typeof t.score === 'number' ? t.score : null
  return {
    name: name || 'TBD',
    city,
    tricode: t.teamTricode || 'TBD',
    fullName,
    score,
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

async function fromNbaSchedule() {
  const res = await fetch(SCHEDULE_URL, { headers: NBA_HEADERS })
  if (!res.ok) throw new Error(`NBA schedule feed ${res.status}`)
  const data = await res.json()
  const gameDates = data?.leagueSchedule?.gameDates || []
  const rawGames = gameDates.flatMap((d) => d.games || [])
  if (!rawGames.length) throw new Error('NBA schedule feed returned no games')

  return rawGames.map((g) => {
    const status = g.gameStatus === 3 ? 'final' : g.gameStatus === 2 ? 'live' : 'scheduled'
    const statusText = g.gameStatusText || ''
    return finish({
      gameId: String(g.gameId),
      startTimeUtc: g.gameDateTimeUTC || g.gameDateUTC || null,
      status,
      statusText,
      period: inferSchedulePeriod(status, statusText),
      clock: '',
      homeTeam: nbaTeam(g.homeTeam, status),
      awayTeam: nbaTeam(g.awayTeam, status),
    })
  })
}

async function fromNbaToday() {
  const res = await fetch(TODAY_URL, { headers: NBA_HEADERS })
  if (!res.ok) throw new Error(`NBA today feed ${res.status}`)
  const data = await res.json()
  const games = data?.scoreboard?.games || []
  if (!games.length) throw new Error('NBA today feed returned no games')
  return games.map((g) => {
    const status = g.gameStatus === 3 ? 'final' : g.gameStatus === 2 ? 'live' : 'scheduled'
    return finish({
      gameId: String(g.gameId),
      startTimeUtc: g.gameTimeUTC || null,
      status,
      statusText: g.gameStatusText || '',
      period: g.period || 0,
      clock: g.gameClock || '',
      homeTeam: nbaTeam(g.homeTeam, status),
      awayTeam: nbaTeam(g.awayTeam, status),
    })
  })
}

async function fromEspn(dateParam) {
  const url = dateParam
    ? `${ESPN_URL}?dates=${dateParam.replaceAll('-', '')}`
    : ESPN_URL
  const res = await fetch(url, { headers: { Accept: 'application/json' } })
  if (!res.ok) throw new Error(`ESPN feed ${res.status}`)
  const data = await res.json()
  return (data.events || []).map((e) => {
    const competitors = e.competitions?.[0]?.competitors || []
    const state = e.status?.type?.state
    const status = state === 'post' ? 'final' : state === 'in' ? 'live' : 'scheduled'
    const mk = (c) => ({
      name: c?.team?.name || 'TBD',
      city: c?.team?.location || '',
      tricode: c?.team?.abbreviation || '',
      fullName: c?.team?.displayName || 'TBD',
      score:
        status !== 'scheduled' && c?.score != null && c.score !== ''
          ? Number(c.score)
          : null,
    })
    return finish({
      gameId: `espn-${e.id}`,
      startTimeUtc: e.date || null,
      status,
      statusText: e.status?.type?.shortDetail || '',
      period: e.status?.period || 0,
      clock: e.status?.displayClock || '',
      homeTeam: mk(competitors.find((c) => c.homeAway === 'home')),
      awayTeam: mk(competitors.find((c) => c.homeAway === 'away')),
    })
  })
}

async function loadNbaSeasonAndLive() {
  const [scheduleRes, todayRes] = await Promise.allSettled([
    fromNbaSchedule(),
    fromNbaToday(),
  ])

  if (scheduleRes.status !== 'fulfilled' && todayRes.status !== 'fulfilled') {
    throw scheduleRes.reason || todayRes.reason || new Error('NBA feeds unavailable')
  }

  const byId = new Map()
  if (scheduleRes.status === 'fulfilled') {
    for (const g of scheduleRes.value) {
      byId.set(g.gameId, g)
    }
  }
  if (todayRes.status === 'fulfilled') {
    for (const g of todayRes.value) {
      byId.set(g.gameId, g)
    }
  }
  return Array.from(byId.values())
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS')
  if (req.method === 'OPTIONS') return res.status(204).end()
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })

  const date = typeof req.query?.date === 'string' ? req.query.date : null
  let games
  let source
  try {
    try {
      const seasonGames = await loadNbaSeasonAndLive()
      games = date ? seasonGames.filter((g) => g.istDate === date) : seasonGames
      source = 'nba'
    } catch {
      games = await fromEspn(date)
      source = 'espn'
    }
  } catch (err) {
    console.error('api/games failed:', err)
    return res.status(502).json({ error: 'Could not fetch the NBA slate right now.' })
  }

  // Short shared cache: fresh enough for live/morning syncs, kind to upstreams.
  res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=120')
  return res.status(200).json({
    date: date || 'season',
    fetchedAt: new Date().toISOString(),
    source,
    games,
  })
}
