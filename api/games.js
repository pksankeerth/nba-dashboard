// Vercel Serverless Function — GET /api/games
//
// Fetches the daily NBA slate server-side (no browser CORS limits) from
// the public NBA live scoreboard feed, falling back to ESPN's public
// scoreboard endpoint. Returns one record per game, keyed by its unique
// gameId, with IST start time, status and point margin.
//
// Query params:
//   ?date=YYYY-MM-DD   Optional. The NBA feed only serves "today", so a
//                      date other than today (ET) is served from ESPN.
//                      Omit for today's full slate (finished + live + upcoming).
//
// Response:
// {
//   date, fetchedAt, source,
//   games: [{
//     gameId, startTimeUtc, startTimeIst, istDate,
//     status: "scheduled" | "live" | "final", statusText,
//     period, clock, overtime,
//     homeTeam: { name, city, tricode, fullName, score },
//     awayTeam: { name, city, tricode, fullName, score },
//     pointMargin   // absolute score difference, or null before tip-off
//   }]
// }

const NBA_URL =
  'https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json'
const ESPN_URL =
  'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard'

const istTimeFmt = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true,
})
const istDateFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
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
  const hasScores = game.homeTeam.score != null && game.awayTeam.score != null
  return {
    ...game,
    startTimeIst,
    istDate,
    pointMargin: hasScores ? Math.abs(game.homeTeam.score - game.awayTeam.score) : null,
    overtime: (game.period || 0) > 4,
  }
}

function nbaTeam(t) {
  if (!t) return { name: 'TBD', city: '', tricode: '???', fullName: 'TBD', score: null }
  const city = t.teamCity || ''
  const name = t.teamName || ''
  return {
    name, city,
    tricode: t.teamTricode || '',
    fullName: `${city} ${name}`.trim(),
    score: typeof t.score === 'number' ? t.score : null,
  }
}

async function fromNba() {
  const res = await fetch(NBA_URL, {
    headers: { 'User-Agent': 'NBA-Morning-Triage/1.0', Accept: 'application/json' },
  })
  if (!res.ok) throw new Error(`NBA feed ${res.status}`)
  const data = await res.json()
  const games = data?.scoreboard?.games || []
  if (!games.length) throw new Error('NBA feed returned no games')
  return games.map((g) =>
    finish({
      gameId: String(g.gameId),
      startTimeUtc: g.gameTimeUTC || null,
      status: g.gameStatus === 3 ? 'final' : g.gameStatus === 2 ? 'live' : 'scheduled',
      statusText: g.gameStatusText || '',
      period: g.period || 0,
      clock: g.gameClock || '',
      homeTeam: nbaTeam(g.homeTeam),
      awayTeam: nbaTeam(g.awayTeam),
    }),
  )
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
    const mk = (c) => ({
      name: c?.team?.name || 'TBD',
      city: c?.team?.location || '',
      tricode: c?.team?.abbreviation || '',
      fullName: c?.team?.displayName || 'TBD',
      score: c?.score != null && c.score !== '' ? Number(c.score) : null,
    })
    const state = e.status?.type?.state
    return finish({
      gameId: String(e.id),
      startTimeUtc: e.date || null,
      status: state === 'post' ? 'final' : state === 'in' ? 'live' : 'scheduled',
      statusText: e.status?.type?.shortDetail || '',
      period: e.status?.period || 0,
      clock: e.status?.displayClock || '',
      homeTeam: mk(competitors.find((c) => c.homeAway === 'home')),
      awayTeam: mk(competitors.find((c) => c.homeAway === 'away')),
    })
  })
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
    if (date) {
      // The NBA live feed only carries today; a specific date goes to ESPN.
      games = await fromEspn(date)
      source = 'espn'
    } else {
      try {
        games = await fromNba()
        source = 'nba'
      } catch {
        games = await fromEspn(null)
        source = 'espn'
      }
    }
  } catch (err) {
    console.error('api/games failed:', err)
    return res.status(502).json({ error: 'Could not fetch the NBA slate right now.' })
  }

  // Short shared cache: fresh enough for morning triage, kind to upstreams.
  res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=120')
  return res.status(200).json({
    date: date || games[0]?.istDate || null,
    fetchedAt: new Date().toISOString(),
    source,
    games,
  })
}
