import { useEffect, useState } from 'react'
import { GlassButton } from '@/components/liquid-glass'
import { apiPost, formatSec, SKINS, type AppState } from '@/api'

type ClosureMode = 'root' | 'extend' | 'reschedule'

export function PromptView({
  state,
  onRefresh,
}: {
  state: AppState
  onRefresh: () => void
}) {
  const prompt = state.current_prompt
  const skinCfg = SKINS[state.settings.skin]
  const isDark = skinCfg.theme === 'dark'

  const [note, setNote] = useState('')
  const [mode, setMode] = useState<ClosureMode>('root')
  const [customExtend, setCustomExtend] = useState(10)
  const [customTime, setCustomTime] = useState('17:00')

  // Sync html/body background color to match card fill 100% — eliminates black corner triangles completely
  useEffect(() => {
    const bg = isDark ? '#091021' : '#f8fafc'
    document.documentElement.style.backgroundColor = bg
    document.body.style.backgroundColor = bg
  }, [isDark])

  const cardShellClass = isDark
    ? 'bg-[#091021] text-white'
    : 'bg-[#f8fafc] text-slate-950'
  const mutedText = isDark ? 'text-white/70' : 'text-slate-600'
  const inputClass = isDark
    ? 'border-white/15 bg-black/40 text-white placeholder:text-white/40 focus:border-sky-400'
    : 'border-slate-300 bg-white text-slate-950 placeholder:text-slate-400 focus:border-sky-500'
  const subPanelClass = isDark
    ? 'border-white/12 bg-white/[0.04]'
    : 'border-slate-200 bg-slate-100/80'
  const secondaryBtnClass = isDark ? 'bg-slate-800 text-white' : 'bg-slate-200 text-slate-900'

  if (!prompt) {
    return (
      <div
        className={`flex h-dvh w-screen items-center justify-center text-sm ${cardShellClass}`}
      >
        当前没有待确认的专注提醒
      </div>
    )
  }

  // Mid-focus direct anti-distraction reminder (frameless Win32-clipped rounded card, zero black corners)
  if (prompt.kind === 'mid_check') {
    return (
      <div
        className={`relative flex h-dvh w-screen flex-col justify-between overflow-hidden p-7 ${cardShellClass}`}
      >
        <div className="pywebview-drag-region flex cursor-move items-center justify-between gap-2 select-none">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${
              isDark ? 'bg-sky-500/20 text-sky-300' : 'bg-sky-500/15 text-sky-700'
            }`}
          >
            保持专注 · 别走神
          </span>
          <span className={`text-[11px] font-medium ${mutedText}`}>按住顶部可拖动</span>
        </div>

        <div className="my-2 flex flex-col gap-2">
          <h1 className="truncate text-2xl font-extrabold leading-snug">
            当前正在做：{prompt.title}
          </h1>
          <p className={`text-sm ${mutedText}`}>
            已专注约 {prompt.elapsed_min} 分钟 · 本轮还剩{' '}
            <span className={`font-mono font-bold ${isDark ? 'text-sky-300' : 'text-sky-600'}`}>
              {formatSec(prompt.remaining_sec)}
            </span>
            ，收收心继续干！
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <GlassButton
            size="lg"
            material="tinted"
            className="w-full bg-emerald-500 text-white"
            onClick={async () => {
              await apiPost('/api/focus/finish', { task_id: prompt.task_id })
              onRefresh()
            }}
          >
            我已经干完了
          </GlassButton>
          <GlassButton
            size="lg"
            material="tinted"
            className="w-full bg-sky-500 text-white"
            onClick={async () => {
              await apiPost('/api/focus/dismiss-mid-check', { prompt_id: prompt.id })
              onRefresh()
            }}
          >
            收到，继续保持专注
          </GlassButton>
        </div>
      </div>
    )
  }

  // End-of-task closure dialog (frameless Win32-clipped rounded card, zero black corners)
  const recMin = Math.max(5, prompt.recommended_extend_min || 10)

  return (
    <div
      className={`no-scrollbar relative flex h-dvh w-screen flex-col justify-between gap-3.5 overflow-x-hidden overflow-y-auto p-7 ${cardShellClass}`}
    >
      <div className="pywebview-drag-region flex cursor-move flex-col gap-1.5 select-none">
        <div className="flex items-center justify-between gap-2">
          <span
            className={`inline-flex items-center rounded-full px-3 py-0.5 text-xs font-bold ${
              isDark ? 'bg-sky-500/20 text-sky-300' : 'bg-sky-500/15 text-sky-700'
            }`}
          >
            时间到 · 这件事干完了吗？
          </span>
          <span className={`text-[11px] font-medium ${mutedText}`}>按住顶部可拖动</span>
        </div>
        <h1 className="truncate text-2xl font-extrabold leading-snug">{prompt.title}</h1>
        <p className={`text-xs ${mutedText}`}>
          原定 {prompt.original_duration_min} 分钟 · 已累计专注约 {prompt.elapsed_min} 分钟
        </p>
      </div>

      <input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="可选：记一句当前进度或收尾备注（不填也能直接选下面操作）"
        className={`h-10 w-full shrink-0 rounded-xl border px-3.5 text-sm outline-none ${inputClass}`}
      />

      {mode === 'root' && (
        <div className="flex flex-col gap-2.5">
          <GlassButton
            size="lg"
            material="tinted"
            className="w-full bg-emerald-500 text-white"
            onClick={async () => {
              await apiPost('/api/focus/finish', { task_id: prompt.task_id, note })
              setNote('')
              onRefresh()
            }}
          >
            我已经干完了（标记完成）
          </GlassButton>

          <GlassButton
            size="lg"
            material="tinted"
            className="w-full bg-sky-500 text-white"
            onClick={() => {
              setCustomExtend(recMin)
              setMode('extend')
            }}
          >
            还没完，继续接着干（推荐再干 {recMin} 分钟）
          </GlassButton>

          <GlassButton
            size="md"
            material="tinted"
            className={`w-full ${secondaryBtnClass}`}
            onClick={() => setMode('reschedule')}
          >
            先暂停，晚点再全屏提醒我收尾
          </GlassButton>

          <div className="flex justify-end pt-1">
            <GlassButton
              size="sm"
              material="tinted"
              className={secondaryBtnClass}
              onClick={async () => {
                await apiPost('/api/focus/abandon', { task_id: prompt.task_id, note })
                setNote('')
                onRefresh()
              }}
            >
              今天先不做了（标记为未完成）
            </GlassButton>
          </div>
        </div>
      )}

      {mode === 'extend' && (
        <div className={`flex flex-col gap-3 rounded-2xl border p-4 ${subPanelClass}`}>
          <div className={`text-xs font-semibold ${mutedText}`}>
            趁着思路还在，点一个续干时长立刻接着冲刺：
          </div>

          <GlassButton
            size="lg"
            material="tinted"
            className="w-full bg-sky-500 text-white"
            onClick={async () => {
              await apiPost('/api/focus/extend', {
                task_id: prompt.task_id,
                extra_min: recMin,
                note,
              })
              setMode('root')
              onRefresh()
            }}
          >
            推荐：继续再专注 {recMin} 分钟
          </GlassButton>

          <div className="grid grid-cols-4 gap-2">
            {[5, 10, 15, 25].map((m) => (
              <GlassButton
                key={m}
                size="sm"
                material="tinted"
                className={`w-full ${secondaryBtnClass}`}
                onClick={async () => {
                  await apiPost('/api/focus/extend', {
                    task_id: prompt.task_id,
                    extra_min: m,
                    note,
                  })
                  setMode('root')
                  onRefresh()
                }}
              >
                再干 {m} 分钟
              </GlassButton>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <GlassButton
              size="sm"
              material="tinted"
              className={secondaryBtnClass}
              onClick={() => setMode('root')}
            >
              返回上一步
            </GlassButton>
            <div className="flex items-center gap-2">
              <span className={`text-xs ${mutedText}`}>自定义：</span>
              <input
                type="number"
                min={5}
                max={240}
                value={customExtend}
                onChange={(e) => setCustomExtend(Number(e.target.value))}
                className={`h-9 w-16 rounded-xl border text-center font-mono text-sm font-bold outline-none ${inputClass}`}
              />
              <span className={`text-xs ${mutedText}`}>分钟</span>
              <GlassButton
                size="sm"
                material="tinted"
                className="bg-emerald-500 text-white"
                onClick={async () => {
                  await apiPost('/api/focus/extend', {
                    task_id: prompt.task_id,
                    extra_min: Math.max(5, customExtend || 5),
                    note,
                  })
                  setMode('root')
                  onRefresh()
                }}
              >
                按自定义续干
              </GlassButton>
            </div>
          </div>
        </div>
      )}

      {mode === 'reschedule' && (
        <div className={`flex flex-col gap-3 rounded-2xl border p-4 ${subPanelClass}`}>
          <div className={`text-xs font-semibold ${mutedText}`}>
            先切去做别的事，选一个时间稍后再全屏提醒你收尾：
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {[
              { m: 5, label: '5 分钟后' },
              { m: 15, label: '15 分钟后' },
              { m: 30, label: '30 分钟后（推荐）' },
              { m: 60, label: '60 分钟后' },
            ].map((opt) => (
              <GlassButton
                key={opt.m}
                size="sm"
                material="tinted"
                className={opt.m === 30 ? 'w-full bg-sky-500 text-white' : `w-full ${secondaryBtnClass}`}
                onClick={async () => {
                  await apiPost('/api/focus/reschedule', {
                    task_id: prompt.task_id,
                    delay_min: opt.m,
                    note,
                  })
                  setMode('root')
                  onRefresh()
                }}
              >
                {opt.label}
              </GlassButton>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <GlassButton
              size="sm"
              material="tinted"
              className={secondaryBtnClass}
              onClick={() => setMode('root')}
            >
              返回上一步
            </GlassButton>
            <div className="flex items-center gap-2">
              <span className={`text-xs ${mutedText}`}>指定时间：</span>
              <input
                type="time"
                value={customTime}
                onChange={(e) => setCustomTime(e.target.value)}
                className={`h-9 rounded-xl border px-2.5 font-mono text-sm font-bold outline-none ${inputClass}`}
              />
              <GlassButton
                size="sm"
                material="tinted"
                className="bg-emerald-500 text-white"
                onClick={async () => {
                  await apiPost('/api/focus/reschedule', {
                    task_id: prompt.task_id,
                    target_hm: customTime,
                    note,
                  })
                  setMode('root')
                  onRefresh()
                }}
              >
                按指定时间提醒
              </GlassButton>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
