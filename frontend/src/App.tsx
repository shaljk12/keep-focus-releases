import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { fetchState, SKINS, type AppState } from '@/api'
import { MainView } from '@/views/MainView'

const OverlayView = lazy(() =>
  import('@/views/OverlayView').then((m) => ({ default: m.OverlayView })),
)
const CurtainView = lazy(() =>
  import('@/views/OverlayView').then((m) => ({ default: m.CurtainView })),
)
const PillView = lazy(() =>
  import('@/views/PillView').then((m) => ({ default: m.PillView })),
)
const PromptView = lazy(() =>
  import('@/views/PromptView').then((m) => ({ default: m.PromptView })),
)

type ViewKind = 'main' | 'overlay' | 'curtain' | 'pill' | 'prompt'

declare global {
  interface Window {
    __INITIAL_STATE__?: AppState
  }
}

function getViewKind(): ViewKind {
  const raw = new URLSearchParams(window.location.search).get('view')
  if (raw === 'overlay' || raw === 'curtain' || raw === 'pill' || raw === 'prompt') {
    return raw
  }
  return 'main'
}

export default function App() {
  const view = getViewKind()
  const bootState = typeof window !== 'undefined' ? window.__INITIAL_STATE__ ?? null : null
  const [selectedDate, setSelectedDate] = useState<string>(() => bootState?.today ?? '')
  const [state, setState] = useState<AppState | null>(() => bootState)
  const dateRef = useRef<string>(selectedDate)
  dateRef.current = selectedDate

  const refresh = useCallback(async () => {
    try {
      const next = await fetchState(dateRef.current || undefined)
      setState(next)
      if (!dateRef.current) {
        setSelectedDate(next.today)
      }
    } catch {
      // ignore transient reconnect hiccup
    }
  }, [])

  useEffect(() => {
    if (!bootState) {
      void refresh()
    }
    const interval = view === 'curtain' ? 1500 : 600
    const id = window.setInterval(() => {
      if (!document.hidden || view === 'overlay' || view === 'pill' || view === 'prompt') {
        void refresh()
      }
    }, interval)
    return () => window.clearInterval(id)
  }, [refresh, view, bootState])

  useEffect(() => {
    if (selectedDate && selectedDate !== state?.date) {
      void refresh()
    }
  }, [selectedDate, state?.date, refresh])

  useEffect(() => {
    if (!state) return
    const theme = SKINS[state.settings.skin]?.theme ?? 'dark'
    document.documentElement.setAttribute('data-theme', theme)
  }, [state?.settings.skin])

  if (!state) {
    return (
      <div className="flex h-dvh w-screen items-center justify-center bg-[#050814] text-sm font-semibold text-white/70">
        正在加载 保持专注...
      </div>
    )
  }

  if (view === 'overlay') {
    return (
      <Suspense fallback={<div className="h-dvh w-screen bg-[#040712]" />}>
        <OverlayView state={state} onRefresh={refresh} />
      </Suspense>
    )
  }
  if (view === 'curtain') {
    return (
      <Suspense fallback={<div className="h-dvh w-screen bg-[#040712]" />}>
        <CurtainView state={state} />
      </Suspense>
    )
  }
  if (view === 'pill') {
    return (
      <Suspense fallback={<div className="h-dvh w-screen bg-[#0f172a]" />}>
        <PillView state={state} onRefresh={refresh} />
      </Suspense>
    )
  }
  if (view === 'prompt') {
    return (
      <Suspense fallback={<div className="h-dvh w-screen bg-[#091021]" />}>
        <PromptView state={state} onRefresh={refresh} />
      </Suspense>
    )
  }

  return (
    <MainView
      state={state}
      selectedDate={selectedDate || state.today}
      onSelectDate={setSelectedDate}
      onRefresh={refresh}
    />
  )
}
