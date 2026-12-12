export type SkinId =
  | 'classic'
  | 'glass-light'
  | 'liquid-ether'
  | 'antigravity'
  | 'glass-dark'

export interface TaskItem {
  id: string
  date: string
  time: string
  title: string
  duration_min: number
  note: string
  status: 'pending' | 'active' | 'done' | 'incomplete'
  snooze_count: number
  snooze_until: string
  created_at: string
  completed_at: string
  checkin_note: string
  progress_pct: number
  routine_id: string
}

export interface FocusSession {
  task_id: string
  title: string
  note: string
  total_sec: number
  remaining_sec: number
  elapsed_sec: number
  paused: boolean
  is_demo: boolean
  awaiting_closure: boolean
  started_at: string
}

export interface OverlayState {
  task_id: string
  title: string
  note: string
  time: string
  duration_min: number
  is_demo: boolean
  wait_sec: number
}

export interface PromptItem {
  id: string
  kind: 'mid_check' | 'closure'
  task_id: string
  title: string
  note: string
  elapsed_min: number
  remaining_sec: number
  original_duration_min: number
  is_demo: boolean
  recommended_extend_min: number
}

export interface QuietWindow {
  id: string
  name: string
  start: string
  end: string
  enabled: boolean
}

export interface DailyRoutine {
  id: string
  title: string
  time: string
  duration_min: number
  note: string
  repeat: 'daily' | 'weekdays'
  enabled: boolean
}

export interface UpdateState {
  status: 'idle' | 'checking' | 'available' | 'up_to_date' | 'downloading' | 'ready' | 'error'
  current_version: string
  release: {
    version: string
    notes: string
    exe_url: string
    sha256: string
    release_page: string
  } | null
  progress_pct: number
  downloaded_bytes: number
  total_bytes: number
  downloaded_path: string
  error: string
  silent: boolean
}

export interface AppSettings {
  skin: SkinId
  valid_skins: SkinId[]
  sound_enabled: boolean
  autostart: boolean
  minimize_to_tray: boolean
  pill_mode: 'merged' | 'separate'
  glass_dark_preset: 'aurora' | 'horizon' | 'custom'
  glass_light_preset: 'tahoe' | 'custom'
  has_custom_dark: boolean
  has_custom_light: boolean
  glass_blur: number
  wp_rev: number
  quiet_windows: QuietWindow[]
}

export interface AppState {
  app_name: string
  version: string
  is_frozen: boolean
  github_repo: string
  now_iso: string
  today: string
  date: string
  tasks: TaskItem[]
  stats: { done: number; total: number }
  sessions: FocusSession[]
  pills_visible: boolean
  active_overlay: OverlayState | null
  current_prompt: PromptItem | null
  prompt_count: number
  global_paused: boolean
  active_quiet: {
    id: string
    name: string
    start: string
    end: string
    display_range: string
  } | null
  quiet_overridden: boolean
  routines: DailyRoutine[]
  settings: AppSettings
  update: UpdateState
}

export interface ParsedTaskItem {
  title: string
  note: string
  suggested_start: string
  suggested_end: string
  source_date: string
}

export const SKINS: Record<
  SkinId,
  {
    name: string
    badge: string
    subtitle: string
    theme: 'dark' | 'light'
    accent: string
    cardTint: number
    group: 'reactbits' | 'glass' | 'classic'
  }
> = {
  classic: {
    name: '经典默认（深空暗夜）',
    badge: '零负担',
    subtitle: '稳重纯色深空暗夜主题 · 极低资源占用，专注干活不抢眼',
    theme: 'dark',
    accent: '#6366f1',
    cardTint: 0.6,
    group: 'classic',
  },
  'glass-light': {
    name: '亮色液态玻璃（晴空流光）',
    badge: '可自定义壁纸',
    subtitle: '苹果亮色水晶折射 + 右滑开工 · 默认晴空棱镜，支持自选背景图',
    theme: 'light',
    accent: '#007aff',
    cardTint: 0.56,
    group: 'glass',
  },
  'liquid-ether': {
    name: '流体以太光波',
    badge: '流体交互',
    subtitle: 'GPU 流体力学等离子光波 · 鼠标拉出丝绸旋涡 + 长按 3 秒微星火爆发',
    theme: 'dark',
    accent: '#c084fc',
    cardTint: 0.34,
    group: 'reactbits',
  },
  antigravity: {
    name: '反重力 3D 粒子环',
    badge: '粒子交互',
    subtitle: '3D WebGL 磁流体粒子群 · 鼠标聚成立体光环 + 长按 3 秒微星火爆发',
    theme: 'dark',
    accent: '#38bdf8',
    cardTint: 0.34,
    group: 'reactbits',
  },
  'glass-dark': {
    name: '深色液态玻璃（极光 / 深空）',
    badge: '可自定义壁纸',
    subtitle: '苹果深色通透折射 + 右滑开工 · 内置极光山海/星轨深空，支持自选背景图',
    theme: 'dark',
    accent: '#0ea5e9',
    cardTint: 0.42,
    group: 'glass',
  },
}

export const SKIN_ORDER: SkinId[] = [
  'classic',
  'glass-light',
  'liquid-ether',
  'antigravity',
  'glass-dark',
]

export function computeGlassSurface(blurPct: number, isDark: boolean) {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(blurPct) ? blurPct : 45))
  const t = clamped / 100
  const cardBlurPx = Math.round(t * 14)
  const cardTint = Number((isDark ? 0.08 + t * 0.56 : 0.1 + t * 0.68).toFixed(2))
  const panelBlurPx = Math.round(t * 22)
  const panelBgAlpha = Number((isDark ? 0.14 + t * 0.5 : 0.16 + t * 0.6).toFixed(2))
  const overlayBlurPx = Math.round(t * 24)
  const overlayBgAlpha = Number((isDark ? 0.24 + t * 0.48 : 0.28 + t * 0.52).toFixed(2))
  const backdropDimTop = Number((isDark ? 0.06 + t * 0.3 : 0.02 + t * 0.14).toFixed(2))
  const backdropDimBot = Number((isDark ? 0.1 + t * 0.44 : 0.04 + t * 0.2).toFixed(2))
  return {
    pct: Math.round(clamped),
    cardBlurPx,
    cardTint,
    panelBlurPx,
    panelBgAlpha,
    overlayBlurPx,
    overlayBgAlpha,
    backdropDimTop,
    backdropDimBot,
    panelStyle: {
      backdropFilter: `blur(${panelBlurPx}px)`,
      WebkitBackdropFilter: `blur(${panelBlurPx}px)`,
      backgroundColor: isDark
        ? `rgba(6, 11, 24, ${panelBgAlpha})`
        : `rgba(255, 255, 255, ${panelBgAlpha})`,
    },
    overlayStyle: {
      backdropFilter: `blur(${overlayBlurPx}px)`,
      WebkitBackdropFilter: `blur(${overlayBlurPx}px)`,
      backgroundColor: isDark
        ? `rgba(6, 11, 24, ${overlayBgAlpha})`
        : `rgba(255, 255, 255, ${overlayBgAlpha})`,
    },
  }
}

export function formatSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const mm = String(Math.floor(s / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

export function addMinutesToHM(hm: string, addMin: number): string {
  const parts = hm.split(':')
  const h = Number(parts[0]) || 9
  const m = Number(parts[1]) || 0
  const total = (h * 60 + m + addMin + 1440) % 1440
  const nh = String(Math.floor(total / 60)).padStart(2, '0')
  const nm = String(total % 60).padStart(2, '0')
  return `${nh}:${nm}`
}

export function shiftDateStr(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(y, (m || 1) - 1, (d || 1) + deltaDays)
  const yy = dt.getFullYear()
  const mm = String(dt.getMonth() + 1).padStart(2, '0')
  const dd = String(dt.getDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

export function formatChineseDate(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  if (!y || !m || !d) return dateStr
  const dt = new Date(y, m - 1, d)
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  return `${m}月${d}日 ${weekdays[dt.getDay()]}`
}

export async function fetchState(dateStr?: string): Promise<AppState> {
  const q = dateStr ? `?date=${encodeURIComponent(dateStr)}` : ''
  const res = await fetch(`/api/state${q}`, { cache: 'no-store' })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export async function apiPost<T = Record<string, unknown>>(
  path: string,
  body: Record<string, unknown> = {},
): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `HTTP ${res.status}`)
  }
  return data as T
}
