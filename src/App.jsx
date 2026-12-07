import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  fetchSeasonGames, nbaComUrl, youtubeUrl, excitementCue, getTeamColor,
  istDateKey, istTime, istLongDate, youtubeDateLabel,
  formatCalendarTrigger, formatMonthYear, parseDateKeyParts,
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

const PAGE_SIZE_ALL_DATES = 60
const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

function sectionSlug(name) {
  return `section-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`
}

// localStorage keys — UNCHANGED data structure from v1.
// Tags live in their OWN map, keyed by gameId, completely separate from
// the cached game data, so a data refresh can never overwrite a tag.
const LS = {
  tags: 'nba-triage-tags-v1',           // { [gameId]: tag }
  revealed: 'nba-triage-revealed-v1',   // { [gameId]: true }
  spoiler: 'nba-triage-spoiler-v1',     // boolean, default true (ON)
  games: 'nba-triage-games-v1',         // { [gameId]: game } — full season cache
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
  const todayIst = useMemo(() => istDateKey(new Date().toISOString()), [])
  const [gamesById, setGamesById] = useState(() => load(LS.games, {}))
  const [tags, setTags] = useState(() => loadTags())
  // Spoiler-Free defaults to ON on initial load (no stored value -> true),
  // and the toggle state is saved to localStorage.
  const [spoilerFree, setSpoilerFree] = useState(() => load(LS.spoiler, true))
  const [revealed, setRevealed] = useState(() => load(LS.revealed, {}))
  const [dateFilter, setDateFilter] = useState(() => istDateKey(new Date().toISOString()))
  const [collapsed, setCollapsed] = useState(() => loadCollapsed())
  const [visibleLimits, setVisibleLimits] = useState({})
  const [isRefreshing, setIsRefreshing] = useState(false)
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
    setIsRefreshing(true)
    setError('')
    try {
      const fresh = await fetchSeasonGames()
      const hasNbaFeed = fresh.some((g) => g.source === 'nba')
      // Upsert by gameId only so scheduled games update in place with final
      // scores without duplicating entries. Tags/reveals live in separate maps
      // and survive every refresh.
      setGamesById((prev) => {
        const next = { ...prev }
        if (hasNbaFeed) {
          for (const id of Object.keys(next)) {
            if (id.startsWith('espn-')) delete next[id]
          }
        }
        for (const g of fresh) next[g.gameId] = g
        return next
      })
      setLastSync(new Date().toISOString())
    } catch (e) {
      setError('Could not load games. Check your connection and try Refresh again.')
      console.error(e)
    } finally {
      setIsRefreshing(false)
    }
  }, [])

  useEffect(() => { refresh() }, [refresh])

  // Reset per-section pagination whenever date filter changes.
  useEffect(() => { setVisibleLimits({}) }, [dateFilter])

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

  const gamesCountByDate = useMemo(() => {
    const counts = {}
    for (const g of games) {
      const key = istDateKey(g.tipoffUtc)
      if (key && key !== 'unknown') {
        counts[key] = (counts[key] || 0) + 1
      }
    }
    return counts
  }, [games])

  const sortedDates = useMemo(
    () => Object.keys(gamesCountByDate).sort(),
    [gamesCountByDate],
  )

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
  }, [measureStepperGeometry, syncScrollStepper, games.length, dateFilter, collapsed, tags, visibleLimits])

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
    const limit =
      dateFilter === 'All'
        ? visibleLimits[section] || PAGE_SIZE_ALL_DATES
        : sectionGames.length
    const shownGames =
      sectionGames.length > limit ? sectionGames.slice(0, limit) : sectionGames
    const remaining = sectionGames.length - shownGames.length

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
              <>
                <div className="grid">
                  {shownGames.map((g, i) => renderCard(g, i))}
                </div>
                {remaining > 0 && (
                  <div className="load-more-row">
                    <button
                      type="button"
                      className="load-more-btn"
                      onClick={() =>
                        setVisibleLimits((prev) => ({
                          ...prev,
                          [section]: limit + PAGE_SIZE_ALL_DATES,
                        }))
                      }
                    >
                      Show more games ({shownGames.length} of {sectionGames.length})
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="empty-card glass">
                <span className="empty-card-title">No games in {section}</span>
                <span className="empty-card-sub">
                  {dateFilter !== 'All'
                    ? `No games in ${section} for ${dateFilter} — switch to All Dates or pick another date.`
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
            <button
              className={`refresh ${isRefreshing ? 'is-loading' : ''}`}
              onClick={refresh}
              disabled={isRefreshing}
            >
              <span className="refresh-icon" aria-hidden="true">↻</span>
              {isRefreshing ? 'Syncing...' : 'Refresh Games'}
            </button>
          </div>
        </header>

        <CalendarControlBar
          dateFilter={dateFilter}
          todayIst={todayIst}
          gamesCountByDate={gamesCountByDate}
          sortedDates={sortedDates}
          onSelectDate={setDateFilter}
        />

        {error && <p className="error">{error}</p>}
        {!isRefreshing && !games.length && !error && (
          <p className="empty">No games loaded yet. Hit Refresh Games to pull the NBA season schedule.</p>
        )}

        <div className="games-stage">
          <main className="sections">
            {SECTION_ORDER.map((section) => renderSection(section))}
            {renderSection('Watched')}
          </main>

          <div
            className={`sync-overlay ${isRefreshing ? 'is-visible' : ''}`}
            role="status"
            aria-live="polite"
            aria-hidden={!isRefreshing}
          >
            <div className="sync-loader-card">
              <div className="bball-stage">
                <div className="bball-bounce">
                  <BasketballLoaderSvg />
                </div>
                <div className="bball-shadow" aria-hidden="true" />
              </div>
              <p className="sync-loader-text">Syncing NBA Games &amp; Highlights...</p>
            </div>
          </div>
        </div>

        <footer className="foot">
          Tags, reveals and spoiler preference are saved in your browser (localStorage) and survive refreshes.
          Data: NBA.com full-season schedule &amp; live scoreboard via /api/games.
        </footer>
      </div>
    </>
  )
}

function BasketballLoaderSvg() {
  return (
    <svg
      className="bball-svg"
      width="72"
      height="72"
      viewBox="0 0 72 72"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="courtBallGrad" cx="34%" cy="28%" r="72%">
          <stop offset="0%" stopColor="#ffb36e" />
          <stop offset="38%" stopColor="#ff7a1a" />
          <stop offset="82%" stopColor="#d95708" />
          <stop offset="100%" stopColor="#8c2e04" />
        </radialGradient>
        <clipPath id="courtBallClip">
          <circle cx="36" cy="36" r="33" />
        </clipPath>
      </defs>

      <circle cx="36" cy="36" r="33" fill="url(#courtBallGrad)" />

      {/* Stationary top-left glossy highlight */}
      <ellipse
        cx="26"
        cy="21"
        rx="11"
        ry="6"
        transform="rotate(-26 26 21)"
        fill="rgba(255, 244, 230, 0.28)"
      />

      {/* Spinning #1a120e seams clipped cleanly to the sphere */}
      <g clipPath="url(#courtBallClip)">
        <g className="bball-seams" stroke="#1a120e" strokeWidth="2.4" strokeLinecap="round" fill="none">
          <line x1="36" y1="2" x2="36" y2="70" />
          <line x1="2" y1="36" x2="70" y2="36" />
          <path d="M 14 9 C 26 24, 26 48, 14 63" />
          <path d="M 58 9 C 46 24, 46 48, 58 63" />
        </g>
      </g>

      <circle cx="36" cy="36" r="33" stroke="#1a120e" strokeWidth="2.2" fill="none" />
    </svg>
  )
}

function CalendarControlBar({
  dateFilter,
  todayIst,
  gamesCountByDate,
  sortedDates,
  onSelectDate,
}) {
  const [open, setOpen] = useState(false)
  const lastDateRef = useRef(todayIst)
  const rootRef = useRef(null)

  const anchorParts = useMemo(
    () => parseDateKeyParts(dateFilter !== 'All' ? dateFilter : todayIst) || { year: 2026, month: 11, day: 7 },
    [dateFilter, todayIst],
  )
  const [viewMonth, setViewMonth] = useState(() => ({
    year: anchorParts.year,
    month: anchorParts.month,
  }))

  useEffect(() => {
    if (dateFilter !== 'All') lastDateRef.current = dateFilter
  }, [dateFilter])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) {
        setOpen(false)
      }
    }
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const togglePopover = () => {
    setOpen((prev) => {
      const next = !prev
      if (next) {
        setViewMonth({ year: anchorParts.year, month: anchorParts.month })
      }
      return next
    })
  }

  const stepMonth = (delta) => {
    setViewMonth((prev) => {
      const d = new Date(Date.UTC(prev.year, prev.month + delta, 1))
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() }
    })
  }

  const prevGameDate = useMemo(() => {
    if (!sortedDates.length) return null
    if (dateFilter === 'All') {
      const candidates = sortedDates.filter((d) => d <= todayIst)
      return candidates.length ? candidates[candidates.length - 1] : sortedDates[0]
    }
    for (let i = sortedDates.length - 1; i >= 0; i--) {
      if (sortedDates[i] < dateFilter) return sortedDates[i]
    }
    return null
  }, [sortedDates, dateFilter, todayIst])

  const nextGameDate = useMemo(() => {
    if (!sortedDates.length) return null
    if (dateFilter === 'All') {
      const candidates = sortedDates.filter((d) => d >= todayIst)
      return candidates.length ? candidates[0] : sortedDates[sortedDates.length - 1]
    }
    for (let i = 0; i < sortedDates.length; i++) {
      if (sortedDates[i] > dateFilter) return sortedDates[i]
    }
    return null
  }, [sortedDates, dateFilter, todayIst])

  const triggerMeta = useMemo(() => formatCalendarTrigger(dateFilter), [dateFilter])
  const monthLabel = useMemo(
    () => formatMonthYear(viewMonth.year, viewMonth.month),
    [viewMonth],
  )

  const calendarCells = useMemo(() => {
    const firstDow = new Date(Date.UTC(viewMonth.year, viewMonth.month, 1)).getUTCDay()
    const daysInMonth = new Date(Date.UTC(viewMonth.year, viewMonth.month + 1, 0)).getUTCDate()
    const cells = []
    for (let i = 0; i < firstDow; i++) {
      cells.push({ empty: true, key: `empty-${i}` })
    }
    const mm = String(viewMonth.month + 1).padStart(2, '0')
    for (let day = 1; day <= daysInMonth; day++) {
      const dd = String(day).padStart(2, '0')
      const dateKey = `${viewMonth.year}-${mm}-${dd}`
      const count = gamesCountByDate[dateKey] || 0
      cells.push({
        empty: false,
        key: dateKey,
        day,
        dateKey,
        count,
      })
    }
    return cells
  }, [viewMonth, gamesCountByDate])

  const handleJumpToday = () => {
    const todayParts = parseDateKeyParts(todayIst)
    if (todayParts) {
      setViewMonth({ year: todayParts.year, month: todayParts.month })
    }
    onSelectDate(todayIst)
    setOpen(false)
  }

  const handlePickDate = (dateKey) => {
    onSelectDate(dateKey)
    setOpen(false)
  }

  const handleToggleAllDates = () => {
    setOpen(false)
    if (dateFilter === 'All') {
      onSelectDate(lastDateRef.current || todayIst)
    } else {
      onSelectDate('All')
    }
  }

  const activeDayCount = dateFilter === 'All' ? null : (gamesCountByDate[dateFilter] || 0)

  return (
    <div className="cal-bar" ref={rootRef} aria-label="Schedule date navigation">
      <div className="cal-nav-group">
        <button
          type="button"
          className="cal-arrow-btn"
          aria-label="Previous game day"
          disabled={!prevGameDate}
          onClick={() => prevGameDate && handlePickDate(prevGameDate)}
        >
          ‹
        </button>

        <button
          type="button"
          className={`cal-trigger-btn ${open ? 'is-open' : ''}`}
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={togglePopover}
        >
          <span className="cal-trigger-text">
            {triggerMeta
              ? `${triggerMeta.monthYear} · ${triggerMeta.dayLabel}`
              : `${formatMonthYear(anchorParts.year, anchorParts.month)} · All Dates`}
          </span>
          <svg className="cal-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="1.75" y="3" width="12.5" height="11.25" rx="2.2" stroke="currentColor" strokeWidth="1.4" />
            <path d="M1.75 6.5H14.25" stroke="currentColor" strokeWidth="1.4" />
            <path d="M5.25 1.5V3.75M10.75 1.5V3.75" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </button>

        <button
          type="button"
          className="cal-arrow-btn"
          aria-label="Next game day"
          disabled={!nextGameDate}
          onClick={() => nextGameDate && handlePickDate(nextGameDate)}
        >
          ›
        </button>
      </div>

      <button
        type="button"
        className={`cal-all-btn ${dateFilter === 'All' ? 'is-active' : ''}`}
        aria-pressed={dateFilter === 'All'}
        onClick={handleToggleAllDates}
      >
        All Dates
      </button>

      {activeDayCount != null && (
        <span className="cal-slate-badge">
          {activeDayCount} {activeDayCount === 1 ? 'game' : 'games'}
        </span>
      )}

      {open && (
        <div className="cal-popover" role="dialog" aria-label="Monthly NBA schedule calendar">
          <div className="cal-pop-head">
            <div className="cal-pop-month-nav">
              <button
                type="button"
                className="cal-pop-nav-btn"
                aria-label="Previous month"
                onClick={() => stepMonth(-1)}
              >
                ‹
              </button>
              <span className="cal-pop-month-title">{monthLabel}</span>
              <button
                type="button"
                className="cal-pop-nav-btn"
                aria-label="Next month"
                onClick={() => stepMonth(1)}
              >
                ›
              </button>
            </div>
            <button
              type="button"
              className="cal-today-btn"
              onClick={handleJumpToday}
            >
              TODAY
            </button>
          </div>

          <div className="cal-weekdays" aria-hidden="true">
            {WEEKDAYS.map((wd) => (
              <span key={wd} className="cal-weekday">{wd}</span>
            ))}
          </div>

          <div className="cal-grid">
            {calendarCells.map((cell) => {
              if (cell.empty) {
                return <div key={cell.key} className="cal-cell is-empty" aria-hidden="true" />
              }
              const isSelected = dateFilter === cell.dateKey
              const isToday = todayIst === cell.dateKey
              const hasGames = cell.count > 0
              return (
                <button
                  key={cell.key}
                  type="button"
                  disabled={!hasGames}
                  className={`cal-cell ${hasGames ? 'has-games' : 'is-disabled'} ${isSelected ? 'is-selected' : ''} ${isToday ? 'is-today' : ''}`}
                  aria-label={`${cell.dateKey}, ${cell.count} ${cell.count === 1 ? 'game' : 'games'}`}
                  aria-pressed={isSelected}
                  onClick={() => handlePickDate(cell.dateKey)}
                >
                  <span className="cal-cell-day">{cell.day}</span>
                  {hasGames && (
                    <span className="cal-cell-count">
                      {cell.count} {cell.count === 1 ? 'GAME' : 'GAMES'}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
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
    const tipIst = istTime(game.tipoffUtc)
    statusLine = tipIst ? `${tipIst} IST · Scheduled` : 'Scheduled'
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
        '--i': Math.min(index, 14),
        '--away-color': awayColor,
        '--home-color': homeColor,
      }}
    >
      <svg
        className="card-court-svg"
        viewBox="0 0 500 360"
        preserveAspectRatio="none"
        stroke="#ffffff"
        strokeWidth="2"
        fill="none"
        aria-hidden="true"
      >
        {/* Half-court line aligned on the exact 50/50 split */}
        <line x1="250" y1="0" x2="250" y2="360" vectorEffect="non-scaling-stroke" />
        {/* Center circle bisected by half-court line */}
        <circle cx="250" cy="180" r="54" vectorEffect="non-scaling-stroke" />
        {/* Left three-point arc extending past top & bottom edges */}
        <path d="M 13.2 -4 A 186 186 0 0 1 13.2 364" vectorEffect="non-scaling-stroke" />
        {/* Right three-point arc extending past top & bottom edges */}
        <path d="M 486.8 -4 A 186 186 0 0 0 486.8 364" vectorEffect="non-scaling-stroke" />
        {/* Left free-throw lane (key) & semicircle anchored flush to x = 0 */}
        <path d="M 0 128 H 102 V 232 H 0" vectorEffect="non-scaling-stroke" />
        <path d="M 102 128 A 52 52 0 0 1 102 232" vectorEffect="non-scaling-stroke" />
        {/* Right free-throw lane (key) & semicircle anchored flush to x = 100% */}
        <path d="M 500 128 H 398 V 232 H 500" vectorEffect="non-scaling-stroke" />
        <path d="M 398 128 A 52 52 0 0 0 398 232" vectorEffect="non-scaling-stroke" />
      </svg>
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
