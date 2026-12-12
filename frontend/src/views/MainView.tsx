import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Bell,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Edit3,
  FileText,
  Image as ImageIcon,
  Minus,
  Plus,
  RefreshCw,
  Repeat,
  ShieldAlert,
  Sparkles,
  Square,
  Timer,
  Trash2,
  X,
} from 'lucide-react'
import {
  GlassButton,
  GlassCard,
  GlassSlideToConfirm,
  GlassTabs,
} from '@/components/liquid-glass'
import { RangeSlider } from '@/components/liquid-glass/controls/RangeSlider'
import { Switch } from '@/components/liquid-glass/controls/Switch'
import { canGather, GATHER, gatherPage } from '@/components/liquid-glass/glass-gather'
import { createToaster, GlassToaster } from '@/components/liquid-glass/glass-toast'
import ClickSpark from '@/components/react-bits/ClickSpark'
import { MiniBurstOverlay } from '@/components/MiniBurstOverlay'
import { type ChargeState } from '@/components/ParticleField'
import { ParticleHoldButton } from '@/components/ParticleHoldButton'
import { SkinBackdrop } from '@/components/SkinBackdrop'
import {
  addMinutesToHM,
  apiPost,
  computeGlassSurface,
  formatChineseDate,
  formatSec,
  shiftDateStr,
  SKIN_ORDER,
  SKINS,
  type AppState,
  type ParsedTaskItem,
  type QuietWindow,
  type SkinId,
  type TaskItem,
} from '@/api'

type MainTab = 'today' | 'countdown' | 'import' | 'routines' | 'settings'

// Tune Liquid Glass refraction ripple to be subtle, compact, and originate right where the user clicked
GATHER.span = 185
GATHER.reach = 0.95
GATHER.in = 130
GATHER.release = 140
GATHER.run = 540
GATHER.ramp = 90
GATHER.ringIn = 80
GATHER.pull = 0.065
GATHER.haze = 7
GATHER.crest = 9
GATHER.trough = 3.5
GATHER.wake = 6
GATHER.split = 1.2

let lastPointerPos: { x: number; y: number } | null = null
let lastPointerAt = 0
if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointerdown',
    (e: PointerEvent) => {
      lastPointerPos = { x: e.clientX, y: e.clientY }
      lastPointerAt = performance.now()
    },
    { capture: true, passive: true },
  )
}

const triggerClickRipple = () => {
  if (!lastPointerPos || performance.now() - lastPointerAt > 2500) return
  if (canGather()) {
    gatherPage(lastPointerPos)
  }
}

// Dedicated 3-second auto-dismissing toaster (also guarantees dismiss even if a floating pill steals window focus)
const appToaster = createToaster({ duration: 3000 })
const autoDismiss = (id: string) => {
  triggerClickRipple()
  window.setTimeout(() => {
    appToaster.dismiss(id)
  }, 3000)
  return id
}
const toast = Object.assign(
  (msg: string, opts?: { description?: string }) =>
    autoDismiss(appToaster(msg, { duration: 3000, ...opts })),
  {
    success: (msg: string, opts?: { description?: string }) =>
      autoDismiss(appToaster.success(msg, { duration: 3000, ...opts })),
    info: (msg: string, opts?: { description?: string }) =>
      autoDismiss(appToaster.info(msg, { duration: 3000, ...opts })),
    error: (msg: string, opts?: { description?: string }) =>
      autoDismiss(appToaster.error(msg, { duration: 3000, ...opts })),
  },
)

let splashPlayedOnce = false

interface DraftImportItem {
  title: string
  note: string
  time: string
  duration_min: number
  included: boolean
}

export function MainView({
  state,
  selectedDate,
  onSelectDate,
  onRefresh,
}: {
  state: AppState
  selectedDate: string
  onSelectDate: (d: string) => void
  onRefresh: () => void
}) {
  const skin = state.settings.skin
  const skinCfg = SKINS[skin]
  const isDark = skinCfg.theme === 'dark'
  const isReactive = skinCfg.group === 'reactbits'
  const isGlass = skinCfg.group === 'glass'
  const usePlainDeck = !isGlass

  const [tab, setTab] = useState<MainTab>('today')

  // One-time 1.4s cold-start launch splash (masks WebGL/glass first-frame warm-up gracefully)
  const [splashPhase, setSplashPhase] = useState<'show' | 'fade' | 'done'>(() =>
    splashPlayedOnce ? 'done' : 'show',
  )

  useEffect(() => {
    ;(window as unknown as { __MAIN_MOUNTED__?: boolean }).__MAIN_MOUNTED__ = true
    if (splashPlayedOnce) return
    splashPlayedOnce = true
    const tFade = window.setTimeout(() => setSplashPhase('fade'), 1120)
    const tDone = window.setTimeout(() => setSplashPhase('done'), 1480)
    return () => {
      window.clearTimeout(tFade)
      window.clearTimeout(tDone)
    }
  }, [])

  const skipSplash = useCallback(() => {
    setSplashPhase((p) => (p === 'show' ? 'fade' : p))
    window.setTimeout(() => setSplashPhase('done'), 260)
  }, [])

  // Quick-add state
  const [newTime, setNewTime] = useState(() => {
    const dt = new Date(Date.now() + 10 * 60000)
    return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
  })
  const [newTitle, setNewTitle] = useState('')
  const [newDuration, setNewDuration] = useState(25)
  const [newNote, setNewNote] = useState('')

  // Edit task modal state
  const [editingTask, setEditingTask] = useState<TaskItem | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editTime, setEditTime] = useState('09:30')
  const [editDuration, setEditDuration] = useState(25)
  const [editNote, setEditNote] = useState('')

  // Quick countdown ("多久后提醒") state
  const [cdDelay, setCdDelay] = useState(15)
  const [cdDuration, setCdDuration] = useState(25)
  const [cdTitle, setCdTitle] = useState('')
  const [cdNote, setCdNote] = useState('')

  // Import wizard state
  const [importText, setImportText] = useState('')
  const [importDate, setImportDate] = useState(state.today)
  const [importDrafts, setImportDrafts] = useState<DraftImportItem[]>([])
  const [importStepIdx, setImportStepIdx] = useState(0)

  // Daily routines add form
  const [rtTitle, setRtTitle] = useState('')
  const [rtTime, setRtTime] = useState('09:30')
  const [rtDuration, setRtDuration] = useState(30)
  const [rtRepeat, setRtRepeat] = useState<'daily' | 'weekdays'>('weekdays')
  const [rtNote, setRtNote] = useState('')

  // Quiet window add form
  const [qwName, setQwName] = useState('')
  const [qwStart, setQwStart] = useState('12:00')
  const [qwEnd, setQwEnd] = useState('13:30')

  // Skin picker modal inside Settings
  const [skinModalOpen, setSkinModalOpen] = useState(false)

  // Live optimistic glass blur slider (0..100), synced with backend settings
  const [localBlur, setLocalBlur] = useState<number>(() => state.settings.glass_blur ?? 45)
  const blurSaveTimerRef = useRef<number | null>(null)
  const isDraggingBlurRef = useRef(false)

  useEffect(() => {
    if (!isDraggingBlurRef.current && typeof state.settings.glass_blur === 'number') {
      setLocalBlur(state.settings.glass_blur)
    }
  }, [state.settings.glass_blur])

  const handleBlurChange = useCallback(
    (next: number) => {
      const val = Math.max(0, Math.min(100, Math.round(next)))
      isDraggingBlurRef.current = true
      setLocalBlur(val)
      if (blurSaveTimerRef.current !== null) {
        window.clearTimeout(blurSaveTimerRef.current)
      }
      blurSaveTimerRef.current = window.setTimeout(() => {
        isDraggingBlurRef.current = false
        void apiPost('/api/settings/glass-blur', { glass_blur: val }).then(onRefresh)
      }, 140)
    },
    [onRefresh],
  )

  const glassSurface = useMemo(
    () => computeGlassSurface(localBlur, isDark),
    [localBlur, isDark],
  )
  const glassPanelStyle = isGlass ? glassSurface.panelStyle : undefined

  // Particle burst for left hold button
  const chargeRef = useRef<ChargeState>({ active: false, progress: 0, x: 0, y: 0 })
  const burstOriginRef = useRef<{ x: number; y: number }>({ x: 300, y: 500 })
  const [burstSignal, setBurstSignal] = useState(0)

  // Native Win32 8-direction frameless window resize trigger
  const startEdgeResize = useCallback(
    (edge: 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw') =>
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.stopPropagation()
        void apiPost('/api/window/begin-resize', { edge })
      },
    [],
  )

  // Native Win32 120Hz window drag with sticky top-bottom horizontal rail support
  const startWindowMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    void apiPost('/api/window/begin-move')
  }, [])

  const fireBurst = useCallback((origin: { x: number; y: number }) => {
    burstOriginRef.current = origin
    setBurstSignal((n) => n + 1)
    window.dispatchEvent(
      new PointerEvent('pointerdown', {
        clientX: origin.x,
        clientY: origin.y,
        bubbles: true,
      }),
    )
  }, [])

  const primarySession = state.sessions[0] ?? null
  const nextPendingTask = useMemo(
    () => state.tasks.find((t) => t.status === 'pending') ?? state.tasks[0] ?? null,
    [state.tasks],
  )

  const surfacePanelClass = isGlass
    ? isDark
      ? 'border border-white/22 text-white'
      : 'border border-white/75 text-slate-950'
    : isDark
      ? isReactive
        ? 'border border-cyan-300/18 bg-slate-950/48 text-white backdrop-blur-md'
        : 'border border-white/15 bg-black/36 text-white backdrop-blur-md'
      : 'border border-white/60 bg-white/50 text-slate-900 backdrop-blur-md'

  const secondaryGlassClass = isDark
    ? 'bg-slate-800 text-white'
    : 'bg-white/92 text-slate-900'

  const inputClass = isDark
    ? 'border-white/20 bg-slate-950/55 text-white placeholder:text-white/50'
    : 'border-slate-300 bg-white/92 text-slate-900 placeholder:text-slate-500'

  const mutedText = isDark ? 'text-white/80' : 'text-slate-800'
  const strongText = isDark ? 'text-white' : 'text-slate-950'

  // ── Handlers ────────────────────────────────────────────────────────────────
  const handleAddTask = async () => {
    const title = newTitle.trim()
    if (!title) {
      toast.info('先输入一个任务名称再添加哦')
      return
    }
    const mins = Math.max(1, Math.min(360, Number(newDuration) || 25))
    await apiPost('/api/tasks/add', {
      title,
      date: selectedDate,
      time: newTime || '09:30',
      duration_min: mins,
      note: newNote.trim(),
    })
    setNewTitle('')
    setNewNote('')
    setNewTime(addMinutesToHM(newTime || '09:30', mins + 5))
    toast.success(`已添加任务：${title}`)
    onRefresh()
  }

  const openEditTask = (t: TaskItem) => {
    setEditingTask(t)
    setEditTitle(t.title)
    setEditTime(t.time)
    setEditDuration(t.duration_min)
    setEditNote(t.note)
  }

  const handleSaveEdit = async () => {
    if (!editingTask) return
    await apiPost('/api/tasks/update', {
      task_id: editingTask.id,
      title: editTitle.trim() || editingTask.title,
      time: editTime || editingTask.time,
      duration_min: Math.max(1, Math.min(360, Number(editDuration) || 25)),
      note: editNote.trim(),
    })
    setEditingTask(null)
    toast.success('任务已更新')
    onRefresh()
  }

  const handleQuickCountdown = async () => {
    const delay = Math.max(1, Math.min(480, Number(cdDelay) || 5))
    const dur = Math.max(1, Math.min(360, Number(cdDuration) || 25))
    const title = cdTitle.trim() || `${delay} 分钟后临时提醒`
    const created = await apiPost<TaskItem>('/api/tasks/quick-countdown', {
      title,
      delay_min: delay,
      duration_min: dur,
      note: cdNote.trim(),
    })
    setCdTitle('')
    setCdNote('')
    onSelectDate(created.date || state.today)
    setTab('today')
    toast.success(`已设定：${delay} 分钟后（${created.time}）全屏提醒`, {
      description: title,
    })
    onRefresh()
  }

  const buildDrafts = (items: ParsedTaskItem[], baseDate: string) => {
    if (items.length === 0) {
      toast.info('未识别到有效任务条数，请检查粘贴内容')
      return
    }
    const now = new Date(Date.now() + 10 * 60000)
    let cursor = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
    const drafts: DraftImportItem[] = items.map((it) => {
      const start = it.suggested_start || cursor
      let dur = 30
      if (it.suggested_start && it.suggested_end) {
        const [sh, sm] = it.suggested_start.split(':').map(Number)
        const [eh, em] = it.suggested_end.split(':').map(Number)
        const diff = eh * 60 + em - (sh * 60 + sm)
        if (diff >= 5 && diff <= 360) dur = diff
      }
      cursor = addMinutesToHM(start, dur + 5)
      return {
        title: it.title,
        note: it.note,
        time: start,
        duration_min: dur,
        included: true,
      }
    })
    setImportDate(baseDate || state.today)
    setImportDrafts(drafts)
    setImportStepIdx(0)
  }

  const handleParseText = async () => {
    if (!importText.trim()) {
      toast.info('请先粘贴工作清单，或点上方按钮选择文档')
      return
    }
    const res = await apiPost<{ items: ParsedTaskItem[]; detected_date: string }>(
      '/api/import/parse-text',
      { text: importText },
    )
    buildDrafts(res.items, res.detected_date)
  }

  const handlePickDocument = async () => {
    const res = await apiPost<{
      cancelled: boolean
      file_name?: string
      raw_text?: string
      items: ParsedTaskItem[]
      detected_date?: string
    }>('/api/import/pick-file')
    if (res.cancelled) return
    if (res.raw_text) setImportText(res.raw_text)
    buildDrafts(res.items || [], res.detected_date || state.today)
    if (res.file_name) {
      toast.success(`已读取文档：${res.file_name}（共拆出 ${(res.items || []).length} 项）`)
    }
  }

  const handleCommitImport = async () => {
    const chosen = importDrafts.filter((d) => d.included && d.title.trim())
    if (chosen.length === 0) {
      toast.info('没有勾选要写入的任务')
      return
    }
    const res = await apiPost<{ created_count: number }>('/api/import/commit', {
      date: importDate || state.today,
      items: chosen,
    })
    setImportDrafts([])
    setImportText('')
    onSelectDate(importDate || state.today)
    setTab('today')
    toast.success(`已成功导入 ${res.created_count} 项任务到 ${importDate}`)
    onRefresh()
  }

  const handleAddRoutine = async () => {
    const title = rtTitle.trim()
    if (!title) {
      toast.info('请输入每日固定任务名称')
      return
    }
    await apiPost('/api/routines/add', {
      title,
      time: rtTime || '09:30',
      duration_min: Math.max(1, Math.min(360, Number(rtDuration) || 30)),
      repeat: rtRepeat,
      note: rtNote.trim(),
    })
    setRtTitle('')
    setRtNote('')
    toast.success(`已添加固定任务：${title}`)
    onRefresh()
  }

  const handleSaveQuietWindows = async (next: QuietWindow[]) => {
    await apiPost('/api/settings/quiet-windows', { quiet_windows: next })
    onRefresh()
  }

  const handleAddQuietWindow = async () => {
    const next: QuietWindow[] = [
      ...state.settings.quiet_windows,
      {
        id: `qw-${Date.now()}`,
        name: qwName.trim() || '休息时段',
        start: qwStart || '12:00',
        end: qwEnd || '13:30',
        enabled: true,
      },
    ]
    await handleSaveQuietWindows(next)
    setQwName('')
    toast.success('已添加自动暂停时段')
  }

  const handleSwitchSkin = async (target: SkinId) => {
    await apiPost('/api/settings/skin', { skin: target })
    toast.success(`已切换皮肤：${SKINS[target].name}`)
    onRefresh()
  }

  // ── Left Focus Deck Inner ───────────────────────────────────────────────────
  const focusDeckInner = (
    <>
      <div className="flex w-full items-center justify-between gap-2">
        <span className="rounded-full bg-sky-500/20 px-3 py-1 text-xs font-bold text-sky-400 dark:text-sky-300">
          {primarySession
            ? state.sessions.length > 1
              ? `多线专注中（${state.sessions.length} 项）`
              : primarySession.paused
                ? '专注已暂停'
                : '专注进行中'
            : '待命中 · 到点强提醒'}
        </span>
        <span className="truncate text-xs font-medium opacity-75">{skinCfg.name}</span>
      </div>

      <div className="my-2 flex flex-col items-center">
        <div className="relative flex size-44 items-center justify-center">
          <svg className="absolute inset-0 size-full -rotate-90" viewBox="0 0 180 180">
            <circle
              cx="90"
              cy="90"
              r="78"
              fill="none"
              stroke="currentColor"
              strokeOpacity="0.14"
              strokeWidth="9"
            />
            <circle
              cx="90"
              cy="90"
              r="78"
              fill="none"
              stroke={skinCfg.accent}
              strokeWidth="9"
              strokeLinecap="round"
              strokeDasharray={490}
              strokeDashoffset={
                primarySession
                  ? Math.round(
                      490 * (1 - Math.min(1, primarySession.remaining_sec / Math.max(1, primarySession.total_sec))),
                    )
                  : Math.round(
                      490 * (1 - (state.stats.total > 0 ? state.stats.done / state.stats.total : 0)),
                    )
              }
            />
          </svg>
          <div className="flex flex-col items-center">
            <div className="tabular-nums font-mono text-4xl font-extrabold tracking-tight">
              {primarySession
                ? formatSec(primarySession.remaining_sec)
                : nextPendingTask
                  ? nextPendingTask.time
                  : '--:--'}
            </div>
            <div className="mt-1 text-xs font-semibold opacity-75">
              {primarySession ? '本轮剩余时间' : nextPendingTask ? '下一项提醒时间' : '暂无待办'}
            </div>
          </div>
        </div>

        <div className="mt-2 max-w-[260px] truncate text-base font-bold">
          {primarySession
            ? primarySession.title
            : nextPendingTask
              ? nextPendingTask.title
              : '添加今天的第一项任务吧'}
        </div>
        <div className="mt-1 max-w-[260px] truncate text-xs opacity-70">
          {primarySession
            ? primarySession.note || '专注计时运行中 · 顶部浮窗同步'
            : nextPendingTask
              ? `${nextPendingTask.duration_min} 分钟 · ${nextPendingTask.note || '到点全屏强提醒'}`
              : '支持粘贴整段工作文字自动拆解排期'}
        </div>
      </div>

      <div className="grid w-full grid-cols-2 gap-2.5">
        <div className="rounded-2xl border border-current/12 bg-current/[0.06] p-3">
          <div className="tabular-nums font-mono text-lg font-bold">
            {state.stats.done} / {state.stats.total}
          </div>
          <div className="text-[11px] opacity-70">当日已完成</div>
        </div>
        <div className="rounded-2xl border border-current/12 bg-current/[0.06] p-3">
          <div className="tabular-nums font-mono text-lg font-bold">
            {state.sessions.length} 项
          </div>
          <div className="text-[11px] opacity-70">同时专注中</div>
        </div>
      </div>

      <div className="mt-2 flex w-full flex-col gap-2">
        {isReactive || skin === 'classic' ? (
          <ParticleHoldButton
            compact
            durationMs={3000}
            idleLabel="长按 3 秒 · 体验全屏强提醒"
            chargeRef={chargeRef}
            onSupernova={fireBurst}
            onComplete={() => void apiPost('/api/tasks/demo').then(onRefresh)}
          />
        ) : (
          <GlassSlideToConfirm
            size="sm"
            mirror
            resetAfter={1600}
            pendingLabel="正在切入全屏"
            successLabel="已开启强提醒"
            fillClassName="bg-sky-500 text-white"
            onConfirm={async () => {
              await apiPost('/api/tasks/demo')
              onRefresh()
            }}
          >
            右滑体验全屏强提醒
          </GlassSlideToConfirm>
        )}

        {state.sessions.length > 0 && (
          <GlassButton
            size="sm"
            material="tinted"
            className={`w-full ${secondaryGlassClass}`}
            onClick={() =>
              void apiPost('/api/focus/pills-visible', { visible: true }).then(() => {
                toast.info('已唤出桌面顶部倒计时浮窗')
                onRefresh()
              })
            }
          >
            唤出桌面顶部倒计时浮窗
          </GlassButton>
        )}
      </div>
    </>
  )

  return (
    <ClickSpark
      sparkColor={['#38bdf8', '#c084fc', '#fde047']}
      sparkCount={10}
      sparkRadius={22}
      ring
      disabled={!isReactive}
      className="relative h-dvh w-screen overflow-hidden"
    >
      <SkinBackdrop settings={{ ...state.settings, glass_blur: localBlur }} />

      <GlassToaster
        toaster={appToaster}
        gather={false}
        title="保持专注 · 通知"
        labels={{ less: '收起', clear: '清空' }}
      />

      {/* Full-width top drag strip covering the top padding edge (right below the 5px top resize edge) */}
      <div
        className="fixed inset-x-3 top-[5px] z-30 h-[14px] cursor-move"
        onPointerDown={startWindowMove}
        onDoubleClick={() => void apiPost('/api/window/toggle-maximize')}
      />

      <div className="relative z-10 grid h-full grid-rows-[auto_minmax(0,1fr)] gap-3 p-4">
        {/* Top Bar (Frameless draggable zones + glass nav + window controls; buttons stay outside drag-region!) */}
        <header className="flex min-h-12 items-center justify-between gap-2 px-1">
          <div
            onPointerDown={startWindowMove}
            onDoubleClick={() => void apiPost('/api/window/toggle-maximize')}
            className={`flex shrink-0 cursor-move items-center gap-2.5 select-none ${
              isGlass
                ? isDark
                  ? 'rounded-2xl border border-white/15 bg-slate-950/55 px-3 py-1.5 backdrop-blur-md'
                  : 'rounded-2xl border border-white/75 bg-white/75 px-3 py-1.5 backdrop-blur-md'
                : ''
            }`}
          >
            <div className="flex size-9 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-400 to-indigo-600 text-white shadow-lg">
              <Clock className="size-5" />
            </div>
            <div>
              <div className={`flex items-center gap-2 text-[15px] font-bold leading-tight whitespace-nowrap ${strongText}`}>
                <span>保持专注</span>
                <span
                  className={`rounded-full px-2 py-0.5 font-mono text-[10.5px] font-bold ${
                    isDark ? 'bg-sky-500/25 text-sky-300' : 'bg-sky-600/15 text-sky-700'
                  }`}
                >
                  v{state.version}
                </span>
              </div>
              <div className={`hidden text-[11px] font-medium xl:block ${mutedText}`}>
                当前皮肤：{skinCfg.name} · {state.settings.minimize_to_tray ? '关窗自动缩入托盘守护' : '关窗直接退出'}
              </div>
            </div>
          </div>

          <div
            className="h-10 min-w-3 flex-1 cursor-move"
            onPointerDown={startWindowMove}
            onDoubleClick={() => void apiPost('/api/window/toggle-maximize')}
          />

          <GlassTabs<MainTab>
            aria-label="主功能导航"
            size="md"
            value={tab}
            onValueChange={setTab}
            highlightClassName={
              isDark ? 'bg-sky-500 shadow-md' : 'bg-slate-900 shadow-md'
            }
            className={
              isDark
                ? 'border border-white/25 bg-slate-950/82 shadow-lg backdrop-blur-xl [&_button]:!text-white/92 [&_button:hover]:!text-white [&_button[aria-checked=true]]:!text-white'
                : 'border border-slate-900/18 bg-white/88 shadow-lg backdrop-blur-xl [&_button]:!text-slate-800 [&_button:hover]:!text-slate-950 [&_button[aria-checked=true]]:!text-white'
            }
            options={[
              { value: 'today', label: '今日专注' },
              { value: 'routines', label: '每日固定' },
              { value: 'import', label: '导入排期' },
              { value: 'countdown', label: '临时提醒' },
              { value: 'settings', label: '设置' },
            ]}
          />

          <div
            className="h-10 min-w-3 flex-1 cursor-move"
            onPointerDown={startWindowMove}
            onDoubleClick={() => void apiPost('/api/window/toggle-maximize')}
          />

          <div className="flex shrink-0 items-center gap-2">
            <GlassButton
              size="md"
              material="tinted"
              className="bg-sky-500 text-white"
              icon={<Bell />}
              onClick={() => void apiPost('/api/tasks/demo').then(onRefresh)}
            >
              测试全屏提醒
            </GlassButton>

            {/* Integrated Frameless Window Controls */}
            <div
              className={`inline-flex items-center gap-0.5 rounded-full border p-1 shadow-md backdrop-blur-xl ${
                isDark
                  ? 'border-white/22 bg-slate-950/78 text-white'
                  : 'border-slate-900/16 bg-white/86 text-slate-800'
              }`}
            >
              <button
                type="button"
                aria-label="最小化"
                title="最小化"
                onClick={() => void apiPost('/api/window/minimize')}
                className={`inline-flex size-7 cursor-pointer items-center justify-center rounded-full transition-colors ${
                  isDark ? 'hover:bg-white/15' : 'hover:bg-slate-900/10'
                }`}
              >
                <Minus className="size-3.5" />
              </button>
              <button
                type="button"
                aria-label="最大化或还原"
                title="最大化 / 还原"
                onClick={() => void apiPost('/api/window/toggle-maximize')}
                className={`inline-flex size-7 cursor-pointer items-center justify-center rounded-full transition-colors ${
                  isDark ? 'hover:bg-white/15' : 'hover:bg-slate-900/10'
                }`}
              >
                <Square className="size-3" />
              </button>
              <button
                type="button"
                aria-label="关闭窗口"
                title={state.settings.minimize_to_tray ? '关闭到托盘后台守护' : '退出保持专注'}
                onClick={() => void apiPost('/api/window/close')}
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-rose-500 hover:text-white"
              >
                <X className="size-3.5" />
              </button>
            </div>
          </div>
        </header>

        {/* TAB 1: 今日专注 */}
        {tab === 'today' && (
          <main className="grid min-h-0 grid-cols-[minmax(270px,320px)_minmax(0,1fr)] gap-4">
            {usePlainDeck ? (
              <aside
                className={`flex min-h-0 flex-col items-center justify-between rounded-[28px] p-5 text-center ${surfacePanelClass}`}
              >
                {focusDeckInner}
              </aside>
            ) : (
              <GlassCard
                key={`${skin}-${state.settings.glass_dark_preset}-${state.settings.glass_light_preset}-${state.settings.wp_rev}`}
                blur={glassSurface.cardBlurPx}
                tint={glassSurface.cardTint}
                className="flex min-h-0 flex-col items-center justify-between p-5 text-center"
              >
                {focusDeckInner}
              </GlassCard>
            )}

            <section
              style={glassPanelStyle}
              className={`flex min-h-0 flex-col gap-3 overflow-x-hidden overflow-y-auto rounded-[28px] p-5 ${surfacePanelClass}`}
            >
              {/* Date Header & Global Pause */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <GlassButton
                    size="sm"
                    material="tinted"
                    className={secondaryGlassClass}
                    aria-label="前一天"
                    onClick={() => onSelectDate(shiftDateStr(selectedDate, -1))}
                  >
                    <ChevronLeft className="size-4" />
                  </GlassButton>
                  <div className="px-1">
                    <div className="text-lg font-extrabold tracking-tight whitespace-nowrap">
                      {formatChineseDate(selectedDate)}
                      {selectedDate === state.today ? ' · 今天' : ''}
                    </div>
                  </div>
                  <GlassButton
                    size="sm"
                    material="tinted"
                    className={secondaryGlassClass}
                    aria-label="后一天"
                    onClick={() => onSelectDate(shiftDateStr(selectedDate, 1))}
                  >
                    <ChevronRight className="size-4" />
                  </GlassButton>
                  {selectedDate !== state.today && (
                    <GlassButton
                      size="sm"
                      material="tinted"
                      className={secondaryGlassClass}
                      onClick={() => onSelectDate(state.today)}
                    >
                      回今天
                    </GlassButton>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <GlassButton
                    size="sm"
                    material="tinted"
                    className={
                      state.global_paused ? 'bg-amber-500 text-slate-950' : secondaryGlassClass
                    }
                    onClick={() =>
                      void apiPost('/api/settings/toggle-pause').then(() => {
                        toast.info(state.global_paused ? '已恢复全局强提醒' : '已暂停全局强提醒')
                        onRefresh()
                      })
                    }
                  >
                    {state.global_paused ? '已暂停 · 点此恢复' : '暂停全局提醒'}
                  </GlassButton>
                </div>
              </div>

              {/* Quiet Window Guard Banner */}
              {state.active_quiet && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-400/35 bg-amber-500/15 px-4 py-2.5 text-xs">
                  <div className="flex items-center gap-2 font-semibold text-amber-300">
                    <ShieldAlert className="size-4 shrink-0" />
                    <span>
                      自动暂停守护中：「{state.active_quiet.name}」（{state.active_quiet.display_range}），期间任务自动顺延至结束点
                    </span>
                  </div>
                  <GlassButton
                    size="sm"
                    material="tinted"
                    className="bg-amber-500 text-slate-950"
                    onClick={() =>
                      void apiPost('/api/settings/temp-override').then(() => {
                        toast.info('已本次临时恢复提醒，结束后自动恢复守护')
                        onRefresh()
                      })
                    }
                  >
                    本次临时恢复提醒
                  </GlassButton>
                </div>
              )}

              {/* Update Available Banner */}
              {state.update.status === 'available' && state.update.release && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-sky-400/40 bg-sky-500/16 px-4 py-2.5 text-xs">
                  <span className="font-bold text-sky-300">
                    发现新版本 v{state.update.release.version}：{state.update.release.notes.split('\n')[0]}
                  </span>
                  <GlassButton
                    size="sm"
                    material="tinted"
                    className="bg-sky-500 text-white"
                    onClick={() => setTab('settings')}
                  >
                    前往一键更新
                  </GlassButton>
                </div>
              )}

              {/* Concurrent Multi-Task Focus Banner */}
              {state.sessions.length > 0 && (
                <div className="flex flex-col gap-1.5 rounded-2xl border border-emerald-400/35 bg-emerald-500/12 px-3.5 py-2.5">
                  <div className="flex items-center justify-between text-xs font-bold text-emerald-300">
                    <span>多线专注进行中（共 {state.sessions.length} 项同时计时，互不顶掉）</span>
                    <button
                      type="button"
                      onClick={() =>
                        void apiPost('/api/focus/pills-visible', { visible: true }).then(onRefresh)
                      }
                      className="cursor-pointer rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/30"
                    >
                      唤出顶部浮窗
                    </button>
                  </div>
                  {state.sessions.map((s) => (
                    <div
                      key={s.task_id}
                      className="flex items-center justify-between gap-2 rounded-xl bg-black/25 px-3 py-1.5 text-xs"
                    >
                      <span className="truncate font-bold">{s.title}</span>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="tabular-nums font-mono text-sm font-extrabold text-sky-300">
                          {formatSec(s.remaining_sec)}
                        </span>
                        <GlassButton
                          size="sm"
                          material="tinted"
                          className={secondaryGlassClass}
                          onClick={() =>
                            void apiPost('/api/focus/toggle-pause', { task_id: s.task_id }).then(
                              onRefresh,
                            )
                          }
                        >
                          {s.paused ? '继续' : '暂停'}
                        </GlassButton>
                        <GlassButton
                          size="sm"
                          material="tinted"
                          className="bg-emerald-500 text-white"
                          onClick={() =>
                            void apiPost('/api/focus/finish', { task_id: s.task_id }).then(() => {
                              toast.success(`「${s.title}」已标记完成`)
                              onRefresh()
                            })
                          }
                        >
                          我干完了
                        </GlassButton>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Quick Add Bar */}
              <div
                className={`flex flex-wrap items-center gap-2 rounded-2xl border p-2.5 ${
                  isDark ? 'border-white/12 bg-white/[0.05]' : 'border-slate-900/10 bg-white/70'
                }`}
              >
                <input
                  type="time"
                  value={newTime}
                  onChange={(e) => setNewTime(e.target.value)}
                  aria-label="提醒时间"
                  className={`h-10 rounded-xl border px-2.5 font-mono text-sm font-bold outline-none ${inputClass}`}
                />
                <input
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void handleAddTask()}
                  placeholder="输入工作任务，到点自动全屏强提醒..."
                  className={`h-10 min-w-[180px] flex-1 rounded-xl border px-3 text-sm outline-none ${inputClass}`}
                />
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={1}
                    max={360}
                    value={newDuration}
                    onChange={(e) => setNewDuration(Number(e.target.value))}
                    aria-label="专注时长数字"
                    className={`h-10 w-16 rounded-xl border px-2 text-center font-mono text-sm font-bold outline-none ${inputClass}`}
                  />
                  <span className={`text-xs font-semibold ${mutedText}`}>分钟</span>
                </div>
                <GlassButton
                  size="md"
                  material="tinted"
                  className="bg-sky-500 text-white"
                  icon={<Plus />}
                  onClick={() => void handleAddTask()}
                >
                  添加任务
                </GlassButton>
              </div>

              {/* Task List (part of the unified whole-panel scroll above) */}
              <div className="space-y-2 pb-1">
                {state.tasks.length === 0 ? (
                  <div className="flex h-full min-h-[160px] flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-current/15 p-6 text-center">
                    <Calendar className="size-8 opacity-45" />
                    <div className="text-sm font-bold opacity-80">这一天还没有安排任务</div>
                    <div className={`text-xs ${mutedText}`}>
                      可以直接在上方添加，或点「导入排期」把整段工作文字自动拆成任务清单
                    </div>
                  </div>
                ) : (
                  state.tasks.map((task) => {
                    const isRunning = state.sessions.some((s) => s.task_id === task.id)
                    const isDone = task.status === 'done'
                    const isIncomplete = task.status === 'incomplete'
                    const endHM = addMinutesToHM(task.time, task.duration_min)
                    const snoozeTime = task.snooze_until ? task.snooze_until.slice(11, 16) : ''

                    return (
                      <div
                        key={task.id}
                        className={`flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3 transition-colors ${
                          isRunning
                            ? 'border-sky-400/55 bg-sky-500/18'
                            : isDark
                              ? 'border-white/12 bg-white/[0.06]'
                              : 'border-slate-900/10 bg-white/70'
                        } ${isDone ? 'opacity-65' : ''}`}
                      >
                        <div className="w-16 shrink-0 font-mono">
                          <div className="text-base font-extrabold">{task.time}</div>
                          <div className={`text-[11px] ${mutedText}`}>至 {endHM}</div>
                        </div>

                        <div className="min-w-[160px] flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-[15px] font-bold">{task.title}</span>
                            {task.routine_id && (
                              <span className="rounded-full bg-indigo-500/20 px-2 py-0.5 text-[10px] font-bold text-indigo-300">
                                每日固定
                              </span>
                            )}
                            {snoozeTime && task.status === 'pending' && (
                              <span className="rounded-full bg-amber-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-300">
                                提醒于 {snoozeTime}
                              </span>
                            )}
                          </div>
                          <div className={`mt-0.5 truncate text-xs ${mutedText}`}>
                            {task.duration_min} 分钟
                            {task.note ? ` · ${task.note}` : ''}
                            {task.checkin_note ? ` · 备注：${task.checkin_note}` : ''}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          {isDone ? (
                            <span className="rounded-full bg-emerald-500/20 px-3 py-1 text-xs font-bold text-emerald-400">
                              已完成
                            </span>
                          ) : isIncomplete ? (
                            <span className="rounded-full bg-rose-500/20 px-3 py-1 text-xs font-bold text-rose-300">
                              未完成
                            </span>
                          ) : isRunning ? (
                            <GlassButton
                              size="sm"
                              material="tinted"
                              className="bg-emerald-500 text-white"
                              onClick={() =>
                                void apiPost('/api/focus/finish', { task_id: task.id }).then(() => {
                                  toast.success(`「${task.title}」已标记完成`)
                                  onRefresh()
                                })
                              }
                            >
                              我干完了
                            </GlassButton>
                          ) : (
                            <>
                              <GlassButton
                                size="sm"
                                material="tinted"
                                className="bg-sky-500 text-white"
                                onClick={() =>
                                  void apiPost('/api/tasks/start-now', { task_id: task.id }).then(
                                    () => {
                                      toast.success(`开始专注：${task.title}`)
                                      onRefresh()
                                    },
                                  )
                                }
                              >
                                立即开始
                              </GlassButton>
                              <GlassButton
                                size="sm"
                                material="tinted"
                                className={secondaryGlassClass}
                                onClick={() =>
                                  void apiPost('/api/tasks/trigger-overlay', {
                                    task_id: task.id,
                                  }).then(onRefresh)
                                }
                              >
                                全屏
                              </GlassButton>
                            </>
                          )}

                          <button
                            type="button"
                            aria-label="编辑任务"
                            onClick={() => openEditTask(task)}
                            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full border border-current/15 bg-current/[0.06] opacity-80 hover:opacity-100"
                          >
                            <Edit3 className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label="删除任务"
                            onClick={() =>
                              void apiPost('/api/tasks/delete', { task_id: task.id }).then(() => {
                                toast('已删除任务')
                                onRefresh()
                              })
                            }
                            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full border border-rose-400/30 bg-rose-500/12 text-rose-300 hover:bg-rose-500/25"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </div>
                      </div>
                    )
                  })
                )}
              </div>
            </section>
          </main>
        )}

        {/* TAB 2: 多久后提醒（临时倒计时） */}
        {tab === 'countdown' && (
          <main className="flex min-h-0 items-center justify-center">
            <section
              style={glassPanelStyle}
              className={`flex w-full max-w-[680px] flex-col gap-5 rounded-[28px] p-7 ${surfacePanelClass}`}
            >
              <div className="flex items-center gap-2.5">
                <Timer className="size-6 text-sky-400" />
                <div>
                  <h2 className="text-xl font-extrabold">多久后提醒（临时倒计时任务）</h2>
                  <p className={`text-xs ${mutedText}`}>
                    不用算具体几点几分，直接选“几分钟后全屏强提醒我做某件事”，精确到秒准点弹出！
                  </p>
                </div>
              </div>

              <div>
                <div className="mb-2 text-xs font-bold opacity-80">1. 多久后触发全屏提醒：</div>
                <div className="flex flex-wrap gap-2">
                  {[5, 10, 15, 25, 30, 45, 60].map((m) => (
                    <GlassButton
                      key={m}
                      size="sm"
                      material="tinted"
                      className={cdDelay === m ? 'bg-sky-500 text-white' : secondaryGlassClass}
                      onClick={() => setCdDelay(m)}
                    >
                      {m} 分钟后
                    </GlassButton>
                  ))}
                </div>
                <div className="mt-3 flex items-center gap-2">
                  <span className="text-xs font-semibold opacity-80">自定义等待时长：</span>
                  <input
                    type="number"
                    min={1}
                    max={480}
                    value={cdDelay}
                    onChange={(e) => setCdDelay(Number(e.target.value))}
                    className={`h-10 w-20 rounded-xl border text-center font-mono text-sm font-bold outline-none ${inputClass}`}
                  />
                  <span className="text-xs font-semibold opacity-80">分钟后提醒</span>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
                <div>
                  <div className="mb-1.5 text-xs font-bold opacity-80">2. 到点要做什么：</div>
                  <input
                    value={cdTitle}
                    onChange={(e) => setCdTitle(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && void handleQuickCountdown()}
                    placeholder="例如：核对报表数据 / 回复客户消息 / 参加线上例会"
                    className={`h-10 w-full rounded-xl border px-3 text-sm outline-none ${inputClass}`}
                  />
                </div>
                <div>
                  <div className="mb-1.5 text-xs font-bold opacity-80">预计专注时长：</div>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      max={360}
                      value={cdDuration}
                      onChange={(e) => setCdDuration(Number(e.target.value))}
                      className={`h-10 w-20 rounded-xl border text-center font-mono text-sm font-bold outline-none ${inputClass}`}
                    />
                    <span className="text-xs font-semibold opacity-80">分钟</span>
                  </div>
                </div>
              </div>

              <div>
                <div className="mb-1.5 text-xs font-bold opacity-80">备注（可选）：</div>
                <input
                  value={cdNote}
                  onChange={(e) => setCdNote(e.target.value)}
                  placeholder="补充需要注意的细节或资料链接"
                  className={`h-10 w-full rounded-xl border px-3 text-sm outline-none ${inputClass}`}
                />
              </div>

              <div className="flex justify-end pt-1">
                <GlassButton
                  size="lg"
                  material="tinted"
                  className="bg-sky-500 text-white"
                  icon={<Bell />}
                  onClick={() => void handleQuickCountdown()}
                >
                  设定 {Math.max(1, cdDelay || 5)} 分钟后全屏强提醒
                </GlassButton>
              </div>
            </section>
          </main>
        )}

        {/* TAB 3: 导入排期（粘贴 / 选择文档自动拆解 + 逐条定时间段） */}
        {tab === 'import' && (
          <main className="min-h-0 overflow-hidden">
            <section
              style={glassPanelStyle}
              className={`flex h-full min-h-0 flex-col gap-4 overflow-y-auto rounded-[28px] p-6 ${surfacePanelClass}`}
            >
              {importDrafts.length === 0 ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <FileText className="size-6 text-sky-400" />
                      <div>
                        <h2 className="text-xl font-extrabold">
                          导入工作清单 · 自动拆解与逐条排期
                        </h2>
                        <p className={`text-xs ${mutedText}`}>
                          把工作清单文字粘贴进来，或选择 .txt / .md / .docx 文档，自动拆条后逐个为你安排时间段
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <GlassButton
                        size="md"
                        material="tinted"
                        className={secondaryGlassClass}
                        onClick={() => void handlePickDocument()}
                      >
                        选择文档 (.txt / .md / .docx)
                      </GlassButton>
                      <input
                        type="date"
                        value={importDate}
                        onChange={(e) => setImportDate(e.target.value)}
                        className={`h-10 rounded-xl border px-3 font-mono text-sm font-bold outline-none ${inputClass}`}
                      />
                    </div>
                  </div>

                  <textarea
                    value={importText}
                    onChange={(e) => setImportText(e.target.value)}
                    placeholder={
                      '直接粘贴整段工作清单，例如：\n\n今日工作：\n1. 整理本周项目进度汇报\n2. 核对部门数据报表（重点核查汇总页）\n3. 回复客户确认邮件与排期反馈\n4. 准备明天上午的演示文档'
                    }
                    className={`min-h-[260px] flex-1 resize-none rounded-2xl border p-4 text-sm leading-relaxed outline-none ${inputClass}`}
                  />

                  <div className="flex items-center justify-between gap-2">
                    <GlassButton
                      size="md"
                      material="tinted"
                      className={secondaryGlassClass}
                      onClick={() => setImportText('')}
                    >
                      清空文本
                    </GlassButton>
                    <GlassButton
                      size="lg"
                      material="tinted"
                      className="bg-sky-500 text-white"
                      onClick={() => void handleParseText()}
                    >
                      自动拆解并逐条排期
                    </GlassButton>
                  </div>
                </>
              ) : (
                (() => {
                  const cur = importDrafts[importStepIdx]
                  const updateCur = (patch: Partial<DraftImportItem>) => {
                    setImportDrafts((prev) =>
                      prev.map((item, i) => (i === importStepIdx ? { ...item, ...patch } : item)),
                    )
                  }
                  const goNext = () => {
                    if (importStepIdx < importDrafts.length - 1) {
                      const nextEnd = addMinutesToHM(cur.time, cur.duration_min + 5)
                      setImportDrafts((prev) =>
                        prev.map((item, i) =>
                          i === importStepIdx + 1 ? { ...item, time: nextEnd } : item,
                        ),
                      )
                      setImportStepIdx((i) => i + 1)
                    }
                  }

                  return (
                    <div className="flex min-h-0 flex-1 flex-col justify-between gap-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="rounded-full bg-sky-500/20 px-3 py-1 text-xs font-bold text-sky-300">
                            第 {importStepIdx + 1} / {importDrafts.length} 项 · 排期日期 {importDate}
                          </span>
                          <h2 className="mt-2 text-2xl font-extrabold">{cur.title}</h2>
                        </div>
                        <GlassButton
                          size="sm"
                          material="tinted"
                          className={secondaryGlassClass}
                          onClick={() => setImportDrafts([])}
                        >
                          返回重新粘贴
                        </GlassButton>
                      </div>

                      <div className="grid gap-4 rounded-2xl border border-current/12 bg-current/[0.04] p-5">
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div>
                            <div className="mb-1.5 text-xs font-bold opacity-80">任务标题：</div>
                            <input
                              value={cur.title}
                              onChange={(e) => updateCur({ title: e.target.value })}
                              className={`h-10 w-full rounded-xl border px-3 text-sm font-bold outline-none ${inputClass}`}
                            />
                          </div>
                          <div>
                            <div className="mb-1.5 text-xs font-bold opacity-80">备注说明：</div>
                            <input
                              value={cur.note}
                              onChange={(e) => updateCur({ note: e.target.value })}
                              className={`h-10 w-full rounded-xl border px-3 text-sm outline-none ${inputClass}`}
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-4">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold opacity-80">开始时间：</span>
                            <input
                              type="time"
                              value={cur.time}
                              onChange={(e) => updateCur({ time: e.target.value })}
                              className={`h-10 rounded-xl border px-3 font-mono text-sm font-bold outline-none ${inputClass}`}
                            />
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold opacity-80">专注时长：</span>
                            <input
                              type="number"
                              min={5}
                              max={360}
                              value={cur.duration_min}
                              onChange={(e) =>
                                updateCur({ duration_min: Math.max(5, Number(e.target.value) || 5) })
                              }
                              className={`h-10 w-20 rounded-xl border text-center font-mono text-sm font-bold outline-none ${inputClass}`}
                            />
                            <span className="text-xs font-bold opacity-80">分钟</span>
                            <span className={`font-mono text-xs ${mutedText}`}>
                              （预计 {addMinutesToHM(cur.time, cur.duration_min)} 结束）
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-semibold opacity-75">快捷时长：</span>
                          {[5, 15, 30, 45, 60, 90].map((m) => (
                            <GlassButton
                              key={m}
                              size="sm"
                              material="tinted"
                              className={
                                cur.duration_min === m ? 'bg-sky-500 text-white' : secondaryGlassClass
                              }
                              onClick={() => updateCur({ duration_min: m })}
                            >
                              {m} 分钟
                            </GlassButton>
                          ))}
                        </div>

                        <div className="flex items-center gap-2 text-xs">
                          <Switch
                            size="sm"
                            checked={cur.included}
                            onChange={(v) => updateCur({ included: v })}
                            label=""
                            color={skinCfg.accent}
                          />
                          <span className="font-semibold">
                            {cur.included ? '导入此项任务' : '已跳过此项任务'}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <GlassButton
                          size="md"
                          material="tinted"
                          className={secondaryGlassClass}
                          disabled={importStepIdx === 0}
                          onClick={() => setImportStepIdx((i) => Math.max(0, i - 1))}
                        >
                          上一条
                        </GlassButton>

                        <div className="flex items-center gap-2">
                          {importStepIdx < importDrafts.length - 1 ? (
                            <GlassButton
                              size="md"
                              material="tinted"
                              className="bg-sky-500 text-white"
                              onClick={goNext}
                            >
                              确认并排下一条
                            </GlassButton>
                          ) : null}
                          <GlassButton
                            size="md"
                            material="tinted"
                            className="bg-emerald-500 text-white"
                            icon={<CheckCircle2 />}
                            onClick={() => void handleCommitImport()}
                          >
                            全部写入排期（{importDrafts.filter((d) => d.included).length} 项）
                          </GlassButton>
                        </div>
                      </div>
                    </div>
                  )
                })()
              )}
            </section>
          </main>
        )}

        {/* TAB 4: 每日固定任务 */}
        {tab === 'routines' && (
          <main className="min-h-0 overflow-hidden">
            <section
              style={glassPanelStyle}
              className={`flex h-full min-h-0 flex-col gap-4 overflow-hidden rounded-[28px] p-6 ${surfacePanelClass}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <Repeat className="size-6 text-sky-400" />
                  <div>
                    <h2 className="text-xl font-extrabold">每日固定任务（每天自动生成排期）</h2>
                    <p className={`text-xs ${mutedText}`}>
                      设好一次，每天零点或启动软件时自动写入当天排期，不再重复录入
                    </p>
                  </div>
                </div>
                <GlassButton
                  size="md"
                  material="tinted"
                  className="bg-sky-500 text-white"
                  icon={<RefreshCw />}
                  onClick={() =>
                    void apiPost<{ synced_count: number }>('/api/routines/sync').then((r) => {
                      toast.success(`已同步 ${r.synced_count} 项固定任务到今日`)
                      onRefresh()
                    })
                  }
                >
                  立即同步到今日
                </GlassButton>
              </div>

              <div
                className={`flex flex-wrap items-center gap-2 rounded-2xl border p-3 ${
                  isDark ? 'border-white/12 bg-white/[0.05]' : 'border-slate-900/10 bg-white/70'
                }`}
              >
                <input
                  type="time"
                  value={rtTime}
                  onChange={(e) => setRtTime(e.target.value)}
                  className={`h-10 rounded-xl border px-2.5 font-mono text-sm font-bold outline-none ${inputClass}`}
                />
                <input
                  value={rtTitle}
                  onChange={(e) => setRtTitle(e.target.value)}
                  placeholder="固定任务名称（例如：整理今日工作计划）"
                  className={`h-10 min-w-[180px] flex-1 rounded-xl border px-3 text-sm outline-none ${inputClass}`}
                />
                <input
                  type="number"
                  min={5}
                  max={240}
                  value={rtDuration}
                  onChange={(e) => setRtDuration(Number(e.target.value))}
                  className={`h-10 w-16 rounded-xl border text-center font-mono text-sm font-bold outline-none ${inputClass}`}
                />
                <span className={`text-xs font-semibold ${mutedText}`}>分钟</span>
                <select
                  value={rtRepeat}
                  onChange={(e) => setRtRepeat(e.target.value as 'daily' | 'weekdays')}
                  className={`h-10 rounded-xl border px-3 text-xs font-bold outline-none ${inputClass}`}
                >
                  <option value="weekdays">仅工作日（周一至周五）</option>
                  <option value="daily">每天重复</option>
                </select>
                <GlassButton
                  size="md"
                  material="tinted"
                  className="bg-sky-500 text-white"
                  icon={<Plus />}
                  onClick={() => void handleAddRoutine()}
                >
                  添加固定任务
                </GlassButton>
              </div>

              <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-1">
                {state.routines.length === 0 ? (
                  <div className="flex h-full min-h-[160px] items-center justify-center rounded-2xl border border-dashed border-current/15 text-sm opacity-65">
                    还没有设置每日固定任务，在上方添加一个试试吧
                  </div>
                ) : (
                  state.routines.map((r) => (
                    <div
                      key={r.id}
                      className={`flex items-center justify-between gap-4 rounded-2xl border px-4 py-3 ${
                        isDark ? 'border-white/12 bg-white/[0.06]' : 'border-slate-900/10 bg-white/70'
                      }`}
                    >
                      <div className="flex items-center gap-4 min-w-0">
                        <span className="font-mono text-base font-extrabold">{r.time}</span>
                        <div className="min-w-0">
                          <div className="truncate text-sm font-bold">{r.title}</div>
                          <div className={`text-xs ${mutedText}`}>
                            {r.duration_min} 分钟 · {r.repeat === 'weekdays' ? '仅工作日' : '每天'}
                            {r.note ? ` · ${r.note}` : ''}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <Switch
                          size="sm"
                          checked={r.enabled}
                          onChange={(val) =>
                            void apiPost('/api/routines/update', {
                              routine_id: r.id,
                              enabled: val,
                            }).then(onRefresh)
                          }
                          label=""
                          color={skinCfg.accent}
                        />
                        <button
                          type="button"
                          aria-label="删除固定任务"
                          onClick={() =>
                            void apiPost('/api/routines/delete', { routine_id: r.id }).then(() => {
                              toast('已删除固定任务')
                              onRefresh()
                            })
                          }
                          className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full border border-rose-400/30 bg-rose-500/12 text-rose-300 hover:bg-rose-500/25"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>
          </main>
        )}

        {/* TAB 5: 设置界面（干净单列 + 点击「皮肤设置」弹出皮肤与自定义壁纸窗口） */}
        {tab === 'settings' && (
          <main className="flex min-h-0 items-start justify-center overflow-hidden">
            <section
              style={glassPanelStyle}
              className={`no-scrollbar flex max-h-full w-full max-w-[780px] flex-col gap-4 overflow-x-hidden overflow-y-auto rounded-[28px] p-6 ${surfacePanelClass}`}
            >
              {/* Appearance / Skin Setting Entry Row */}
              <div
                className={`flex flex-col gap-3.5 rounded-2xl border p-4 ${
                  isDark ? 'border-sky-400/30 bg-sky-500/12' : 'border-sky-500/30 bg-sky-500/10'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-sky-500/20 text-sky-400">
                      <Sparkles className="size-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-extrabold">皮肤设置</div>
                      <div className={`truncate text-xs ${mutedText}`}>
                        当前使用：{skinCfg.name}（支持亮/深色液态玻璃自定义背景图与 GPU 粒子/流体）
                      </div>
                    </div>
                  </div>
                  <GlassButton
                    size="sm"
                    material="tinted"
                    className="bg-sky-500 text-white"
                    onClick={() => setSkinModalOpen(true)}
                  >
                    打开皮肤设置
                  </GlassButton>
                </div>

                {/* Live Liquid Glass Blur Slider */}
                <div className="border-t border-current/10 pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 text-xs font-extrabold">
                        <span>液态玻璃模糊度</span>
                        <span className="rounded-full bg-sky-500/20 px-2 py-0.5 font-mono text-[11px] font-bold text-sky-400">
                          {localBlur}%
                        </span>
                      </div>
                      <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                        {isGlass
                          ? '往左调更清透（清晰露壁纸），往右调磨砂更浓，拖动实时预览'
                          : '当前为非液态玻璃皮肤；切换到亮色 / 深色液态玻璃后此设置即刻生效'}
                      </div>
                    </div>
                    {localBlur !== 45 && (
                      <button
                        type="button"
                        onClick={() => handleBlurChange(45)}
                        className="cursor-pointer rounded-full border border-current/20 bg-current/10 px-2.5 py-1 text-[11px] font-bold hover:bg-current/20"
                      >
                        恢复默认
                      </button>
                    )}
                  </div>

                  <div className="mt-2.5 flex items-center gap-3 px-1">
                    <span className={`shrink-0 text-[11px] font-semibold ${mutedText}`}>清透看壁纸</span>
                    <div className="flex-1 px-2">
                      <RangeSlider
                        size="sm"
                        min={0}
                        max={100}
                        step={1}
                        value={localBlur}
                        onChange={handleBlurChange}
                        label=""
                        showValue={false}
                        color={skinCfg.accent}
                        theme={isDark ? 'dark' : 'light'}
                      />
                    </div>
                    <span className={`shrink-0 text-[11px] font-semibold ${mutedText}`}>浓磨砂</span>
                  </div>
                </div>
              </div>

              {/* Quiet Windows */}
              <div className="border-t border-current/10 pt-3.5">
                <h2 className="text-sm font-extrabold">自动暂停 / 静默时段（午休与下班）</h2>
                <p className={`mt-0.5 text-xs ${mutedText}`}>
                  在这些时段内不弹全屏，任务自动顺延到时段结束后触发（支持跨午夜）
                </p>

                <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                  {state.settings.quiet_windows.map((w) => (
                    <div
                      key={w.id}
                      className={`flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2 ${
                        isDark ? 'border-white/12 bg-white/[0.05]' : 'border-slate-900/10 bg-white/75'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate text-sm font-bold">{w.name}</div>
                        <div className={`font-mono text-xs ${mutedText}`}>
                          {w.start} – {w.end}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Switch
                          size="sm"
                          checked={w.enabled}
                          onChange={(val) =>
                            void handleSaveQuietWindows(
                              state.settings.quiet_windows.map((x) =>
                                x.id === w.id ? { ...x, enabled: val } : x,
                              ),
                            )
                          }
                          label=""
                          color={skinCfg.accent}
                        />
                        <button
                          type="button"
                          aria-label="删除时段"
                          onClick={() =>
                            void handleSaveQuietWindows(
                              state.settings.quiet_windows.filter((x) => x.id !== w.id),
                            )
                          }
                          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full border border-rose-400/30 bg-rose-500/12 text-rose-300"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <input
                    value={qwName}
                    onChange={(e) => setQwName(e.target.value)}
                    placeholder="新增时段名（如：午休）"
                    className={`h-9 min-w-[120px] flex-1 rounded-xl border px-3 text-xs outline-none ${inputClass}`}
                  />
                  <input
                    type="time"
                    value={qwStart}
                    onChange={(e) => setQwStart(e.target.value)}
                    className={`h-9 rounded-xl border px-2 font-mono text-xs font-bold outline-none ${inputClass}`}
                  />
                  <span className="text-xs opacity-70">至</span>
                  <input
                    type="time"
                    value={qwEnd}
                    onChange={(e) => setQwEnd(e.target.value)}
                    className={`h-9 rounded-xl border px-2 font-mono text-xs font-bold outline-none ${inputClass}`}
                  />
                  <GlassButton
                    size="sm"
                    material="tinted"
                    className="bg-sky-500 text-white"
                    onClick={() => void handleAddQuietWindow()}
                  >
                    + 添加
                  </GlassButton>
                </div>
              </div>

              {/* 3 Independent System Toggles + Multi-Task Floating Pill Mode */}
              <div className="space-y-2.5 border-t border-current/10 pt-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-bold">开机自启动</div>
                    <div className={`text-xs ${mutedText}`}>电脑开机后自动运行保持专注</div>
                  </div>
                  <Switch
                    size="sm"
                    checked={state.settings.autostart}
                    onChange={(val) =>
                      void apiPost('/api/settings/autostart', { enabled: val }).then(() => {
                        toast.info(val ? '已开启开机自启动' : '已关闭开机自启动')
                        onRefresh()
                      })
                    }
                    label=""
                    color={skinCfg.accent}
                  />
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-bold">提示音效</div>
                    <div className={`text-xs ${mutedText}`}>到点提醒与专注结束时播放轻柔钟声</div>
                  </div>
                  <Switch
                    size="sm"
                    checked={state.settings.sound_enabled}
                    onChange={(val) =>
                      void apiPost('/api/settings/sound', { enabled: val }).then(onRefresh)
                    }
                    label=""
                    color="#10b981"
                  />
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-bold">静默驻留托盘</div>
                    <div className={`text-xs ${mutedText}`}>
                      关闭主窗口时缩入右下角托盘继续后台定时（关闭则直接退出）
                    </div>
                  </div>
                  <Switch
                    size="sm"
                    checked={state.settings.minimize_to_tray}
                    onChange={(val) =>
                      void apiPost('/api/settings/minimize-to-tray', { enabled: val }).then(() => {
                        toast.info(val ? '关窗将缩入托盘后台守护' : '关窗将直接退出程序')
                        onRefresh()
                      })
                    }
                    label=""
                    color="#6366f1"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div>
                    <div className="text-sm font-bold">多任务浮窗模式</div>
                    <div className={`text-xs ${mutedText}`}>
                      同时专注多个任务时，可选独立可拖动浮窗或合并为一个浮窗
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <GlassButton
                      size="sm"
                      material="tinted"
                      className={
                        state.settings.pill_mode === 'separate'
                          ? 'bg-sky-500 text-white'
                          : secondaryGlassClass
                      }
                      onClick={() =>
                        void apiPost('/api/settings/pill-mode', { mode: 'separate' }).then(() => {
                          toast.success('已设为：分散独立浮窗（每个可自由拖动）')
                          onRefresh()
                        })
                      }
                    >
                      分散独立浮窗
                    </GlassButton>
                    <GlassButton
                      size="sm"
                      material="tinted"
                      className={
                        state.settings.pill_mode === 'merged'
                          ? 'bg-sky-500 text-white'
                          : secondaryGlassClass
                      }
                      onClick={() =>
                        void apiPost('/api/settings/pill-mode', { mode: 'merged' }).then(() => {
                          toast.success('已设为：合并为一个浮窗')
                          onRefresh()
                        })
                      }
                    >
                      合并浮窗
                    </GlassButton>
                  </div>
                </div>
              </div>

              {/* GitHub Auto-Updater */}
              <div className="space-y-2 border-t border-current/10 pt-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-bold">软件更新（当前 v{state.version}）</div>
                    <div className={`truncate text-xs ${mutedText}`}>
                      {state.update.status === 'checking'
                        ? '正在连接 GitHub 检查最新版本...'
                        : state.update.status === 'up_to_date'
                          ? '当前已是最新版本'
                          : state.update.status === 'available' && state.update.release
                            ? `发现新版本 v${state.update.release.version}`
                            : state.update.status === 'downloading'
                              ? `正在下载更新... ${state.update.progress_pct}%`
                              : state.update.status === 'ready'
                                ? '新版本已校验通过，可一键替换重启'
                                : state.update.status === 'error'
                                  ? `更新提示：${state.update.error}`
                                  : `更新源：github.com/${state.github_repo}`}
                    </div>
                  </div>

                  {state.update.status === 'available' ? (
                    <GlassButton
                      size="sm"
                      material="tinted"
                      className="bg-sky-500 text-white"
                      icon={<Download />}
                      onClick={() => void apiPost('/api/updater/download').then(onRefresh)}
                    >
                      下载更新
                    </GlassButton>
                  ) : state.update.status === 'ready' ? (
                    <GlassButton
                      size="sm"
                      material="tinted"
                      className="bg-emerald-500 text-white"
                      onClick={() =>
                        void apiPost<{ ok: boolean; error?: string }>('/api/updater/apply').then(
                          (r) => {
                            if (!r.ok && r.error) toast.error(r.error)
                          },
                        )
                      }
                    >
                      立即安装并重启
                    </GlassButton>
                  ) : (
                    <GlassButton
                      size="sm"
                      material="tinted"
                      className="bg-sky-500 text-white"
                      icon={<RefreshCw />}
                      disabled={state.update.status === 'checking'}
                      onClick={() =>
                        void apiPost('/api/updater/check', { silent: false }).then(() => {
                          setTimeout(onRefresh, 900)
                        })
                      }
                    >
                      {state.update.status === 'checking' ? '检查中...' : '检查更新'}
                    </GlassButton>
                  )}
                </div>

                {state.update.status === 'downloading' && (
                  <div className="h-2 w-full overflow-hidden rounded-full bg-current/15">
                    <div
                      className="h-full rounded-full bg-sky-400 transition-all duration-200"
                      style={{ width: `${state.update.progress_pct}%` }}
                    />
                  </div>
                )}
              </div>
            </section>
          </main>
        )}
      </div>

      {/* Skin Picker Modal opened from Settings -> 皮肤设置 */}
      {skinModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
          onClick={() => setSkinModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`no-scrollbar flex max-h-[86vh] w-full max-w-[660px] flex-col gap-3.5 overflow-x-hidden overflow-y-auto rounded-[28px] border p-6 shadow-2xl backdrop-blur-xl ${
              isDark
                ? 'border-white/20 bg-slate-950/90 text-white'
                : 'border-white/90 bg-white/92 text-slate-950'
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 text-lg font-extrabold">
                  <Sparkles className="size-5 text-sky-400" />
                  皮肤设置（实时生效 · 自动保存）
                </div>
                <div className={`mt-0.5 text-xs ${mutedText}`}>
                  亮色 / 深色液态玻璃均支持导入本地图片当背景
                </div>
              </div>
              <GlassButton
                size="sm"
                material="tinted"
                className={secondaryGlassClass}
                onClick={() => setSkinModalOpen(false)}
              >
                完成
              </GlassButton>
            </div>

            <div className="grid gap-2.5">
              {SKIN_ORDER.map((id) => {
                const item = SKINS[id]
                const selected = id === skin
                return (
                  <div
                    key={id}
                    className={`flex flex-col gap-2.5 rounded-2xl border p-3.5 transition-colors ${
                      selected
                        ? 'border-sky-400 bg-sky-500/18'
                        : isDark
                          ? 'border-white/12 bg-white/[0.05]'
                          : 'border-slate-900/10 bg-white/75'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-sm font-bold">
                          <span>{item.name}</span>
                          <span className="rounded-full bg-current/10 px-2 py-0.5 text-[10px] font-bold opacity-85">
                            {item.badge}
                          </span>
                        </div>
                        <div className={`mt-0.5 text-xs ${mutedText}`}>{item.subtitle}</div>
                      </div>
                      <GlassButton
                        size="sm"
                        material="tinted"
                        className={selected ? 'bg-sky-500 text-white' : secondaryGlassClass}
                        onClick={() => void handleSwitchSkin(id)}
                      >
                        {selected ? '使用中' : '切换'}
                      </GlassButton>
                    </div>

                    {id === 'glass-light' && (
                      <div className="flex flex-wrap items-center gap-2 border-t border-current/10 pt-2">
                        <span className={`text-[11px] font-semibold ${mutedText}`}>背景图：</span>
                        <button
                          type="button"
                          onClick={() =>
                            void apiPost('/api/settings/wallpaper-preset', {
                              target: 'light',
                              preset: 'tahoe',
                            }).then(() => void handleSwitchSkin('glass-light'))
                          }
                          className={`cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-bold ${
                            state.settings.glass_light_preset === 'tahoe'
                              ? 'bg-sky-500 text-white'
                              : 'border border-current/15 bg-current/[0.06]'
                          }`}
                        >
                          默认晴空流光
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void apiPost<{ cancelled: boolean }>('/api/settings/pick-wallpaper', {
                              target: 'light',
                            }).then((r) => {
                              if (!r.cancelled) {
                                toast.success('已更换亮色液态玻璃自定义背景图')
                                onRefresh()
                              }
                            })
                          }
                          className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold ${
                            state.settings.glass_light_preset === 'custom' &&
                            state.settings.has_custom_light
                              ? 'bg-sky-500 text-white'
                              : 'border border-current/15 bg-current/[0.06]'
                          }`}
                        >
                          <ImageIcon className="size-3" />
                          {state.settings.has_custom_light ? '更换自定义图片' : '选择本地图片'}
                        </button>
                      </div>
                    )}

                    {id === 'glass-dark' && (
                      <div className="flex flex-wrap items-center gap-2 border-t border-current/10 pt-2">
                        <span className={`text-[11px] font-semibold ${mutedText}`}>背景图：</span>
                        <button
                          type="button"
                          onClick={() =>
                            void apiPost('/api/settings/wallpaper-preset', {
                              target: 'dark',
                              preset: 'aurora',
                            }).then(() => void handleSwitchSkin('glass-dark'))
                          }
                          className={`cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-bold ${
                            state.settings.glass_dark_preset === 'aurora'
                              ? 'bg-sky-500 text-white'
                              : 'border border-current/15 bg-current/[0.06]'
                          }`}
                        >
                          极光山海
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void apiPost('/api/settings/wallpaper-preset', {
                              target: 'dark',
                              preset: 'horizon',
                            }).then(() => void handleSwitchSkin('glass-dark'))
                          }
                          className={`cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-bold ${
                            state.settings.glass_dark_preset === 'horizon'
                              ? 'bg-sky-500 text-white'
                              : 'border border-current/15 bg-current/[0.06]'
                          }`}
                        >
                          星轨深空
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void apiPost<{ cancelled: boolean }>('/api/settings/pick-wallpaper', {
                              target: 'dark',
                            }).then((r) => {
                              if (!r.cancelled) {
                                toast.success('已更换深色液态玻璃自定义背景图')
                                onRefresh()
                              }
                            })
                          }
                          className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold ${
                            state.settings.glass_dark_preset === 'custom' &&
                            state.settings.has_custom_dark
                              ? 'bg-sky-500 text-white'
                              : 'border border-current/15 bg-current/[0.06]'
                          }`}
                        >
                          <ImageIcon className="size-3" />
                          {state.settings.has_custom_dark ? '更换自定义图片' : '选择本地图片'}
                        </button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}

      {/* High-Contrast Skin-Matched Edit Task Modal */}
      {editingTask && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm"
          onClick={() => setEditingTask(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-[460px] rounded-[28px] border p-6 shadow-2xl backdrop-blur-xl ${
              isDark
                ? 'border-white/20 bg-slate-950/90 text-white'
                : 'border-white/90 bg-white/92 text-slate-950'
            }`}
          >
            <h3 className="text-lg font-extrabold">编辑任务</h3>
            <div className="mt-4 space-y-3">
              <div>
                <div className="mb-1 text-xs font-bold opacity-80">任务标题</div>
                <input
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className={`h-10 w-full rounded-xl border px-3 text-sm font-bold outline-none ${inputClass}`}
                />
              </div>
              <div className="flex items-center gap-3">
                <div>
                  <div className="mb-1 text-xs font-bold opacity-80">提醒时间</div>
                  <input
                    type="time"
                    value={editTime}
                    onChange={(e) => setEditTime(e.target.value)}
                    className={`h-10 rounded-xl border px-2.5 font-mono text-sm font-bold outline-none ${inputClass}`}
                  />
                </div>
                <div>
                  <div className="mb-1 text-xs font-bold opacity-80">专注时长</div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={1}
                      max={360}
                      value={editDuration}
                      onChange={(e) => setEditDuration(Number(e.target.value))}
                      className={`h-10 w-20 rounded-xl border text-center font-mono text-sm font-bold outline-none ${inputClass}`}
                    />
                    <span className="text-xs font-semibold opacity-80">分钟</span>
                  </div>
                </div>
              </div>
              <div>
                <div className="mb-1 text-xs font-bold opacity-80">备注</div>
                <input
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  className={`h-10 w-full rounded-xl border px-3 text-sm outline-none ${inputClass}`}
                />
              </div>
            </div>
            <div className="mt-6 grid grid-cols-2 gap-3">
              <GlassButton
                size="md"
                material="tinted"
                className={`w-full ${secondaryGlassClass}`}
                onClick={() => setEditingTask(null)}
              >
                取消
              </GlassButton>
              <GlassButton
                size="md"
                material="tinted"
                className="w-full bg-sky-500 text-white"
                onClick={() => void handleSaveEdit()}
              >
                保存修改
              </GlassButton>
            </div>
          </div>
        </div>
      )}

      {/* 8-direction invisible native Win32 resize edges & corners for frameless window */}
      <div onPointerDown={startEdgeResize('n')} className="fixed inset-x-3 top-0 z-40 h-[5px] cursor-ns-resize" />
      <div onPointerDown={startEdgeResize('s')} className="fixed inset-x-3 bottom-0 z-40 h-[6px] cursor-ns-resize" />
      <div onPointerDown={startEdgeResize('w')} className="fixed inset-y-3 left-0 z-40 w-[6px] cursor-ew-resize" />
      <div onPointerDown={startEdgeResize('e')} className="fixed inset-y-3 right-0 z-40 w-[6px] cursor-ew-resize" />
      <div onPointerDown={startEdgeResize('nw')} className="fixed top-0 left-0 z-50 size-3 cursor-nwse-resize" />
      <div onPointerDown={startEdgeResize('ne')} className="fixed top-0 right-0 z-50 size-3 cursor-nesw-resize" />
      <div onPointerDown={startEdgeResize('sw')} className="fixed bottom-0 left-0 z-50 size-3 cursor-nesw-resize" />
      <div
        title="按住拖动调整窗口大小"
        onPointerDown={startEdgeResize('se')}
        className="fixed right-0 bottom-0 z-50 flex size-5 cursor-nwse-resize items-end justify-end p-1 opacity-30 transition-opacity hover:opacity-85"
      >
        <svg viewBox="0 0 10 10" className="size-2.5" aria-hidden="true">
          <path
            d="M9 1L1 9M9 5L5 9"
            stroke={isDark ? '#ffffff' : '#0f172a'}
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      </div>

      {/* Sleek 1.4s Launch Splash (skin-matched frosted veil; top bar remains draggable; click anywhere to skip) */}
      {splashPhase !== 'done' && (
        <div
          onClick={skipSplash}
          className={`fixed inset-0 z-[60] flex flex-col items-center justify-center backdrop-blur-2xl transition-all duration-350 ease-out select-none ${
            isDark ? 'bg-slate-950/76 text-white' : 'bg-white/78 text-slate-950'
          } ${
            splashPhase === 'fade'
              ? 'pointer-events-none scale-[1.03] opacity-0'
              : 'scale-100 opacity-100'
          }`}
        >
          {/* Keep window draggable even while splash plays */}
          <div
            className="fixed inset-x-3 top-[5px] h-14 cursor-move"
            onPointerDown={(e) => {
              e.stopPropagation()
              startWindowMove(e)
            }}
            onClick={(e) => e.stopPropagation()}
          />

          <div className="relative flex flex-col items-center gap-4">
            <div className="relative flex items-center justify-center">
              <div
                className="kf-splash-halo pointer-events-none absolute -inset-4 rounded-[30px] blur-2xl"
                style={{ background: 'linear-gradient(135deg, #38bdf8, #6366f1)' }}
              />
              <div className="relative flex size-16 items-center justify-center rounded-[22px] bg-gradient-to-br from-sky-400 via-blue-500 to-indigo-600 text-white shadow-2xl">
                <Clock className="size-9" />
              </div>
            </div>

            <div className="flex flex-col items-center gap-1">
              <div className="flex items-center gap-2 text-2xl font-extrabold tracking-tight">
                <span>保持专注</span>
                <span
                  className={`rounded-full px-2.5 py-0.5 font-mono text-xs font-bold ${
                    isDark ? 'bg-sky-500/22 text-sky-300' : 'bg-sky-600/15 text-sky-700'
                  }`}
                >
                  v{state.version}
                </span>
              </div>
              <div className={`text-xs font-semibold tracking-widest ${mutedText}`}>
                专注当下 · 到点必达
              </div>
            </div>

            <div
              className={`mt-1 h-1 w-44 overflow-hidden rounded-full ${
                isDark ? 'bg-white/12' : 'bg-slate-900/10'
              }`}
            >
              <div className="kf-splash-bar h-full w-full rounded-full bg-gradient-to-r from-sky-400 via-blue-500 to-indigo-500" />
            </div>

            <div className={`mt-1 text-[11px] font-medium opacity-55`}>
              点击任意处立即进入
            </div>
          </div>
        </div>
      )}

      <MiniBurstOverlay
        burstSignal={burstSignal}
        originRef={burstOriginRef}
        accentColor={skinCfg.accent}
      />
    </ClickSpark>
  )
}
