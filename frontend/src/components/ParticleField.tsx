import { useEffect, useRef } from 'react'

export interface ChargeState {
  active: boolean
  progress: number // 0..1
  x: number // viewport px
  y: number // viewport px
}

interface Particle {
  x: number
  y: number
  vx: number
  vy: number
  baseX: number
  baseY: number
  size: number
  hue: number
  alpha: number
  orbitSpeed: number
  layer: number // 0 = deep, 1 = mid, 2 = bright foreground
}

interface Shockwave {
  x: number
  y: number
  radius: number
  maxRadius: number
  alpha: number
  color: string
  lineWidth: number
}

interface ParticleFieldProps {
  chargeRef: React.MutableRefObject<ChargeState>
  burstSignal: number
  burstOriginRef: React.MutableRefObject<{ x: number; y: number }>
  focusActive?: boolean
}

export function ParticleField({
  chargeRef,
  burstSignal,
  burstOriginRef,
  focusActive = true,
}: ParticleFieldProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const shockwavesRef = useRef<Shockwave[]>([])
  const burstVelocityRef = useRef<{ x: number; y: number; power: number } | null>(null)

  // Trigger supernova shockwave whenever burstSignal increments
  useEffect(() => {
    if (burstSignal === 0) return
    const { x, y } = burstOriginRef.current
    const maxR = Math.hypot(window.innerWidth, window.innerHeight) * 0.85
    shockwavesRef.current.push(
      { x, y, radius: 18, maxRadius: maxR, alpha: 0.95, color: '120, 235, 255', lineWidth: 5 },
      { x, y, radius: 6, maxRadius: maxR * 0.72, alpha: 0.9, color: '255, 214, 120', lineWidth: 3 },
      { x, y, radius: 34, maxRadius: maxR * 1.05, alpha: 0.65, color: '168, 120, 255', lineWidth: 2 },
    )
    burstVelocityRef.current = { x, y, power: 26 }
  }, [burstSignal, burstOriginRef])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) return

    let width = window.innerWidth
    let height = window.innerHeight
    let dpr = Math.min(window.devicePixelRatio || 1, 2)
    let rafId = 0
    let paused = document.hidden

    const mouse = { x: -9999, y: -9999, down: false, active: false }
    const particles: Particle[] = []

    const initParticles = () => {
      particles.length = 0
      const area = width * height
      // Adaptive particle count (smooth 60fps on laptops & desktops)
      const count = Math.max(180, Math.min(420, Math.floor(area / 3800)))
      for (let i = 0; i < count; i++) {
        const layer = i % 10 === 0 ? 2 : i % 3 === 0 ? 1 : 0
        const x = Math.random() * width
        const y = Math.random() * height
        const huePool = [192, 205, 222, 258, 178] // cyan, sky, indigo, violet, aqua
        const hue = huePool[i % huePool.length] + (Math.random() * 18 - 9)
        particles.push({
          x,
          y,
          vx: (Math.random() - 0.5) * (0.45 + layer * 0.25),
          vy: (Math.random() - 0.5) * (0.45 + layer * 0.25),
          baseX: x,
          baseY: y,
          size: layer === 2 ? 2.4 + Math.random() * 1.5 : layer === 1 ? 1.5 + Math.random() * 1.0 : 0.9 + Math.random() * 0.8,
          hue,
          alpha: layer === 2 ? 0.92 : layer === 1 ? 0.65 : 0.36,
          orbitSpeed: (Math.random() > 0.5 ? 1 : -1) * (0.015 + Math.random() * 0.025),
          layer,
        })
      }
    }

    const resize = () => {
      width = window.innerWidth
      height = window.innerHeight
      dpr = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.floor(width * dpr)
      canvas.height = Math.floor(height * dpr)
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      initParticles()
    }

    resize()

    const onPointerMove = (e: PointerEvent) => {
      mouse.x = e.clientX
      mouse.y = e.clientY
      mouse.active = true
    }

    const onPointerLeave = () => {
      mouse.active = false
      mouse.down = false
    }

    const onPointerDown = (e: PointerEvent) => {
      mouse.x = e.clientX
      mouse.y = e.clientY
      mouse.down = true
      // Gentle interactive ripple on any click in background
      if (!chargeRef.current.active) {
        shockwavesRef.current.push({
          x: e.clientX,
          y: e.clientY,
          radius: 8,
          maxRadius: 210,
          alpha: 0.65,
          color: '72, 212, 255',
          lineWidth: 2,
        })
        // Gentle outward nudge near click
        for (const p of particles) {
          const dx = p.x - e.clientX
          const dy = p.y - e.clientY
          const dist = Math.hypot(dx, dy)
          if (dist > 1 && dist < 190) {
            const f = ((190 - dist) / 190) * 4.8
            p.vx += (dx / dist) * f
            p.vy += (dy / dist) * f
          }
        }
      }
    }

    const onPointerUp = () => {
      mouse.down = false
    }

    const onVisibility = () => {
      paused = document.hidden
      if (!paused && !rafId) {
        rafId = window.requestAnimationFrame(tick)
      }
    }

    window.addEventListener('resize', resize)
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('pointerdown', onPointerDown, { passive: true })
    window.addEventListener('pointerup', onPointerUp, { passive: true })
    window.addEventListener('pointerleave', onPointerLeave)
    document.addEventListener('visibilitychange', onVisibility)

    let time = 0

    const tick = () => {
      if (paused) {
        rafId = 0
        return
      }
      time += 0.016

      const charge = chargeRef.current
      const charging = charge.active && charge.progress > 0.01
      const prog = charge.progress

      // Deep space cosmos backdrop with subtle motion trail while charging
      ctx.fillStyle = charging
        ? `rgba(4, 7, 16, ${0.26 + (1 - prog) * 0.16})`
        : 'rgba(5, 9, 20, 0.34)'
      ctx.fillRect(0, 0, width, height)

      // Ambient nebula glow (shifts hotter & brighter during 3s hold charge)
      const cx = charging ? charge.x : width * 0.25
      const cy = charging ? charge.y : height * 0.42
      const nebulaR = charging ? 220 + prog * 460 : Math.max(width, height) * 0.52
      const nebGrad = ctx.createRadialGradient(cx, cy, 8, cx, cy, nebulaR)
      if (charging) {
        nebGrad.addColorStop(0, `rgba(${Math.round(56 + prog * 199)}, ${Math.round(210 - prog * 30)}, ${Math.round(255 - prog * 110)}, ${0.22 + prog * 0.34})`)
        nebGrad.addColorStop(0.45, `rgba(${Math.round(99 + prog * 80)}, ${Math.round(102 - prog * 20)}, 241, ${0.12 + prog * 0.16})`)
        nebGrad.addColorStop(1, 'rgba(5, 9, 20, 0)')
      } else {
        nebGrad.addColorStop(0, 'rgba(28, 132, 235, 0.12)')
        nebGrad.addColorStop(0.5, 'rgba(108, 66, 224, 0.07)')
        nebGrad.addColorStop(1, 'rgba(5, 9, 20, 0)')
      }
      ctx.fillStyle = nebGrad
      ctx.fillRect(0, 0, width, height)

      // Apply pending supernova radial explosion impulse
      const burst = burstVelocityRef.current
      if (burst) {
        for (const p of particles) {
          const dx = p.x - burst.x
          const dy = p.y - burst.y
          const dist = Math.max(12, Math.hypot(dx, dy))
          const force = (burst.power * (1.1 + p.layer * 0.35)) / Math.pow(dist / 120, 0.42)
          p.vx += (dx / dist) * Math.min(26, force)
          p.vy += (dy / dist) * Math.min(26, force)
        }
        burstVelocityRef.current = null
      }

      // Draw charging gravity singularity rings around hold button
      if (charging) {
        const ringCount = 3
        for (let r = 0; r < ringCount; r++) {
          const phase = ((time * (1.8 + prog * 2.5) + r / ringCount) % 1)
          const rad = (1 - phase) * (260 + prog * 140) + 36
          ctx.beginPath()
          ctx.arc(charge.x, charge.y, rad, 0, Math.PI * 2)
          ctx.strokeStyle = `rgba(${Math.round(80 + prog * 175)}, ${Math.round(220 - prog * 15)}, ${Math.round(255 - prog * 130)}, ${phase * (0.18 + prog * 0.35)})`
          ctx.lineWidth = 1.2 + prog * 1.5
          ctx.stroke()
        }
      }

      // Update & draw particles
      const linkDist = charging ? 105 + prog * 40 : 118
      const activeCursorX = mouse.x
      const activeCursorY = mouse.y

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i]

        if (charging) {
          // Supernova gravity vortex: swirl tangentially + pull strongly inward
          const dx = charge.x - p.x
          const dy = charge.y - p.y
          const dist = Math.max(18, Math.hypot(dx, dy))
          const nx = dx / dist
          const ny = dy / dist
          // Inward gravity pull scales with progress^1.4
          const pull = (0.35 + Math.pow(prog, 1.35) * 2.8) * (0.7 + p.layer * 0.35)
          // Tangential swirl velocity (spiral galaxy vortex!)
          const swirl = (0.55 + prog * 2.2) * (dist < 260 ? 1.45 : 0.7)
          p.vx += nx * pull - ny * swirl
          p.vy += ny * pull + nx * swirl

          // Keep a hot glowing ring radius so particles orbit brightly around the button
          const coreR = 76 - prog * 24
          if (dist < coreR) {
            p.vx -= nx * 2.1
            p.vy -= ny * 2.1
          }
          p.vx *= 0.92
          p.vy *= 0.92
        } else {
          // Gentle cosmic drift
          p.vx += Math.sin(time * 0.6 + i * 0.37) * 0.012
          p.vy += Math.cos(time * 0.5 + i * 0.29) * 0.012

          // Focus mode subtle orbital pull near left timer
          if (focusActive) {
            const ox = width * 0.14
            const oy = height * 0.44
            const odx = ox - p.x
            const ody = oy - p.y
            const od = Math.hypot(odx, ody)
            if (od > 90 && od < 260) {
              p.vx += (-ody / od) * 0.025
              p.vy += (odx / od) * 0.025
            }
          }

          // Interactive cursor magnetic field!
          if (mouse.active) {
            const dx = activeCursorX - p.x
            const dy = activeCursorY - p.y
            const dist = Math.hypot(dx, dy)
            const radius = 195
            if (dist > 4 && dist < radius) {
              const ratio = (radius - dist) / radius
              // Gently swirl & attract toward cursor (like magnetic stardust)
              const nx = dx / dist
              const ny = dy / dist
              p.vx += (nx * 0.34 - ny * 0.28) * ratio * (0.8 + p.layer * 0.4)
              p.vy += (ny * 0.34 + nx * 0.28) * ratio * (0.8 + p.layer * 0.4)
            }
          }

          // Soft velocity damping
          p.vx *= 0.968
          p.vy *= 0.968

          // Clamp max calm speed
          const sp = Math.hypot(p.vx, p.vy)
          if (sp > 7.5) {
            p.vx = (p.vx / sp) * 7.5
            p.vy = (p.vy / sp) * 7.5
          }
        }

        p.x += p.vx
        p.y += p.vy

        // Seamless screen wrap
        if (p.x < -20) p.x = width + 20
        if (p.x > width + 20) p.x = -20
        if (p.y < -20) p.y = height + 20
        if (p.y > height + 20) p.y = -20
      }

      // Draw constellation filaments (only for mid/foreground layers for crisp perf)
      ctx.lineWidth = 0.85
      for (let i = 0; i < particles.length; i++) {
        const a = particles[i]
        if (a.layer === 0) continue

        // Link to cursor for tactile feedback!
        if (mouse.active && !charging) {
          const md = Math.hypot(a.x - activeCursorX, a.y - activeCursorY)
          if (md < 160) {
            const op = (1 - md / 160) * 0.42
            ctx.beginPath()
            ctx.moveTo(a.x, a.y)
            ctx.lineTo(activeCursorX, activeCursorY)
            ctx.strokeStyle = `rgba(96, 224, 255, ${op})`
            ctx.stroke()
          }
        }

        // Link nearby bright particles
        for (let j = i + 1; j < particles.length; j++) {
          const b = particles[j]
          if (b.layer === 0) continue
          const dx = a.x - b.x
          if (Math.abs(dx) > linkDist) continue
          const dy = a.y - b.y
          if (Math.abs(dy) > linkDist) continue
          const d = Math.hypot(dx, dy)
          if (d < linkDist) {
            const op = (1 - d / linkDist) * (charging ? 0.24 + prog * 0.28 : 0.18)
            ctx.beginPath()
            ctx.moveTo(a.x, a.y)
            ctx.lineTo(b.x, b.y)
            ctx.strokeStyle = charging
              ? `rgba(${Math.round(90 + prog * 165)}, ${Math.round(215 - prog * 25)}, ${Math.round(255 - prog * 120)}, ${op})`
              : `rgba(116, 198, 255, ${op})`
            ctx.stroke()
          }
        }
      }

      // Draw glowing particles (with velocity streaks when moving fast!)
      for (const p of particles) {
        const speed = Math.hypot(p.vx, p.vy)
        const hue = charging ? p.hue * (1 - prog * 0.68) + 42 * (prog * 0.68) : p.hue
        const lightness = charging ? 68 + prog * 24 : 68 + p.layer * 8

        if (speed > 2.2) {
          ctx.beginPath()
          ctx.moveTo(p.x, p.y)
          ctx.lineTo(p.x - p.vx * 3.2, p.y - p.vy * 3.2)
          ctx.strokeStyle = `hsla(${hue}, 96%, ${lightness}%, ${Math.min(0.95, p.alpha + 0.2)})`
          ctx.lineWidth = p.size * 0.9
          ctx.stroke()
        }

        ctx.beginPath()
        ctx.arc(p.x, p.y, p.size * (charging ? 1 + prog * 0.45 : 1), 0, Math.PI * 2)
        ctx.fillStyle = `hsla(${hue}, 95%, ${lightness}%, ${p.alpha})`
        ctx.fill()

        if (p.layer === 2) {
          ctx.beginPath()
          ctx.arc(p.x, p.y, p.size * 3.2, 0, Math.PI * 2)
          ctx.fillStyle = `hsla(${hue}, 95%, ${lightness}%, ${0.12 + (charging ? prog * 0.16 : 0)})`
          ctx.fill()
        }
      }

      // Draw expanding shockwaves
      const waves = shockwavesRef.current
      for (let i = waves.length - 1; i >= 0; i--) {
        const w = waves[i]
        w.radius += (w.maxRadius - w.radius) * 0.085 + 6
        w.alpha *= 0.93
        if (w.alpha < 0.02 || w.radius >= w.maxRadius) {
          waves.splice(i, 1)
          continue
        }
        ctx.beginPath()
        ctx.arc(w.x, w.y, w.radius, 0, Math.PI * 2)
        ctx.strokeStyle = `rgba(${w.color}, ${w.alpha})`
        ctx.lineWidth = w.lineWidth * (0.4 + w.alpha * 0.8)
        ctx.stroke()
      }

      // Cursor subtle halo when hovering
      if (mouse.active && !charging) {
        const cg = ctx.createRadialGradient(activeCursorX, activeCursorY, 2, activeCursorX, activeCursorY, 72)
        cg.addColorStop(0, 'rgba(110, 228, 255, 0.22)')
        cg.addColorStop(1, 'rgba(110, 228, 255, 0)')
        ctx.fillStyle = cg
        ctx.beginPath()
        ctx.arc(activeCursorX, activeCursorY, 72, 0, Math.PI * 2)
        ctx.fill()
      }

      rafId = window.requestAnimationFrame(tick)
    }

    rafId = window.requestAnimationFrame(tick)

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId)
      window.removeEventListener('resize', resize)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointerleave', onPointerLeave)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [chargeRef, focusActive])

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none fixed inset-0 z-0 h-full w-full"
    />
  )
}
