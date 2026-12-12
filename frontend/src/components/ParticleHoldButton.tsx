import { useCallback, useEffect, useRef, useState } from 'react'
import { Flame, Sparkles } from 'lucide-react'
import type { ChargeState } from './ParticleField'

interface ParticleHoldButtonProps {
  durationMs?: number
  idleLabel?: string
  chargeRef: React.MutableRefObject<ChargeState>
  onSupernova: (origin: { x: number; y: number }) => void
  onComplete: () => void
  compact?: boolean
}

export function ParticleHoldButton({
  durationMs = 3000,
  idleLabel = '长按 3 秒 · 蓄能马上开始干',
  chargeRef,
  onSupernova,
  onComplete,
  compact = false,
}: ParticleHoldButtonProps) {
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const [progress, setProgress] = useState(0)
  const [holding, setHolding] = useState(false)
  const [ignited, setIgnited] = useState(false)

  const holdingRef = useRef(false)
  const progressRef = useRef(0)
  const lastTsRef = useRef(0)
  const rafRef = useRef(0)
  const firedRef = useRef(false)

  const getOrigin = useCallback(() => {
    const el = btnRef.current
    if (!el) return { x: window.innerWidth / 2, y: window.innerHeight / 2 }
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  }, [])

  const stopLoop = useCallback(() => {
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
    }
  }, [])

  const step = useCallback(
    (ts: number) => {
      if (!lastTsRef.current) lastTsRef.current = ts
      const dt = Math.min(64, ts - lastTsRef.current)
      lastTsRef.current = ts

      const origin = getOrigin()

      if (holdingRef.current && !firedRef.current) {
        progressRef.current = Math.min(1, progressRef.current + dt / durationMs)
        setProgress(progressRef.current)
        chargeRef.current = {
          active: true,
          progress: progressRef.current,
          x: origin.x,
          y: origin.y,
        }

        if (progressRef.current >= 1) {
          firedRef.current = true
          holdingRef.current = false
          setHolding(false)
          setIgnited(true)
          chargeRef.current = { active: false, progress: 0, x: origin.x, y: origin.y }
          onSupernova(origin)
          stopLoop()
          window.setTimeout(() => {
            onComplete()
            // Reset cleanly in case button stays mounted (e.g. inline preview)
            window.setTimeout(() => {
              firedRef.current = false
              progressRef.current = 0
              setProgress(0)
              setIgnited(false)
            }, 350)
          }, 520)
          return
        }

        rafRef.current = window.requestAnimationFrame(step)
      } else if (!firedRef.current && progressRef.current > 0) {
        // Smooth decay when released early
        progressRef.current = Math.max(0, progressRef.current - dt / 420)
        setProgress(progressRef.current)
        chargeRef.current = {
          active: progressRef.current > 0.01,
          progress: progressRef.current,
          x: origin.x,
          y: origin.y,
        }
        if (progressRef.current > 0) {
          rafRef.current = window.requestAnimationFrame(step)
        } else {
          chargeRef.current = { active: false, progress: 0, x: origin.x, y: origin.y }
          stopLoop()
        }
      } else {
        stopLoop()
      }
    },
    [chargeRef, durationMs, getOrigin, onComplete, onSupernova, stopLoop],
  )

  useEffect(() => {
    return () => {
      stopLoop()
      chargeRef.current = { active: false, progress: 0, x: 0, y: 0 }
    }
  }, [chargeRef, stopLoop])

  const startHold = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (firedRef.current) return
    e.currentTarget.setPointerCapture(e.pointerId)
    holdingRef.current = true
    setHolding(true)
    lastTsRef.current = 0
    if (!rafRef.current) {
      rafRef.current = window.requestAnimationFrame(step)
    }
  }

  const endHold = () => {
    if (!holdingRef.current) return
    holdingRef.current = false
    setHolding(false)
    lastTsRef.current = 0
    if (!rafRef.current && progressRef.current > 0) {
      rafRef.current = window.requestAnimationFrame(step)
    }
  }

  const remainSec = Math.max(0, (durationMs * (1 - progress)) / 1000).toFixed(1)
  // Subtle micro-vibration as reactor charge exceeds 45%
  const shakeAmp = holding && progress > 0.45 ? (progress - 0.45) * 4.2 : 0
  const shakeX = shakeAmp ? Math.sin(progress * 190) * shakeAmp : 0
  const shakeY = shakeAmp ? Math.cos(progress * 230) * shakeAmp * 0.7 : 0
  const scale = ignited ? 1.06 : holding ? 0.985 + progress * 0.045 : 1

  const label = ignited
    ? '超新星引爆 · 立即进入心流！'
    : holding
      ? progress > 0.72
        ? `引力坍缩中 · 即将引爆 (${remainSec}s)`
        : `星海聚能中 · 继续按住 (${remainSec}s)`
      : idleLabel

  return (
    <button
      ref={btnRef}
      type="button"
      onPointerDown={startHold}
      onPointerUp={endHold}
      onPointerCancel={endHold}
      className={`group relative w-full cursor-pointer overflow-hidden rounded-full border text-white select-none outline-none transition-shadow duration-200 ${
        compact ? 'h-12 px-5 text-sm' : 'h-16 px-7 text-base'
      }`}
      style={{
        transform: `translate3d(${shakeX.toFixed(1)}px, ${shakeY.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`,
        borderColor: ignited
          ? 'rgba(253, 224, 71, 0.95)'
          : holding
            ? `rgba(${Math.round(80 + progress * 175)}, ${Math.round(220 - progress * 20)}, ${Math.round(255 - progress * 120)}, 0.85)`
            : 'rgba(96, 210, 255, 0.48)',
        background: 'rgba(8, 15, 32, 0.72)',
        boxShadow: ignited
          ? '0 0 44px rgba(253, 224, 71, 0.78), 0 0 88px rgba(56, 189, 248, 0.55)'
          : holding
            ? `0 0 ${Math.round(20 + progress * 42)}px rgba(${Math.round(56 + progress * 190)}, ${Math.round(189 - progress * 10)}, ${Math.round(248 - progress * 130)}, ${0.35 + progress * 0.5}), inset 0 1px 2px rgba(255,255,255,0.4)`
            : '0 10px 28px rgba(14, 165, 233, 0.28), inset 0 1px 1px rgba(255,255,255,0.28)',
      }}
    >
      {/* Energy plasma charge bar */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 rounded-full"
        style={{
          width: `${Math.round(progress * 1000) / 10}%`,
          background:
            progress > 0.72
              ? 'linear-gradient(90deg, #06b6d4 0%, #6366f1 42%, #f59e0b 78%, #fef08a 100%)'
              : 'linear-gradient(90deg, #0284c7 0%, #38bdf8 55%, #818cf8 100%)',
          boxShadow: '0 0 24px rgba(125, 211, 252, 0.85)',
        }}
      />

      {/* Luminous traveling core glare */}
      {holding && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 w-16 -translate-x-1/2 blur-md"
          style={{
            left: `${Math.round(progress * 1000) / 10}%`,
            background: 'radial-gradient(circle, rgba(255,255,255,0.95) 0%, transparent 72%)',
          }}
        />
      )}

      {/* Label content */}
      <span className="relative z-10 flex items-center justify-center gap-2 font-extrabold tracking-wide drop-shadow-[0_1px_4px_rgba(0,0,0,0.65)]">
        {ignited ? (
          <Sparkles className="size-5 text-amber-200" />
        ) : (
          <Flame
            className={`size-4 transition-transform ${
              holding ? 'scale-125 text-amber-200' : 'text-sky-300'
            }`}
          />
        )}
        <span className="tabular-nums">{label}</span>
      </span>
    </button>
  )
}
