import { useEffect } from 'react'
import { GripVertical, Pause, Play } from 'lucide-react'
import { apiPost, formatSec, type AppState } from '@/api'

export function PillView({
  state,
  onRefresh,
}: {
  state: AppState
  onRefresh: () => void
}) {
  const params = new URLSearchParams(window.location.search)
  const mode = params.get('mode') === 'separate' ? 'separate' : 'merged'
  const slot = Number(params.get('slot') || 0)

  // Match page background edge-to-edge so Win32 rounded clip has zero stray corners
  useEffect(() => {
    document.documentElement.style.backgroundColor = '#0f172a'
    document.body.style.backgroundColor = '#0f172a'
  }, [])

  const sessions =
    mode === 'separate'
      ? state.sessions[slot]
        ? [state.sessions[slot]]
        : []
      : state.sessions.slice(0, 4)

  // Compact single-row stadium capsule (420 x 44, zero outer black frame)
  if (mode === 'separate') {
    const sess = sessions[0]
    if (!sess) {
      return (
        <div className="pywebview-drag-region flex h-dvh w-screen items-center justify-between overflow-hidden bg-[#0f172a] px-4 text-xs text-white/75">
          <span>暂无专注任务</span>
          <button
            type="button"
            onClick={() => void apiPost('/api/focus/pills-visible', { visible: false }).then(onRefresh)}
            className="inline-flex h-6 cursor-pointer items-center rounded-full border border-white/20 bg-slate-800 px-2.5 text-[11px] font-bold text-white hover:bg-slate-700"
          >
            收起
          </button>
        </div>
      )
    }

    return (
      <div className="flex h-dvh w-screen items-center gap-2 overflow-hidden bg-[#0f172a] px-3.5 text-white">
        <div
          className="pywebview-drag-region flex min-w-0 flex-1 cursor-grab items-center gap-1.5"
          title="按住拖动浮窗位置"
        >
          <GripVertical className="size-3.5 shrink-0 text-white/40" />
          <span
            className={`size-2 shrink-0 rounded-full ${
              sess.paused
                ? 'bg-amber-400'
                : 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
            }`}
          />
          <span className="truncate text-[12.5px] font-bold text-white">{sess.title}</span>
        </div>

        <span className="tabular-nums font-mono text-[14px] font-extrabold text-sky-300">
          {formatSec(sess.remaining_sec)}
        </span>

        <button
          type="button"
          onClick={() =>
            void apiPost('/api/focus/toggle-pause', { task_id: sess.task_id }).then(onRefresh)
          }
          className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-white/20 bg-slate-800 px-2 text-[11px] font-bold text-white hover:bg-slate-700"
        >
          {sess.paused ? <Play className="size-2.5" /> : <Pause className="size-2.5" />}
          {sess.paused ? '继续' : '暂停'}
        </button>

        <button
          type="button"
          onClick={() =>
            void apiPost('/api/focus/finish', { task_id: sess.task_id }).then(onRefresh)
          }
          className="inline-flex h-6 shrink-0 cursor-pointer items-center rounded-full bg-emerald-500 px-2.5 text-[11px] font-bold text-white hover:bg-emerald-400"
        >
          我干完了
        </button>

        <button
          type="button"
          onClick={() =>
            void apiPost('/api/focus/pills-visible', { visible: false }).then(onRefresh)
          }
          className="inline-flex h-6 shrink-0 cursor-pointer items-center rounded-full border border-white/20 bg-slate-800 px-2 text-[11px] font-bold text-white/90 hover:bg-slate-700"
        >
          收起
        </button>
      </div>
    )
  }

  // Merged multi-row compact floating capsule (zero outer fat margin)
  return (
    <div className="flex h-dvh w-screen flex-col justify-center overflow-hidden bg-[#0f172a] px-3 py-1 text-white">
      {sessions.length === 0 ? (
        <div className="pywebview-drag-region flex items-center justify-between text-xs text-white/75">
          <span>当前暂无进行中的专注任务</span>
          <button
            type="button"
            onClick={() => void apiPost('/api/focus/pills-visible', { visible: false }).then(onRefresh)}
            className="inline-flex h-6 cursor-pointer items-center rounded-full border border-white/20 bg-slate-800 px-2.5 text-[11px] font-bold text-white hover:bg-slate-700"
          >
            收起
          </button>
        </div>
      ) : (
        sessions.map((sess, idx) => (
          <div
            key={sess.task_id}
            className="flex h-11 items-center gap-2 border-b border-white/10 last:border-b-0"
          >
            <div
              className="pywebview-drag-region flex min-w-0 flex-1 cursor-grab items-center gap-1.5"
              title="按住拖动浮窗位置"
            >
              <GripVertical className="size-3.5 shrink-0 text-white/40" />
              <span
                className={`size-2 shrink-0 rounded-full ${
                  sess.paused
                    ? 'bg-amber-400'
                    : 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                }`}
              />
              <span className="truncate text-[12.5px] font-bold text-white">{sess.title}</span>
            </div>

            <span className="tabular-nums font-mono text-[14px] font-extrabold text-sky-300">
              {formatSec(sess.remaining_sec)}
            </span>

            <button
              type="button"
              onClick={() =>
                void apiPost('/api/focus/toggle-pause', { task_id: sess.task_id }).then(onRefresh)
              }
              className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-white/20 bg-slate-800 px-2 text-[11px] font-bold text-white hover:bg-slate-700"
            >
              {sess.paused ? <Play className="size-2.5" /> : <Pause className="size-2.5" />}
              {sess.paused ? '继续' : '暂停'}
            </button>

            <button
              type="button"
              onClick={() =>
                void apiPost('/api/focus/finish', { task_id: sess.task_id }).then(onRefresh)
              }
              className="inline-flex h-6 shrink-0 cursor-pointer items-center rounded-full bg-emerald-500 px-2.5 text-[11px] font-bold text-white hover:bg-emerald-400"
            >
              我干完了
            </button>

            {idx === 0 && (
              <button
                type="button"
                onClick={() =>
                  void apiPost('/api/focus/pills-visible', { visible: false }).then(onRefresh)
                }
                className="inline-flex h-6 shrink-0 cursor-pointer items-center rounded-full border border-white/20 bg-slate-800 px-2 text-[11px] font-bold text-white/90 hover:bg-slate-700"
              >
                收起
              </button>
            )}
          </div>
        ))
      )}
    </div>
  )
}
