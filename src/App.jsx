import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  fetchTodaysGames, nbaComUrl, youtubeUrl, excitementCue, getTeamColor,
  istDateKey, istTime, istLongDate, youtubeDateLabel,
} from './nba.js'

// The 6 watch modes. Lower-section tags live in localStorage; untagged games
// (and legacy 'To Triage' / 'All Games' entries) sit only in 'All Games'.
export const TAGS = [
  'All Games',
  'YouTube Highlights Only',
  'Recaps Only',
  'All Possessions',
  'Full Game',
  'Watched',
]

// Exact top-to-bottom section order. Watched is rendered as a collapsible
// drawer at the very bottom, keeping all 6 sections mounted in the DOM.
export const SECTION_ORDER = [
  'All Games',
  'Recaps Only',
  'YouTube Highlights Only',
  'All Possessions',
  'Full Game',
]
export const ALL_SECTIONS = [...SECTION_ORDER, 'Watched']
const LOWER_SECTIONS = ALL_SECTIONS.filter((s) => s !== 'All Games')
// 1-click watch-mode pills on each card, in section order + Watched last.
export const CARD_PILL_ORDER = [...SECTION_ORDER, 'Watched']

function sectionSlug(name) {
  return `section-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`
}

// localStorage keys — UNCHANGED data structure from v1.
// Tags live in their OWN map, keyed by gameId, completely separate from
// the cached game data, so a data refresh can never overwrite a tag.
const LS = {
  tags: 'nba-triage-tags-v1',         // { [gameId]: tag }
  revealed: 'nba-triage-revealed-v1', // { [gameId]: true }
  spoiler: 'nba-triage-spoiler-v1',   // boolean, default true (ON)
  games: 'nba-triage-games-v1',       // { [gameId]: game } — multi-day backlog cache
  lastSync: 'nba-triage-last-sync-v1',
  collapsed: 'nba-triage-collapsed-v1', // { [section]: true } — UI only
}

function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    return raw == null ? fallback : JSON.parse(raw)
  } catch {
    return fallback
  }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* storage full / private mode */ }
}

function loadTags() {
  const raw = load(LS.tags, {})
  if (!raw || typeof raw !== 'object') return {}
  let migrated = false
  const next = {}
  for (const [gameId, val] of Object.entries(raw)) {
    if (typeof val === 'string' && LOWER_SECTIONS.includes(val)) {
      next[gameId] = val
    } else {
      migrated = true
    }
  }
  if (migrated) save(LS.tags, next)
  return next
}

function loadCollapsed() {
  const raw = load(LS.collapsed, {})
  if (!raw || typeof raw !== 'object') return {}
  if (!('To Triage' in raw)) return raw
  const next = { ...raw }
  if (!('All Games' in next)) next['All Games'] = next['To Triage']
  delete next['To Triage']
  save(LS.collapsed, next)
  return next
}

export default function App() {
  const [gamesById, setGamesById] = useState(() => load(LS.games, {}))
  const [tags, setTags] = useState(() => loadTags())
  // Spoiler-Free defaults to ON on initial load (no stored value -> true),
  // and the toggle state is saved to localStorage.
  const [spoilerFree, setSpoilerFree] = useState(() => load(LS.spoiler, true))
  const [revealed, setRevealed] = useState(() => load(LS.revealed, {}))
  const [dateFilter, setDateFilter] = useState('All')
  const [collapsed, setCollapsed] = useState(() => loadCollapsed())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [lastSync, setLastSync] = useState(() => load(LS.lastSync, null))
  const [activeSection, setActiveSection] = useState(ALL_SECTIONS[0])

  const sectionRefs = useRef({})
  const stepperListRef = useRef(null)
  const stepperTrackRef = useRef(null)
  const stepperFillRef = useRef(null)
  const nodeRingRefs = useRef({})
  const nodeBtnRefs = useRef({})
  const stepperStopsRef = useRef(
    ALL_SECTIONS.map((_, i) => i / (ALL_SECTIONS.length - 1)),
  )
  const scrollLockUntilRef = useRef(0)

  useEffect(() => save(LS.tags, tags), [tags])
  useEffect(() => save(LS.revealed, revealed), [revealed])
  useEffect(() => save(LS.spoiler, spoilerFree), [spoilerFree])
  useEffect(() => save(LS.games, gamesById), [gamesById])
  useEffect(() => save(LS.lastSync, lastSync), [lastSync])
  useEffect(() => save(LS.collapsed, collapsed), [collapsed])

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const fresh = await fetchTodaysGames()
      // Upsert by gameId only. Tags/reveals live in separate maps and are
      // untouched here, so they survive every refresh.
      setGamesById((prev) => {
        const next = { ...prev }
        for (const g of fresh) next[g.gameId] = g
        return next
      })
      setLastSync(new Date().toISOString())
    } catch (e) {
      setError('Could not load games. Check your connection and try Refresh again.')
      console.error(e)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { refresh() }, [refresh])

  const games = useMemo(
    () => Object.values(gamesById).sort((a, b) => new Date(a.tipoffUtc || 0) - new Date(b.tipoffUtc || 0)),
    [gamesById],
  )
  const tagOf = useCallback((g) => {
    const saved = tags[g.gameId]
    if (saved && LOWER_SECTIONS.includes(saved)) return saved
    return 'All Games'
  }, [tags])

  const setGameTag = useCallback((gameId, nextTag) => {
    setTags((prev) => {
      if (!nextTag || nextTag === 'All Games') {
        if (!(gameId in prev)) return prev
        const next = { ...prev }
        delete next[gameId]
        return next
      }
      if (prev[gameId] === nextTag) return prev
      return { ...prev, [gameId]: nextTag }
    })
  }, [])

  const dates = useMemo(() => {
    const set = [...new Set(games.map((g) => istDateKey(g.tipoffUtc)))]
    return set.sort().reverse()
  }, [games])

  const filtered = useMemo(
    () =>
      games.filter(
        (g) => dateFilter === 'All' || istDateKey(g.tipoffUtc) === dateFilter,
      ),
    [games, dateFilter],
  )

  const sectionGamesMap = useMemo(() => {
    const map = { 'All Games': filtered }
    for (const s of LOWER_SECTIONS) map[s] = []
    for (const g of filtered) {
      const saved = tags[g.gameId]
      if (saved && LOWER_SECTIONS.includes(saved)) {
        map[saved].push(g)
      }
    }
    return map
  }, [filtered, tags])

  const toggleSection = (name) =>
    setCollapsed((c) => ({ ...c, [name]: !c[name] }))

  // Measure the exact geometry of the connecting line through all 6 circular nodes
  // (vertical on desktop, horizontal on mobile) so the line passes dead-center.
  const measureStepperGeometry = useCallback(() => {
    const listEl = stepperListRef.current
    const trackEl = stepperTrackRef.current
    if (!listEl || !trackEl) return

    const rings = ALL_SECTIONS.map((s) => nodeRingRefs.current[s]).filter(Boolean)
    if (rings.length < 2) return

    const listRect = listEl.getBoundingClientRect()
    const isMobile = window.innerWidth <= 960

    if (isMobile) {
      const centersX = rings.map(
        (r) => r.getBoundingClientRect().left + r.getBoundingClientRect().width / 2 - listRect.left + listEl.scrollLeft,
      )
      const firstRect = rings[0].getBoundingClientRect()
      const centerY = firstRect.top + firstRect.height / 2 - listRect.top + listEl.scrollTop
      const startX = centersX[0]
      const spanX = Math.max(1, centersX[centersX.length - 1] - startX)

      trackEl.style.left = `${startX}px`
      trackEl.style.top = `${centerY - 0.75}px`
      trackEl.style.width = `${spanX}px`
      trackEl.style.height = '1.5px'

      stepperStopsRef.current = centersX.map((x) => (x - startX) / spanX)
    } else {
      const centersY = rings.map(
        (r) => r.getBoundingClientRect().top + r.getBoundingClientRect().height / 2 - listRect.top,
      )
      const firstRect = rings[0].getBoundingClientRect()
      const centerX = firstRect.left + firstRect.width / 2 - listRect.left
      const startY = centersY[0]
      const spanY = Math.max(1, centersY[centersY.length - 1] - startY)

      trackEl.style.left = `${centerX - 0.75}px`
      trackEl.style.top = `${startY}px`
      trackEl.style.width = '1.5px'
      trackEl.style.height = `${spanY}px`

      stepperStopsRef.current = centersY.map((y) => (y - startY) / spanY)
    }
  }, [])

  // Lightweight rAF-throttled scroll handler checking each section relative to
  // window.innerHeight * 0.35 (plus bottom-of-page check for Watched).
  const syncScrollStepper = useCallback(() => {
    const doc = document.documentElement
    const triggerY = window.innerHeight * 0.35
    const atBottom =
      window.innerHeight + window.scrollY >= doc.scrollHeight - 24

    let nextIndex = 0
    let progress = 0

    if (atBottom) {
      nextIndex = ALL_SECTIONS.length - 1
      progress = 1
    } else if (window.scrollY > 4) {
      for (let i = 0; i < ALL_SECTIONS.length; i++) {
        const el = sectionRefs.current[ALL_SECTIONS[i]]
        if (!el) continue
        if (el.getBoundingClientRect().top <= triggerY) {
          nextIndex = i
        }
      }

      const stops = stepperStopsRef.current
      if (nextIndex >= ALL_SECTIONS.length - 1) {
        progress = 1
      } else {
        const currEl = sectionRefs.current[ALL_SECTIONS[nextIndex]]
        const nextEl = sectionRefs.current[ALL_SECTIONS[nextIndex + 1]]
        const currTop = currEl ? currEl.getBoundingClientRect().top : 0
        const nextTop = nextEl ? nextEl.getBoundingClientRect().top : currTop + 1
        const span = Math.max(1, nextTop - currTop)
        const frac = Math.min(1, Math.max(0, (triggerY - currTop) / span))
        const startStop = stops[nextIndex] ?? nextIndex / (ALL_SECTIONS.length - 1)
        const endStop = stops[nextIndex + 1] ?? (nextIndex + 1) / (ALL_SECTIONS.length - 1)
        progress = startStop + frac * (endStop - startStop)
      }
    }

    const fillEl = stepperFillRef.current
    if (fillEl) {
      const isMobile = window.innerWidth <= 960
      fillEl.style.transform = isMobile
        ? `scaleX(${progress})`
        : `scaleY(${progress})`
    }

    if (Date.now() >= scrollLockUntilRef.current) {
      const nextSection = ALL_SECTIONS[nextIndex]
      setActiveSection((prev) => (prev === nextSection ? prev : nextSection))
    }
  }, [])

  useLayoutEffect(() => {
    measureStepperGeometry()
    syncScrollStepper()
  }, [measureStepperGeometry, syncScrollStepper, games.length, dateFilter, collapsed, tags])

  useEffect(() => {
    let rafId = 0
    const scheduleSync = () => {
      if (rafId) return
      rafId = window.requestAnimationFrame(() => {
        rafId = 0
        syncScrollStepper()
      })
    }

    const onResize = () => {
      measureStepperGeometry()
      scheduleSync()
    }

    const clearScrollLock = () => {
      scrollLockUntilRef.current = 0
    }

    window.addEventListener('scroll', scheduleSync, { passive: true })
    window.addEventListener('resize', onResize, { passive: true })
    window.addEventListener('wheel', clearScrollLock, { passive: true })
    window.addEventListener('touchstart', clearScrollLock, { passive: true })

    return () => {
      window.removeEventListener('scroll', scheduleSync)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('wheel', clearScrollLock)
      window.removeEventListener('touchstart', clearScrollLock)
      if (rafId) window.cancelAnimationFrame(rafId)
    }
  }, [measureStepperGeometry, syncScrollStepper])

  // On mobile horizontal bar, keep the active node centered within view.
  useEffect(() => {
    const listEl = stepperListRef.current
    const activeBtn = nodeBtnRefs.current[activeSection]
    if (!listEl || !activeBtn) return
    if (window.innerWidth <= 960 && listEl.scrollWidth > listEl.clientWidth + 4) {
      const targetLeft = activeBtn.offsetLeft - (listEl.clientWidth - activeBtn.offsetWidth) / 2
      listEl.scrollTo({ left: Math.max(0, targetLeft), behavior: 'smooth' })
    }
  }, [activeSection])

  const handleNodeClick = (section) => {
    const idx = ALL_SECTIONS.indexOf(section)
    setActiveSection(section)
    scrollLockUntilRef.current = Date.now() + 750

    const wasCollapsed = !!collapsed[section]
    if (wasCollapsed) {
      setCollapsed((c) => ({ ...c, [section]: false }))
    }

    const fillEl = stepperFillRef.current
    if (fillEl && idx >= 0) {
      const targetProgress = stepperStopsRef.current[idx] ?? idx / (ALL_SECTIONS.length - 1)
      const isMobile = window.innerWidth <= 960
      fillEl.style.transform = isMobile
        ? `scaleX(${targetProgress})`
        : `scaleY(${targetProgress})`
    }

    const scrollToTarget = () => {
      const el = sectionRefs.current[section]
      if (!el) return
      const targetY = Math.max(0, window.scrollY + el.getBoundingClientRect().top - 20)
      window.scrollTo({ top: targetY, behavior: 'smooth' })
    }

    if (wasCollapsed) {
      window.requestAnimationFrame(scrollToTarget)
    } else {
      scrollToTarget()
    }
  }

  const renderCard = (g, i) => (
    <GameCard
      key={g.gameId}
      game={g}
      index={i}
      tag={tagOf(g)}
      spoilerFree={spoilerFree}
      revealed={!!revealed[g.gameId]}
      onReveal={() => setRevealed((r) => ({ ...r, [g.gameId]: true }))}
      onTag={(t) => setGameTag(g.gameId, t)}
    />
  )

  const renderSection = (section) => {
    const sectionGames = sectionGamesMap[section] || []
    const open = !collapsed[section]
    const isWatched = section === 'Watched'
    return (
      <section
        key={section}
        id={sectionSlug(section)}
        data-section={section}
        ref={(el) => { sectionRefs.current[section] = el }}
        className={`section ${isWatched ? 'watched-drawer' : ''}`}
      >
        <button className="section-head" onClick={() => toggleSection(section)} aria-expanded={open}>
          <span className="section-title">{section}</span>
          <span className="section-count">{sectionGames.length} {sectionGames.length === 1 ? 'game' : 'games'}</span>
          <span className={`chevron ${open ? 'open' : ''}`}>▾</span>
        </button>
        <div className={`section-body ${open ? 'open' : ''}`}>
          <div className="section-inner">
            {sectionGames.length > 0 ? (
              <div className="grid">
                {sectionGames.map((g, i) => renderCard(g, i))}
              </div>
            ) : (
              <div className="empty-card glass">
                <span className="empty-card-title">No games in {section}</span>
                <span className="empty-card-sub">
                  {dateFilter !== 'All'
                    ? `No games in ${section} for ${dateFilter} — switch to All dates or tag a game.`
                    : 'Use the watch-mode pills on any game card to move it here.'}
                </span>
              </div>
            )}
          </div>
        </div>
      </section>
    )
  }

  const activeIdx = ALL_SECTIONS.indexOf(activeSection)

  return (
    <>
      <div className="bg-stage" aria-hidden="true" />

      <nav className="node-stepper" aria-label="Jump to watch mode section">
        <div className="stepper-list" ref={stepperListRef}>
          <div className="stepper-track" ref={stepperTrackRef} aria-hidden="true">
            <span className="stepper-line-fill" ref={stepperFillRef} />
          </div>
          {ALL_SECTIONS.map((section, idx) => {
            const count = (sectionGamesMap[section] || []).length
            const isActive = idx === activeIdx
            const isPassed = idx < activeIdx
            return (
              <button
                key={section}
                type="button"
                ref={(el) => { nodeBtnRefs.current[section] = el }}
                className={`stepper-node ${isActive ? 'is-active' : ''} ${isPassed ? 'is-passed' : ''}`}
                aria-current={isActive ? 'location' : undefined}
                onClick={() => handleNodeClick(section)}
              >
                <span
                  className="node-ring"
                  ref={(el) => { nodeRingRefs.current[section] = el }}
                  aria-hidden="true"
                >
                  <span className="node-dot" />
                </span>
                <span className="node-meta">
                  <span className="node-label">{section}</span>
                  <span className="node-count">{count}</span>
                </span>
              </button>
            )
          })}
        </div>
      </nav>

      <div className="page">
        <header className="topbar glass">
          <div>
            <h1>🏀 Sanku's CourtPass</h1>
            <p className="sub">
              All times IST{lastSync ? ` · Last synced ${istLongDate(lastSync)}, ${istTime(lastSync)} IST` : ''}
            </p>
          </div>
          <div className="top-actions">
            <label className="toggle glass-inset">
              <input
                type="checkbox"
                checked={spoilerFree}
                onChange={(e) => setSpoilerFree(e.target.checked)}
              />
              <span>Spoiler-Free Mode</span>
            </label>
            <button className={`refresh ${loading ? 'is-loading' : ''}`} onClick={refresh} disabled={loading}>
              <span className="refresh-icon" aria-hidden="true">↻</span>
              {loading ? 'Refreshing…' : 'Refresh Games'}
            </button>
          </div>
        </header>

        {dates.length > 0 && (
          <div className="date-filters" aria-label="Filter by date">
            <div className="pill-row">
              {['All', ...dates].map((d) => (
                <button
                  key={d}
                  className={`pill date ${dateFilter === d ? 'on' : ''}`}
                  onClick={() => setDateFilter(d)}
                >
                  {d === 'All' ? 'All dates' : d}
                </button>
              ))}
            </div>
          </div>
        )}

        {error && <p className="error">{error}</p>}
        {!loading && !games.length && !error && (
          <p className="empty">No games loaded yet. Hit Refresh Games to pull today's slate.</p>
        )}

        <main className="sections">
          {SECTION_ORDER.map((section) => renderSection(section))}
          {renderSection('Watched')}
        </main>

        <footer className="foot">
          Tags, reveals and spoiler preference are saved in your browser (localStorage) and survive refreshes.
          Data: NBA.com public live scoreboard feed via /api/games.
        </footer>
      </div>
    </>
  )
}

function GameCard({ game, tag, index, spoilerFree, revealed, onReveal, onTag }) {
  const cue = excitementCue(game)
  const awayColor = getTeamColor(game.away)
  const homeColor = getTeamColor(game.home)
  const showScores = !spoilerFree || revealed
  const winner =
    game.status === 'final' && game.home.score != null && game.away.score != null
      ? game.home.score > game.away.score ? 'home' : 'away'
      : null

  let statusLine
  if (game.status === 'final') {
    statusLine = showScores
      ? `Final${game.period > 4 ? ` · ${game.period - 4}OT` : ''}`
      : 'Final'
  } else if (game.status === 'live') {
    statusLine = spoilerFree
      ? 'In Progress'
      : `Live · Q${game.period}${game.clock ? ` · ${game.clock.replace('PT', '').replace('.0S', 's')}` : ''}`
  } else {
    statusLine = `Starts at ${istTime(game.tipoffUtc)} IST`
  }

  const scoreCell = (team) => {
    if (game.status === 'scheduled') return <span className="team-score">—</span>
    if (showScores && team.score != null) return <span className="team-score">{team.score}</span>
    // Frosted spoiler pill — click to reveal this game's score only.
    return (
      <button className="spoiler-pill" onClick={onReveal} title="Reveal score" aria-label="Reveal score">
        Score hidden
      </button>
    )
  }

  const teamRow = (side, team) => (
    <div className={`team ${winner === side ? 'winner' : ''}`}>
      <span className="team-name">{team.fullName}</span>
      {scoreCell(team)}
    </div>
  )

  return (
    <article
      className="card game-card glass"
      style={{
        '--i': index,
        '--away-color': awayColor,
        '--home-color': homeColor,
      }}
    >
      <span className="card-midcourt-line" aria-hidden="true" />
      <div className="card-head">
        <span className="date">{istLongDate(game.tipoffUtc)}</span>
        <span className={`status ${game.status}`}>{statusLine}</span>
      </div>

      {teamRow('away', game.away)}
      {teamRow('home', game.home)}

      {game.status === 'final' && cue && (
        <div className="cue-row">
          <span className={`cue cue-${cue.toLowerCase()}`}>{cue === 'Clutch' ? 'Clutch · ≤5 pts' : cue}</span>
          {!showScores && (
            <button className="reveal" onClick={onReveal}>Reveal score</button>
          )}
        </div>
      )}

      <div className="watch-pills" role="group" aria-label="Watch mode">
        {CARD_PILL_ORDER.map((t) => (
          <button
            key={t}
            className={`watch-pill ${tag === t ? 'on' : ''}`}
            aria-pressed={tag === t}
            onClick={() => onTag(t)}
          >
            {t}
          </button>
        ))}
      </div>

      <div className="actions">
        <a className="btn primary" href={nbaComUrl(game)} target="_blank" rel="noreferrer">
          Open on NBA.com
        </a>
        <a className="btn" href={youtubeUrl(game, youtubeDateLabel(game.tipoffUtc))} target="_blank" rel="noreferrer">
          YouTube Highlights
        </a>
      </div>
    </article>
  )
}
