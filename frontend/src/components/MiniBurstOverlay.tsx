import { useEffect, useRef } from 'react'

interface Spark {
  x: number
  y: number
  vx: number
  vy: number
  size: number
  alpha: number
  decay: number
  color: string
  tail: number
}

interface MiniBurstOverlayProps {
  burstSignal: number
  originRef: React.MutableRefObject<{ x: number; y: number }>
  accentColor?: string
}

/**
 * Refined, Apple-grade localized particle burst (~180px radius, ~650ms duration).
 * 0% CPU when idle; rAF runs strictly while sparks are alive.
 */
export function MiniBurstOverlay({
  burstSignal,
  originRef,
  accentColor = '#38bdf8',
}: MiniBurstOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const rafRef = useRef(0)

  useEffect(() => {
    if (burstSignal === 0) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const width = window.innerWidth
    const height = window.innerHeight
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.floor(width * dpr)
    canvas.height = Math.floor(height * dpr)
    canvas.style.width = `${width}px`
    canvas.style.height = `${height}px`
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const { x: ox, y: oy } = originRef.current
    const palette = [accentColor, '#a78bfa', '#fde047', '#ffffff', '#67e8f9']
    const sparks: Spark[] = []
    const count = 34

    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.28
      const speed = 3.2 + Math.random() * 5.8
      sparks.push({
        x: ox + Math.cos(angle) * (10 + Math.random() * 14),
        y: oy + Math.sin(angle) * (6 + Math.random() * 10),
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: 1.6 + Math.random() * 2.0,
        alpha: 0.95,
        decay: 0.022 + Math.random() * 0.016,
        color: palette[i % palette.length],
        tail: 2.2 + Math.random() * 1.8,
      })
    }

    let ringRadius = 24
    let ringAlpha = 0.72
    const maxRing = 185

    if (rafRef.current) window.cancelAnimationFrame(rafRef.current)

    const tick = () => {
      ctx.clearRect(0, 0, width, height)

      // Subtle crisp expanding shockwave ring
      if (ringAlpha > 0.015) {
        ringRadius += (maxRing - ringRadius) * 0.14 + 2.2
        ringAlpha *= 0.89
        ctx.beginPath()
        ctx.arc(ox, oy, ringRadius, 0, Math.PI * 2)
        ctx.strokeStyle = `rgba(148, 226, 255, ${ringAlpha.toFixed(3)})`
        ctx.lineWidth = 2.2 * ringAlpha + 0.6
        ctx.stroke()
      }

      let alive = ringAlpha > 0.015

      for (const s of sparks) {
        if (s.alpha <= 0.02) continue
        alive = true
        s.x += s.vx
        s.y += s.vy
        s.vx *= 0.92
        s.vy *= 0.92
        s.vy += 0.04 // delicate gravity falloff
        s.alpha -= s.decay
        if (s.alpha < 0) s.alpha = 0

        ctx.save()
        ctx.globalAlpha = s.alpha
        // Short crisp streak
        ctx.beginPath()
        ctx.moveTo(s.x, s.y)
        ctx.lineTo(s.x - s.vx * s.tail, s.y - s.vy * s.tail)
        ctx.strokeStyle = s.color
        ctx.lineWidth = s.size * 0.85
        ctx.lineCap = 'round'
        ctx.stroke()

        // Bright pinpoint tip
        ctx.beginPath()
        ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2)
        ctx.fillStyle = s.color
        ctx.fill()
        ctx.restore()
      }

      if (alive) {
        rafRef.current = window.requestAnimationFrame(tick)
      } else {
        ctx.clearRect(0, 0, width, height)
        rafRef.current = 0
      }
    }

    rafRef.current = window.requestAnimationFrame(tick)

    return () => {
      if (rafRef.current) {
        window.cancelAnimationFrame(rafRef.current)
        rafRef.current = 0
      }
    }
  }, [burstSignal, originRef, accentColor])

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none fixed inset-0 z-[60] h-full w-full"
    />
  )
}
