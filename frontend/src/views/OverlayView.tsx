import { useCallback, useEffect, useRef, useState } from 'react'
import { GlassButton, GlassSlideToConfirm } from '@/components/liquid-glass'
import ClickSpark from '@/components/react-bits/ClickSpark'
import ElectricBorder from '@/components/react-bits/ElectricBorder'
import { MiniBurstOverlay } from '@/components/MiniBurstOverlay'
import { type ChargeState } from '@/components/ParticleField'
import { ParticleHoldButton } from '@/components/ParticleHoldButton'
import { SkinBackdrop } from '@/components/SkinBackdrop'
import { apiPost, computeGlassSurface, formatSec, SKINS, type AppState } from '@/api'

export function OverlayView({
  state,
  onRefresh,
}: {
  state: AppState
  onRefresh: () => void
}) {
  const skin = state.settings.skin
  const skinCfg = SKINS[skin]
  const isDark = skinCfg.theme === 'dark'
  const isReactive = skinCfg.group === 'reactbits'
  const isGlass = skinCfg.group === 'glass'
  const useHold = isReactive || skin === 'classic'
  const glassSurface = computeGlassSurface(state.settings.glass_blur ?? 45, isDark)

  const [snoozeOpen, setSnoozeOpen] = useState(false)
  const [customMin, setCustomMin] = useState(15)
  const [busy, setBusy] = useState(false)

  const chargeRef = useRef<ChargeState>({ active: false, progress: 0, x: 0, y: 0 })
  const burstOriginRef = useRef<{ x: number; y: number }>({ x: 640, y: 400 })
  const [burstSignal, setBurstSignal] = useState(0)

  const ov = state.active_overlay

  // Reset snooze panel whenever overlay task changes
  useEffect(() => {
    setSnoozeOpen(false)
    setBusy(false)
  }, [ov?.task_id])

  // Block Esc/Enter/Space; allow emergency exit Ctrl+Shift+Alt+X
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.altKey && (e.key === 'x' || e.key === 'X')) {
        e.preventDefault()
        void apiPost('/api/overlay/emergency-exit').then(onRefresh)
        return
      }
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
        const tag = (e.target as HTMLElement | null)?.tagName
        if (tag !== 'INPUT') {
          e.preventDefault()
          e.stopPropagation()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onRefresh])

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

  const handleConfirmStart = async () => {
    if (busy) return
    setBusy(true)
    try {
      await apiPost('/api/overlay/start')
      onRefresh()
    } finally {
      setBusy(false)
    }
  }

  const handleSnooze = async (mins: number) => {
    if (busy) return
    setBusy(true)
    try {
      await apiPost('/api/overlay/snooze', { minutes: Math.max(5, mins || 5) })
      setSnoozeOpen(false)
      onRefresh()
    } finally {
      setBusy(false)
    }
  }

  const secondaryGlassClass = isDark ? 'bg-slate-800 text-white' : 'bg-white/88 text-slate-900'
  const mutedText = isDark ? 'text-white/75' : 'text-slate-700'

  if (!ov) {
    return (
      <div className="relative flex h-dvh w-screen items-center justify-center bg-[#040712] text-white/60">
        <SkinBackdrop settings={state.settings} />
      </div>
    )
  }

  const cardInner = (
    <div
      style={isGlass ? glassSurface.overlayStyle : undefined}
      className={`relative z-10 flex w-full max-w-[740px] flex-col items-center gap-6 rounded-[32px] border p-12 text-center shadow-2xl ${
        isReactive
          ? 'border-cyan-300/20 bg-slate-950/65 text-white backdrop-blur-md'
          : isGlass
            ? isDark
              ? 'border-white/22 text-white'
              : 'border-white/80 text-slate-950'
            : isDark
              ? 'border-white/20 bg-slate-950/58 text-white backdrop-blur-xl'
              : 'border-white/80 bg-white/64 text-slate-950 backdrop-blur-xl'
      }`}
    >
      <span
        className={`rounded-full px-5 py-1.5 text-sm font-bold ${
          isDark ? 'bg-sky-500/22 text-sky-300' : 'bg-sky-500/16 text-sky-700'
        }`}
      >
        计划时间已到 · 立刻放下手头杂事
      </span>

      <h1 className="text-4xl font-extrabold leading-snug tracking-tight md:text-5xl">
        {ov.title}
      </h1>

      {ov.note && <p className={`max-w-[580px] text-base leading-relaxed ${mutedText}`}>{ov.note}</p>}

      <div className="flex flex-wrap items-center justify-center gap-3 font-mono text-sm font-semibold">
        <span
          className={`rounded-full border px-4 py-1.5 ${
            isDark
              ? 'border-white/18 bg-white/10 text-white'
              : 'border-slate-900/12 bg-white/75 text-slate-800'
          }`}
        >
          原定时间 {ov.time}
        </span>
        <span
          className={`rounded-full border px-4 py-1.5 ${
            isDark
              ? 'border-white/18 bg-white/10 text-white'
              : 'border-slate-900/12 bg-white/75 text-slate-800'
          }`}
        >
          专注时长 {ov.duration_min} 分钟
        </span>
        <span
          className={`tabular-nums rounded-full border px-4 py-1.5 ${
            isDark
              ? 'border-white/18 bg-white/10 text-white'
              : 'border-slate-900/12 bg-white/75 text-slate-800'
          }`}
        >
          已等待 {formatSec(ov.wait_sec)}
        </span>
      </div>

      <div className="mt-2 w-full max-w-[460px]">
        {useHold ? (
          <ParticleHoldButton
            durationMs={3000}
            idleLabel={isReactive ? '长按 3 秒 · 蓄能马上开始干' : '长按 3 秒 · 马上开始干'}
            chargeRef={chargeRef}
            onSupernova={fireBurst}
            onComplete={handleConfirmStart}
          />
        ) : (
          <GlassSlideToConfirm
            size="lg"
            mirror
            pendingLabel="正在进入心流"
            successLabel="开始专注！"
            fillClassName="bg-sky-500 text-white"
            onConfirm={handleConfirmStart}
          >
            向右滑动 · 马上开始干
          </GlassSlideToConfirm>
        )}
      </div>

      {!snoozeOpen ? (
        <GlassButton
          size="md"
          material="tinted"
          className={secondaryGlassClass}
          onClick={() => setSnoozeOpen(true)}
        >
          稍后提醒
        </GlassButton>
      ) : (
        <div
          className={`mt-1 flex w-full flex-col items-center gap-4 rounded-3xl border px-5 py-5 ${
            isDark ? 'border-white/16 bg-white/[0.07]' : 'border-white/80 bg-white/60'
          }`}
        >
          <div className={`text-sm font-bold ${mutedText}`}>选择稍后多久再次全屏提醒：</div>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            {[5, 10, 15, 30, 60].map((m) => (
              <GlassButton
                key={m}
                size="sm"
                material="tinted"
                className={secondaryGlassClass}
                onClick={() => handleSnooze(m)}
              >
                {m} 分钟
              </GlassButton>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-0.5">
            <span className={`text-xs font-semibold ${mutedText}`}>自定义：</span>
            <input
              type="number"
              min={5}
              max={240}
              value={customMin}
              onChange={(e) => setCustomMin(Number(e.target.value))}
              className={`h-9 w-16 rounded-xl border text-center font-mono text-sm font-bold outline-none ${
                isDark
                  ? 'border-white/20 bg-black/40 text-white'
                  : 'border-slate-300 bg-white text-slate-900'
              }`}
            />
            <span className={`text-xs font-semibold ${mutedText}`}>分钟</span>
            <GlassButton
              size="sm"
              material="tinted"
              className="bg-sky-500 text-white"
              onClick={() => handleSnooze(Math.max(5, customMin || 5))}
            >
              确认推迟
            </GlassButton>
            <GlassButton
              size="sm"
              material="tinted"
              className={secondaryGlassClass}
              onClick={() => setSnoozeOpen(false)}
            >
              返回
            </GlassButton>
          </div>
        </div>
      )}

      <div className={`text-[11px] opacity-50 ${mutedText}`}>
        紧急退出快捷键：Ctrl + Shift + Alt + X
      </div>
    </div>
  )

  return (
    <ClickSpark
      sparkColor={['#38bdf8', '#c084fc', '#fde047']}
      sparkCount={10}
      sparkRadius={22}
      ring
      disabled={!isReactive}
      className="relative flex h-dvh w-screen items-center justify-center overflow-hidden p-6"
    >
      <SkinBackdrop settings={state.settings} />
      <div
        className={`pointer-events-none fixed inset-0 z-[1] ${
          isDark ? 'bg-black/32 backdrop-blur-[4px]' : 'bg-white/12 backdrop-blur-[4px]'
        }`}
      />
      <div className="relative z-10 flex w-full max-w-[740px] items-center justify-center">
        {isReactive ? (
          <ElectricBorder
            color={skinCfg.accent}
            glowColor="#a855f7"
            borderRadius={32}
            speed={1.2}
            chaos={0.14}
            interactive
            className="w-full"
          >
            {cardInner}
          </ElectricBorder>
        ) : (
          cardInner
        )}
      </div>
      <MiniBurstOverlay
        burstSignal={burstSignal}
        originRef={burstOriginRef}
        accentColor={skinCfg.accent}
      />
    </ClickSpark>
  )
}

export function CurtainView({ state }: { state: AppState }) {
  return (
    <div className="relative flex h-dvh w-screen flex-col items-center justify-center overflow-hidden bg-[#040712] text-white">
      <SkinBackdrop settings={state.settings} />
      <div className="pointer-events-none fixed inset-0 z-[1] bg-black/55 backdrop-blur-md" />
      <div className="relative z-10 flex flex-col items-center gap-3 rounded-3xl border border-white/15 bg-slate-950/60 px-10 py-8 text-center backdrop-blur-xl">
        <div className="text-sm font-bold text-sky-300">全屏强提醒已触发</div>
        <div className="text-2xl font-extrabold">
          {state.active_overlay?.title || '请前往主屏幕开始当前任务'}
        </div>
        <div className="text-xs text-white/65">在主屏幕解锁或选择稍后提醒后，副屏将自动解除遮挡</div>
      </div>
    </div>
  )
}
