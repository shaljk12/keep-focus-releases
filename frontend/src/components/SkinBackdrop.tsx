import { lazy, Suspense } from 'react'
import { computeGlassSurface, type AppSettings } from '@/api'

const Antigravity = lazy(() => import('@/components/react-bits/Antigravity'))
const LiquidEther = lazy(() => import('@/components/react-bits/LiquidEther'))

export function SkinBackdrop({ settings }: { settings: AppSettings }) {
  const skin = settings.skin
  const darkSurface = computeGlassSurface(settings.glass_blur ?? 45, true)
  const lightSurface = computeGlassSurface(settings.glass_blur ?? 45, false)

  if (skin === 'classic') {
    return (
      <div
        className="pointer-events-none fixed inset-0 z-0"
        style={{
          background:
            'radial-gradient(circle at 18% 12%, rgba(99, 102, 241, 0.14), transparent 46%), linear-gradient(160deg, #0b0e18 0%, #101524 55%, #090c14 100%)',
        }}
      />
    )
  }

  if (skin === 'antigravity') {
    return (
      <div className="fixed inset-0 z-0 overflow-hidden bg-[#040712]">
        <Suspense fallback={null}>
          <Antigravity
            count={300}
            magnetRadius={13}
            ringRadius={11}
            waveSpeed={0.55}
            waveAmplitude={1.15}
            particleSize={1.45}
            particleShape="capsule"
            colorMode="conic"
            colors={['#38bdf8', '#818cf8', '#f472b6', '#22d3ee']}
            autoAnimate
            interactive
            clickBurst
            className="h-full w-full"
          />
        </Suspense>
      </div>
    )
  }

  if (skin === 'liquid-ether') {
    return (
      <div className="fixed inset-0 z-0 overflow-hidden bg-[#050611]">
        <Suspense fallback={null}>
          <LiquidEther
            colors={['#38bdf8', '#8b5cf6', '#ec4899', '#2dd4bf']}
            intensity={1.25}
            mouseForce={26}
            cursorSize={125}
            clickBurst
            autoDemo
            autoSpeed={0.5}
            autoIntensity={2.0}
            backgroundColor="#050611"
            className="h-full w-full"
          />
        </Suspense>
      </div>
    )
  }

  if (skin === 'glass-dark') {
    const imgSrc =
      settings.glass_dark_preset === 'custom' && settings.has_custom_dark
        ? `/api/wallpaper/dark?v=${settings.wp_rev}`
        : settings.glass_dark_preset === 'horizon'
          ? '/wallpapers/horizon.jpg'
          : '/wallpapers/aurora.jpg'
    return (
      <div className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#050912]">
        <img
          src={imgSrc}
          alt=""
          decoding="async"
          fetchPriority="high"
          className="h-full w-full scale-[1.03] object-cover object-center"
        />
        <div
          className="absolute inset-0"
          style={{
            background: `radial-gradient(circle at 20% 20%, rgba(45,212,191,0.10), transparent 46%), linear-gradient(180deg, rgba(4,10,20,${darkSurface.backdropDimTop}) 0%, rgba(4,10,20,${darkSurface.backdropDimBot}) 100%)`,
          }}
        />
      </div>
    )
  }

  // glass-light: custom wallpaper or default Apple Tahoe prism
  if (settings.glass_light_preset === 'custom' && settings.has_custom_light) {
    return (
      <div className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#dbeafe]">
        <img
          src={`/api/wallpaper/light?v=${settings.wp_rev}`}
          alt=""
          decoding="async"
          fetchPriority="high"
          className="h-full w-full scale-[1.03] object-cover object-center"
        />
        <div
          className="absolute inset-0"
          style={{ backgroundColor: `rgba(255, 255, 255, ${lightSurface.backdropDimTop})` }}
        />
      </div>
    )
  }

  return (
    <div
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      style={{
        background:
          'linear-gradient(135deg, #0b4fd6 0%, #2596ff 28%, #67e8f9 52%, #a855f7 78%, #f43f5e 100%)',
      }}
    >
      <svg
        viewBox="0 0 1600 960"
        preserveAspectRatio="xMidYMid slice"
        className="h-full w-full"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id="tg1" cx="18%" cy="22%" r="48%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.95" />
            <stop offset="55%" stopColor="#bae6fd" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#0284c7" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="tg2" cx="82%" cy="20%" r="44%">
            <stop offset="0%" stopColor="#f472b6" stopOpacity="0.88" />
            <stop offset="50%" stopColor="#6366f1" stopOpacity="0.58" />
            <stop offset="100%" stopColor="#1e1b4b" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="tg3" cx="56%" cy="84%" r="52%">
            <stop offset="0%" stopColor="#2dd4bf" stopOpacity="0.92" />
            <stop offset="50%" stopColor="#0284c7" stopOpacity="0.6" />
            <stop offset="100%" stopColor="#0f172a" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="ribbon1" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.72" />
            <stop offset="48%" stopColor="#38bdf8" stopOpacity="0.65" />
            <stop offset="100%" stopColor="#818cf8" stopOpacity="0.58" />
          </linearGradient>
          <linearGradient id="ribbon2" x1="1" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#fb7185" stopOpacity="0.62" />
            <stop offset="52%" stopColor="#fbbf24" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#34d399" stopOpacity="0.65" />
          </linearGradient>
        </defs>
        <rect width="1600" height="960" fill="url(#tg1)" />
        <rect width="1600" height="960" fill="url(#tg2)" />
        <rect width="1600" height="960" fill="url(#tg3)" />
        <path
          d="M -120 680 C 260 420, 620 820, 1020 430 C 1280 180, 1520 380, 1740 240 L 1740 520 C 1460 720, 1140 520, 820 790 C 500 1020, 160 740, -120 920 Z"
          fill="url(#ribbon1)"
        />
        <path
          d="M -100 220 C 300 40, 660 360, 1080 150 C 1340 20, 1540 160, 1720 90 L 1720 300 C 1380 420, 1020 260, 680 460 C 360 640, 120 340, -100 440 Z"
          fill="url(#ribbon2)"
        />
      </svg>
    </div>
  )
}
