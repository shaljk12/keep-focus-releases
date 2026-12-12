from __future__ import annotations

import json
import mimetypes
import shutil
import threading
import time
import urllib.parse
import uuid
from collections import deque
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable, Deque, Dict, List, Optional, Set

from routine_store import DailyRoutine, RoutineStore
from settings_store import (
    DEFAULT_SKIN,
    VALID_SKINS,
    QuietWindow,
    SettingsStore,
    get_autostart_enabled,
    set_autostart_enabled,
)
from sound_alert import SoundPlayer
from storage import DATA_DIR, IS_FROZEN, WEB_DIST_DIR, TaskItem, TaskStore
from text_parser import parse_task_text, read_document_text
from updater import (
    ReleaseInfo,
    download_update_exe,
    fetch_latest_release,
    is_newer_version,
    launch_self_replace_and_restart,
)
from version import APP_NAME, APP_VERSION, GITHUB_REPO


@dataclass
class FocusSession:
    task_id: str
    title: str
    note: str
    total_sec: int
    remaining_sec: int
    elapsed_sec: int
    paused: bool
    is_demo: bool
    check_interval_sec: int
    next_check_elapsed_sec: int
    awaiting_closure: bool = False
    started_at: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class PromptItem:
    id: str
    kind: str  # "mid_check" | "closure"
    task_id: str
    title: str
    note: str
    elapsed_min: int
    remaining_sec: int
    original_duration_min: int
    is_demo: bool
    recommended_extend_min: int = 10

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


class KeepFocusEngine:
    """
    Thread-safe pure-Python core for 保持专注 v2.0.0.
    Manages tasks, routines, quiet windows, scheduler, concurrent focus sessions,
    overlay alarm queue, mid-check/closure prompts, and GitHub auto-updater.
    """

    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.store = TaskStore()
        self.settings = SettingsStore()
        self.routine_store = RoutineStore()
        self.routine_store.sync_to_store(self.store)
        self.sound = SoundPlayer()

        self.global_paused: bool = False
        self.pills_visible: bool = True
        self._triggered_keys: Set[tuple[str, str]] = set()
        self._alarm_queue: Deque[tuple[str, bool]] = deque()
        self._last_date_str: str = datetime.now().strftime("%Y-%m-%d")

        self.active_overlay: Optional[Dict[str, Any]] = None
        self.sessions: Dict[str, FocusSession] = {}
        self.prompts: List[PromptItem] = []

        # Updater state
        self.update_state: Dict[str, Any] = {
            "status": "idle",  # idle | checking | available | up_to_date | downloading | ready | error
            "current_version": APP_VERSION,
            "release": None,
            "progress_pct": 0,
            "downloaded_bytes": 0,
            "total_bytes": 0,
            "downloaded_path": "",
            "error": "",
            "silent": True,
        }
        self._download_cancel = False

        # Desktop window callbacks (wired by app_v2.py)
        self.on_show_main: Optional[Callable[[], None]] = None
        self.on_minimize_main: Optional[Callable[[], None]] = None
        self.on_toggle_maximize_main: Optional[Callable[[], bool]] = None
        self.on_close_main: Optional[Callable[[], None]] = None
        self.on_resize_main: Optional[Callable[[int, int], None]] = None
        self.on_begin_resize_main: Optional[Callable[[str], None]] = None
        self.on_begin_move_main: Optional[Callable[[], None]] = None
        self.on_overlay_state: Optional[Callable[[Optional[Dict[str, Any]]], None]] = None
        self.on_pills_state: Optional[Callable[[bool, int, str], None]] = None
        self.on_prompt_state: Optional[Callable[[Optional[Dict[str, Any]]], None]] = None
        self.on_pick_document: Optional[Callable[[], Optional[str]]] = None
        self.on_pick_image: Optional[Callable[[], Optional[str]]] = None
        self.on_quit_app: Optional[Callable[[], None]] = None
        self.on_tray_refresh: Optional[Callable[[], None]] = None
        self._wp_rev: int = int(time.time())

        self._stop_event = threading.Event()
        self._ticker = threading.Thread(target=self._tick_loop, name="KeepFocusTicker", daemon=True)
        self._ticker.start()

        # Quiet update check 5s after launch
        threading.Timer(5.0, lambda: self.check_updates(silent=True)).start()

    def stop(self) -> None:
        self._stop_event.set()
        self.sound.stop()

    def _play_sound(self, kind: str) -> None:
        if not self.settings.sound_enabled:
            return
        if kind == "alarm":
            self.sound.play_alarm()
        elif kind == "done":
            self.sound.play_done()
        elif kind == "ping":
            self.sound.play_ping()

    # ── Background 1-second ticker ────────────────────────────────────────────
    def _tick_loop(self) -> None:
        while not self._stop_event.wait(1.0):
            try:
                self._tick_once()
            except Exception:
                pass

    def _tick_once(self) -> None:
        overlay_to_notify: Optional[Dict[str, Any]] = None
        overlay_changed = False
        prompt_to_notify: Optional[Dict[str, Any]] = None
        prompt_changed = False
        pills_changed = False
        pills_count = 0
        play_alarm = False
        play_ping = False
        play_done = False

        with self.lock:
            now = datetime.now()
            today_str = now.strftime("%Y-%m-%d")

            # 1. Midnight rollover -> sync daily routines
            if today_str != self._last_date_str:
                self._last_date_str = today_str
                self.routine_store.sync_to_store(self.store)

            # 2. Tick overlay wait counter
            if self.active_overlay is not None:
                self.active_overlay["wait_sec"] = int(self.active_overlay.get("wait_sec", 0)) + 1

            # 3. Tick all concurrent focus sessions
            for sess in list(self.sessions.values()):
                if sess.paused or sess.awaiting_closure:
                    continue
                if sess.remaining_sec > 0:
                    sess.remaining_sec -= 1
                    sess.elapsed_sec += 1

                    # Mid-focus anti-distraction reminder
                    if (
                        sess.next_check_elapsed_sec > 0
                        and sess.elapsed_sec >= sess.next_check_elapsed_sec
                        and sess.remaining_sec > 20
                    ):
                        if sess.check_interval_sec > 0:
                            sess.next_check_elapsed_sec += sess.check_interval_sec
                        else:
                            sess.next_check_elapsed_sec = 0
                        if not any(p.task_id == sess.task_id and p.kind == "mid_check" for p in self.prompts):
                            self.prompts.append(
                                PromptItem(
                                    id=uuid.uuid4().hex[:10],
                                    kind="mid_check",
                                    task_id=sess.task_id,
                                    title=sess.title,
                                    note=sess.note,
                                    elapsed_min=max(1, round(sess.elapsed_sec / 60)),
                                    remaining_sec=sess.remaining_sec,
                                    original_duration_min=max(1, round(sess.total_sec / 60)),
                                    is_demo=sess.is_demo,
                                )
                            )
                            prompt_changed = True
                            play_ping = True

                    # Time's up -> closure dialog
                    if sess.remaining_sec == 0:
                        sess.awaiting_closure = True
                        # Remove any stale mid_check for same task
                        self.prompts = [p for p in self.prompts if p.task_id != sess.task_id]
                        rec = 5 if sess.total_sec <= 15 * 60 else (10 if sess.total_sec <= 45 * 60 else 15)
                        self.prompts.append(
                            PromptItem(
                                id=uuid.uuid4().hex[:10],
                                kind="closure",
                                task_id=sess.task_id,
                                title=sess.title,
                                note=sess.note,
                                elapsed_min=max(1, round(sess.elapsed_sec / 60)),
                                remaining_sec=0,
                                original_duration_min=max(1, round(sess.total_sec / 60)),
                                is_demo=sess.is_demo,
                                recommended_extend_min=rec,
                            )
                        )
                        prompt_changed = True
                        play_done = True

            # 4. Schedule due pending tasks (unless globally paused or in quiet window)
            active_quiet = self.settings.active_quiet_window(now)
            if not self.global_paused and active_quiet is None:
                tasks = self.store.list_by_date(today_str)
                for task in tasks:
                    if task.status != "pending":
                        continue
                    raw_dt = task.effective_trigger_datetime()
                    fire_dt = self.settings.resolve_deferred_datetime(raw_dt, respect_override=True)
                    key = (task.id, fire_dt.isoformat(timespec="seconds"))
                    if key in self._triggered_keys:
                        continue

                    is_due = False
                    if task.snooze_until:
                        if now >= fire_dt and (now - fire_dt) <= timedelta(hours=6):
                            is_due = True
                    else:
                        if fire_dt <= now <= fire_dt + timedelta(seconds=90):
                            is_due = True

                    if is_due:
                        self._triggered_keys.add(key)
                        if all(tid != task.id for tid, _ in self._alarm_queue):
                            self._alarm_queue.append((task.id, False))

                if self.active_overlay is None:
                    dispatched = self._pop_next_overlay_locked()
                    if dispatched is not None:
                        overlay_to_notify = dispatched
                        overlay_changed = True
                        play_alarm = True

            if prompt_changed:
                prompt_to_notify = self.prompts[0].to_dict() if self.prompts else None
            pills_count = len(self.sessions)

        if play_alarm:
            self._play_sound("alarm")
        if play_ping:
            self._play_sound("ping")
        if play_done:
            self._play_sound("done")

        if overlay_changed and self.on_overlay_state:
            self.on_overlay_state(overlay_to_notify)
        if prompt_changed and self.on_prompt_state:
            self.on_prompt_state(prompt_to_notify)
        if pills_changed and self.on_pills_state:
            self.on_pills_state(self.pills_visible and pills_count > 0, pills_count, self.settings.pill_mode)

    def _pop_next_overlay_locked(self) -> Optional[Dict[str, Any]]:
        if self.active_overlay is not None:
            return None
        while self._alarm_queue:
            tid, is_demo = self._alarm_queue.popleft()
            task = self.store.get(tid)
            if not is_demo and (task is None or task.status not in ("pending", "active")):
                continue
            if task is None:
                continue
            self.active_overlay = {
                "task_id": task.id,
                "title": task.title,
                "note": task.note,
                "time": task.time,
                "duration_min": task.duration_min,
                "is_demo": is_demo,
                "wait_sec": 0,
            }
            return dict(self.active_overlay)
        return None

    def _notify_pills(self) -> None:
        with self.lock:
            count = len(self.sessions)
            vis = self.pills_visible and count > 0
            mode = self.settings.pill_mode
        if self.on_pills_state:
            self.on_pills_state(vis, count, mode)
        if self.on_tray_refresh:
            self.on_tray_refresh()

    def _notify_prompt(self) -> None:
        with self.lock:
            top = self.prompts[0].to_dict() if self.prompts else None
        if self.on_prompt_state:
            self.on_prompt_state(top)

    # ── State Snapshot ────────────────────────────────────────────────────────
    def get_state(self, date_str: Optional[str] = None) -> Dict[str, Any]:
        with self.lock:
            now = datetime.now()
            target_date = date_str or now.strftime("%Y-%m-%d")
            tasks = [asdict(t) for t in self.store.list_by_date(target_date)]
            done_count, total_count = self.store.stats_for_date(target_date)
            quiet_win = self.settings.active_quiet_window(now)
            overridden = self.settings.is_overridden(now)
            sessions_list = [s.to_dict() for s in self.sessions.values()]
            current_prompt = self.prompts[0].to_dict() if self.prompts else None

            return {
                "app_name": APP_NAME,
                "version": APP_VERSION,
                "is_frozen": IS_FROZEN,
                "github_repo": GITHUB_REPO,
                "now_iso": now.isoformat(timespec="seconds"),
                "today": now.strftime("%Y-%m-%d"),
                "date": target_date,
                "tasks": tasks,
                "stats": {"done": done_count, "total": total_count},
                "sessions": sessions_list,
                "pills_visible": self.pills_visible,
                "active_overlay": dict(self.active_overlay) if self.active_overlay else None,
                "current_prompt": current_prompt,
                "prompt_count": len(self.prompts),
                "global_paused": self.global_paused,
                "active_quiet": (
                    {
                        "id": quiet_win.id,
                        "name": quiet_win.name,
                        "start": quiet_win.start,
                        "end": quiet_win.end,
                        "display_range": quiet_win.display_range(),
                    }
                    if quiet_win
                    else None
                ),
                "quiet_overridden": overridden,
                "routines": [asdict(r) for r in self.routine_store.routines],
                "settings": {
                    "skin": self.settings.skin,
                    "valid_skins": list(VALID_SKINS),
                    "sound_enabled": self.settings.sound_enabled,
                    "autostart": get_autostart_enabled(),
                    "minimize_to_tray": self.settings.minimize_to_tray,
                    "pill_mode": self.settings.pill_mode,
                    "glass_dark_preset": self.settings.glass_dark_preset,
                    "glass_light_preset": self.settings.glass_light_preset,
                    "has_custom_dark": bool(
                        self.settings.custom_wallpaper_dark
                        and Path(self.settings.custom_wallpaper_dark).exists()
                    ),
                    "has_custom_light": bool(
                        self.settings.custom_wallpaper_light
                        and Path(self.settings.custom_wallpaper_light).exists()
                    ),
                    "glass_blur": self.settings.glass_blur,
                    "wp_rev": self._wp_rev,
                    "quiet_windows": [asdict(w) for w in self.settings.quiet_windows],
                },
                "update": dict(self.update_state),
            }

    # ── Task CRUD & Quick Countdown ───────────────────────────────────────────
    def add_task(
        self,
        title: str,
        date_str: str,
        time_str: str,
        duration_min: int = 25,
        note: str = "",
    ) -> Dict[str, Any]:
        with self.lock:
            task = TaskItem.create(
                date_str=date_str or datetime.now().strftime("%Y-%m-%d"),
                time_str=time_str or datetime.now().strftime("%H:%M"),
                title=title.strip() or "临时专注任务",
                duration_min=max(1, min(360, int(duration_min or 25))),
                note=note or "",
            )
            self.store.add(task)
            self._clear_trigger_memory_locked(task.id)
            return asdict(task)

    def add_quick_countdown(
        self,
        title: str,
        delay_min: int,
        duration_min: int = 25,
        note: str = "",
    ) -> Dict[str, Any]:
        with self.lock:
            delay = max(1, min(480, int(delay_min or 5)))
            target = datetime.now() + timedelta(minutes=delay)
            task = TaskItem.create(
                date_str=target.strftime("%Y-%m-%d"),
                time_str=target.strftime("%H:%M"),
                title=title.strip() or f"{delay} 分钟后临时提醒",
                duration_min=max(1, min(360, int(duration_min or 25))),
                note=note or f"临时倒计时（{delay} 分钟后触发）",
            )
            task.snooze_until = target.isoformat(timespec="seconds")
            self.store.add(task)
            self._clear_trigger_memory_locked(task.id)
            return asdict(task)

    def update_task(
        self,
        task_id: str,
        title: Optional[str] = None,
        date_str: Optional[str] = None,
        time_str: Optional[str] = None,
        duration_min: Optional[int] = None,
        note: Optional[str] = None,
        status: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        with self.lock:
            task = self.store.get(task_id)
            if task is None:
                return None
            if title is not None and title.strip():
                task.title = title.strip()
            if date_str is not None and date_str:
                task.date = date_str
            if time_str is not None and time_str:
                task.time = time_str
                task.snooze_until = ""
            if duration_min is not None:
                task.duration_min = max(1, min(360, int(duration_min)))
            if note is not None:
                task.note = note.strip()
            if status is not None and status in ("pending", "active", "done", "incomplete"):
                task.status = status
            self.store.update(task)
            self._clear_trigger_memory_locked(task.id)
            return asdict(task)

    def delete_task(self, task_id: str) -> bool:
        with self.lock:
            task = self.store.get(task_id)
            if task and task.routine_id:
                self.routine_store.mark_dismissed_for_date(task.date, task.routine_id)
            if task_id in self.sessions:
                del self.sessions[task_id]
            self.prompts = [p for p in self.prompts if p.task_id != task_id]
            ok = self.store.delete(task_id)
        self._notify_pills()
        self._notify_prompt()
        return ok

    def _clear_trigger_memory_locked(self, task_id: str) -> None:
        self._triggered_keys = {k for k in self._triggered_keys if k[0] != task_id}

    # ── Overlay Trigger / Unlock / Snooze ─────────────────────────────────────
    def trigger_task_overlay(self, task_id: str) -> Optional[Dict[str, Any]]:
        with self.lock:
            task = self.store.get(task_id)
            if task is None:
                return None
            self.active_overlay = {
                "task_id": task.id,
                "title": task.title,
                "note": task.note,
                "time": task.time,
                "duration_min": task.duration_min,
                "is_demo": False,
                "wait_sec": 0,
            }
            ov = dict(self.active_overlay)
        self._play_sound("alarm")
        if self.on_overlay_state:
            self.on_overlay_state(ov)
        return ov

    def trigger_demo_overlay(self) -> Dict[str, Any]:
        with self.lock:
            now = datetime.now()
            demo_id = "__demo__"
            self.active_overlay = {
                "task_id": demo_id,
                "title": "体验测试：专注 1 分钟（全屏强提醒与收尾演示）",
                "note": "演示加速：第 30 秒弹出防走神提醒，1 分钟后弹出收尾选择（真实任务长周期每 20 分钟提醒一次）",
                "time": now.strftime("%H:%M"),
                "duration_min": 1,
                "is_demo": True,
                "wait_sec": 0,
            }
            ov = dict(self.active_overlay)
        self._play_sound("alarm")
        if self.on_overlay_state:
            self.on_overlay_state(ov)
        return ov

    def _start_focus_session_locked(
        self, task_id: str, title: str, note: str, duration_min: int, is_demo: bool
    ) -> FocusSession:
        total_sec = max(60, int(duration_min) * 60)
        if is_demo:
            check_interval = 0
            first_check = 30
        elif duration_min > 30:
            check_interval = 20 * 60
            first_check = 20 * 60
        elif duration_min >= 4:
            check_interval = 0
            first_check = total_sec // 2
        else:
            check_interval = 0
            first_check = 0

        sess = FocusSession(
            task_id=task_id,
            title=title,
            note=note,
            total_sec=total_sec,
            remaining_sec=total_sec,
            elapsed_sec=0,
            paused=False,
            is_demo=is_demo,
            check_interval_sec=check_interval,
            next_check_elapsed_sec=first_check,
            awaiting_closure=False,
            started_at=datetime.now().isoformat(timespec="seconds"),
        )
        self.sessions[task_id] = sess
        self.pills_visible = True
        return sess

    def start_task_now(self, task_id: str) -> Optional[Dict[str, Any]]:
        with self.lock:
            task = self.store.get(task_id)
            if task is None:
                return None
            self.store.mark_active(task.id)
            sess = self._start_focus_session_locked(
                task_id=task.id,
                title=task.title,
                note=task.note,
                duration_min=task.duration_min,
                is_demo=False,
            )
            out = sess.to_dict()
        self._notify_pills()
        return out

    def overlay_confirm_start(self) -> Optional[Dict[str, Any]]:
        with self.lock:
            ov = self.active_overlay
            if ov is None:
                return None
            self.active_overlay = None
            task_id = str(ov["task_id"])
            is_demo = bool(ov.get("is_demo", False))
            if not is_demo:
                self.store.mark_active(task_id)
            sess = self._start_focus_session_locked(
                task_id=task_id,
                title=str(ov["title"]),
                note=str(ov.get("note", "")),
                duration_min=int(ov.get("duration_min", 25)),
                is_demo=is_demo,
            )
            next_ov = self._pop_next_overlay_locked()
            out = sess.to_dict()

        self.sound.stop()
        if self.on_overlay_state:
            self.on_overlay_state(next_ov)
        self._notify_pills()
        return out

    def overlay_snooze(self, minutes: int = 5) -> Dict[str, Any]:
        mins = max(1, min(240, int(minutes or 5)))
        with self.lock:
            ov = self.active_overlay
            if ov is not None:
                task_id = str(ov["task_id"])
                is_demo = bool(ov.get("is_demo", False))
                if not is_demo:
                    self.store.snooze_task(task_id, minutes=mins)
                    self._clear_trigger_memory_locked(task_id)
                self.active_overlay = None
            next_ov = self._pop_next_overlay_locked()
        self.sound.stop()
        if self.on_overlay_state:
            self.on_overlay_state(next_ov)
        return {"snoozed_min": mins}

    def overlay_emergency_exit(self) -> Dict[str, Any]:
        with self.lock:
            self.active_overlay = None
            next_ov = self._pop_next_overlay_locked()
        self.sound.stop()
        if self.on_overlay_state:
            self.on_overlay_state(next_ov)
        return {"ok": True}

    # ── Focus Session Controls (Multi-Task Concurrent!) ───────────────────────
    def toggle_focus_pause(self, task_id: str) -> Optional[Dict[str, Any]]:
        with self.lock:
            sess = self.sessions.get(task_id)
            if sess is None:
                return None
            sess.paused = not sess.paused
            return sess.to_dict()

    def finish_focus(self, task_id: str, note: str = "") -> Dict[str, Any]:
        with self.lock:
            sess = self.sessions.pop(task_id, None)
            self.prompts = [p for p in self.prompts if p.task_id != task_id]
            if sess is None or not sess.is_demo:
                self.store.mark_finished(task_id, done=True, checkin_note=note)
        self._play_sound("done")
        self._notify_pills()
        self._notify_prompt()
        return {"ok": True}

    def extend_focus(self, task_id: str, extra_min: int, note: str = "") -> Optional[Dict[str, Any]]:
        mins = max(1, min(240, int(extra_min or 5)))
        with self.lock:
            sess = self.sessions.get(task_id)
            self.prompts = [p for p in self.prompts if p.task_id != task_id]
            if sess is None:
                task = self.store.get(task_id)
                if task is None:
                    return None
                sess = self._start_focus_session_locked(
                    task.id, task.title, task.note, mins, is_demo=False
                )
            else:
                add_sec = mins * 60
                sess.remaining_sec = add_sec
                sess.total_sec += add_sec
                sess.paused = False
                sess.awaiting_closure = False
                sess.next_check_elapsed_sec = (
                    sess.elapsed_sec + (20 * 60 if mins > 30 else (add_sec // 2 if mins >= 4 else 0))
                )
            if not sess.is_demo and note.strip():
                self.store.record_progress(task_id, 75, note)
            self.pills_visible = True
            out = sess.to_dict()
        self._notify_pills()
        self._notify_prompt()
        return out

    def reschedule_focus(
        self,
        task_id: str,
        delay_min: Optional[int] = None,
        target_hm: Optional[str] = None,
        note: str = "",
    ) -> Dict[str, Any]:
        with self.lock:
            sess = self.sessions.pop(task_id, None)
            self.prompts = [p for p in self.prompts if p.task_id != task_id]
            now = datetime.now()
            if target_hm:
                try:
                    hh, mm = map(int, target_hm.split(":"))
                    target_dt = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
                    if target_dt <= now:
                        target_dt += timedelta(days=1)
                except ValueError:
                    target_dt = now + timedelta(minutes=30)
            else:
                target_dt = now + timedelta(minutes=max(1, min(360, int(delay_min or 30))))

            if sess is None or not sess.is_demo:
                self.store.reschedule_followup(task_id, target_dt, checkin_note=note)
                self._clear_trigger_memory_locked(task_id)
        self._notify_pills()
        self._notify_prompt()
        return {"ok": True, "rescheduled_to": target_dt.strftime("%H:%M")}

    def abandon_focus(self, task_id: str, note: str = "") -> Dict[str, Any]:
        with self.lock:
            sess = self.sessions.pop(task_id, None)
            self.prompts = [p for p in self.prompts if p.task_id != task_id]
            if sess is None or not sess.is_demo:
                self.store.mark_finished(task_id, done=False, checkin_note=note)
        self._notify_pills()
        self._notify_prompt()
        return {"ok": True}

    def dismiss_mid_check(self, prompt_id: str) -> Dict[str, Any]:
        with self.lock:
            self.prompts = [p for p in self.prompts if p.id != prompt_id]
        self._notify_prompt()
        return {"ok": True}

    def set_pills_visible(self, visible: bool) -> Dict[str, Any]:
        with self.lock:
            self.pills_visible = bool(visible)
        self._notify_pills()
        return {"pills_visible": self.pills_visible}

    # ── Import Wizard (Paste Text & .txt/.md/.docx Picker) ────────────────────
    def parse_import_text(self, text: str) -> Dict[str, Any]:
        parsed, detected_date = parse_task_text(text)
        return {
            "items": [asdict(p) for p in parsed],
            "detected_date": detected_date or datetime.now().strftime("%Y-%m-%d"),
        }

    def pick_and_parse_document(self) -> Dict[str, Any]:
        if not self.on_pick_document:
            return {"cancelled": True, "items": [], "raw_text": ""}
        file_path = self.on_pick_document()
        if not file_path:
            return {"cancelled": True, "items": [], "raw_text": ""}
        raw_text = read_document_text(file_path)
        parsed, detected_date = parse_task_text(raw_text)
        return {
            "cancelled": False,
            "file_name": Path(file_path).name,
            "raw_text": raw_text,
            "items": [asdict(p) for p in parsed],
            "detected_date": detected_date or datetime.now().strftime("%Y-%m-%d"),
        }

    def commit_import(self, date_str: str, items: List[Dict[str, Any]]) -> Dict[str, Any]:
        created: List[Dict[str, Any]] = []
        with self.lock:
            day = date_str or datetime.now().strftime("%Y-%m-%d")
            for item in items:
                title = str(item.get("title", "")).strip()
                if not title:
                    continue
                t = TaskItem.create(
                    date_str=day,
                    time_str=str(item.get("time") or "09:00"),
                    title=title,
                    duration_min=max(1, min(360, int(item.get("duration_min") or 30))),
                    note=str(item.get("note") or ""),
                )
                self.store.add(t)
                self._clear_trigger_memory_locked(t.id)
                created.append(asdict(t))
        return {"created_count": len(created), "tasks": created}

    # ── Daily Routines ────────────────────────────────────────────────────────
    def add_routine(
        self,
        title: str,
        time_str: str,
        duration_min: int = 25,
        note: str = "",
        repeat: str = "daily",
    ) -> Dict[str, Any]:
        with self.lock:
            r = DailyRoutine.create(
                title=title.strip() or "每日固定任务",
                time_str=time_str or "09:30",
                duration_min=max(1, min(360, int(duration_min or 25))),
                note=note or "",
                repeat=repeat if repeat in ("daily", "weekdays") else "daily",
                enabled=True,
            )
            self.routine_store.routines.append(r)
            self.routine_store.save()
            self.routine_store.sync_to_store(self.store)
            return asdict(r)

    def update_routine(self, routine_id: str, patch: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        with self.lock:
            for r in self.routine_store.routines:
                if r.id == routine_id:
                    if "title" in patch and str(patch["title"]).strip():
                        r.title = str(patch["title"]).strip()
                    if "time" in patch and str(patch["time"]).strip():
                        r.time = str(patch["time"]).strip()
                    if "duration_min" in patch:
                        r.duration_min = max(1, min(360, int(patch["duration_min"])))
                    if "note" in patch:
                        r.note = str(patch["note"]).strip()
                    if "repeat" in patch and patch["repeat"] in ("daily", "weekdays"):
                        r.repeat = str(patch["repeat"])
                    if "enabled" in patch:
                        r.enabled = bool(patch["enabled"])
                    self.routine_store.save()
                    self.routine_store.sync_to_store(self.store, update_existing_pending=True)
                    return asdict(r)
            return None

    def delete_routine(self, routine_id: str) -> bool:
        with self.lock:
            before = len(self.routine_store.routines)
            self.routine_store.routines = [r for r in self.routine_store.routines if r.id != routine_id]
            if len(self.routine_store.routines) != before:
                self.routine_store.save()
                return True
            return False

    def sync_routines_today(self) -> Dict[str, Any]:
        with self.lock:
            today = date.today()
            self.routine_store.clear_dismissed_for_date(today.strftime("%Y-%m-%d"))
            touched = self.routine_store.sync_to_store(self.store, target_date=today, update_existing_pending=True)
            return {"synced_count": len(touched)}

    # ── Settings & Skin ───────────────────────────────────────────────────────
    def set_skin(self, skin: str) -> Dict[str, Any]:
        with self.lock:
            val = skin if skin in VALID_SKINS else DEFAULT_SKIN
            self.settings.skin = val
            self.settings.save()
            return {"skin": val}

    def set_sound_enabled(self, enabled: bool) -> Dict[str, Any]:
        with self.lock:
            self.settings.sound_enabled = bool(enabled)
            self.settings.save()
            return {"sound_enabled": self.settings.sound_enabled}

    def set_autostart(self, enabled: bool) -> Dict[str, Any]:
        ok = set_autostart_enabled(bool(enabled))
        return {"ok": ok, "autostart": get_autostart_enabled()}

    def set_minimize_to_tray(self, enabled: bool) -> Dict[str, Any]:
        with self.lock:
            self.settings.minimize_to_tray = bool(enabled)
            self.settings.save()
            return {"minimize_to_tray": self.settings.minimize_to_tray}

    def set_pill_mode(self, mode: str) -> Dict[str, Any]:
        with self.lock:
            val = mode if mode in ("merged", "separate") else "separate"
            self.settings.pill_mode = val
            self.settings.save()
        self._notify_pills()
        return {"pill_mode": val}

    def set_glass_blur(self, value: int) -> Dict[str, Any]:
        with self.lock:
            try:
                val = max(0, min(100, int(value)))
            except (TypeError, ValueError):
                val = 45
            self.settings.glass_blur = val
            self.settings.save()
            return {"glass_blur": val}

    def set_wallpaper_preset(self, target: str, preset: str) -> Dict[str, Any]:
        with self.lock:
            if target == "light":
                if preset in ("tahoe", "custom"):
                    self.settings.glass_light_preset = preset
            else:
                if preset in ("aurora", "horizon", "custom"):
                    self.settings.glass_dark_preset = preset
            self.settings.save()
            return {
                "glass_dark_preset": self.settings.glass_dark_preset,
                "glass_light_preset": self.settings.glass_light_preset,
            }

    def pick_custom_wallpaper(self, target: str) -> Dict[str, Any]:
        if not self.on_pick_image:
            return {"cancelled": True}
        src = self.on_pick_image()
        if not src:
            return {"cancelled": True}
        src_path = Path(src)
        if not src_path.exists():
            return {"cancelled": True}
        ext = src_path.suffix.lower()
        if ext not in (".jpg", ".jpeg", ".png", ".webp", ".bmp"):
            ext = ".jpg"
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        kind = "light" if target == "light" else "dark"
        # Clean previous custom files of same kind
        for old in DATA_DIR.glob(f"custom_wallpaper_{kind}.*"):
            try:
                old.unlink()
            except OSError:
                pass
        dst = DATA_DIR / f"custom_wallpaper_{kind}.jpg"
        try:
            from PIL import Image, ImageOps

            with Image.open(src_path) as im:
                im = ImageOps.exif_transpose(im)
                if im.mode not in ("RGB",):
                    im = im.convert("RGB")
                if max(im.size) > 1920:
                    im.thumbnail((1920, 1280), Image.Resampling.LANCZOS)
                im.save(dst, format="JPEG", quality=90, optimize=True)
        except Exception:
            dst = DATA_DIR / f"custom_wallpaper_{kind}{ext}"
            shutil.copy2(src_path, dst)
        with self.lock:
            if kind == "light":
                self.settings.custom_wallpaper_light = str(dst)
                self.settings.glass_light_preset = "custom"
                self.settings.skin = "glass-light"
            else:
                self.settings.custom_wallpaper_dark = str(dst)
                self.settings.glass_dark_preset = "custom"
                self.settings.skin = "glass-dark"
            self.settings.save()
            self._wp_rev = int(time.time() * 1000)
        return {"cancelled": False, "kind": kind, "wp_rev": self._wp_rev}

    def get_custom_wallpaper_path(self, kind: str) -> Optional[Path]:
        with self.lock:
            raw = self.settings.custom_wallpaper_light if kind == "light" else self.settings.custom_wallpaper_dark
        if raw and Path(raw).exists():
            return Path(raw)
        return None

    def save_quiet_windows(self, windows: List[Dict[str, Any]]) -> Dict[str, Any]:
        with self.lock:
            parsed: List[QuietWindow] = []
            for w in windows:
                start = str(w.get("start") or "12:00")
                end = str(w.get("end") or "13:30")
                parsed.append(
                    QuietWindow(
                        id=str(w.get("id") or uuid.uuid4().hex[:10]),
                        name=str(w.get("name") or "休息时段").strip() or "休息时段",
                        start=start,
                        end=end,
                        enabled=bool(w.get("enabled", True)),
                    )
                )
            self.settings.quiet_windows = parsed
            self.settings.save()
            return {"quiet_windows": [asdict(w) for w in parsed]}

    def toggle_global_pause(self) -> Dict[str, Any]:
        with self.lock:
            self.global_paused = not self.global_paused
            paused = self.global_paused
        if self.on_tray_refresh:
            self.on_tray_refresh()
        return {"global_paused": paused}

    def enable_temp_override(self) -> Dict[str, Any]:
        with self.lock:
            until = self.settings.set_temporary_override()
            return {"override_until": until.strftime("%H:%M") if until else ""}

    # ── GitHub Auto-Updater ───────────────────────────────────────────────────
    def check_updates(self, silent: bool = False) -> Dict[str, Any]:
        with self.lock:
            if self.update_state["status"] in ("checking", "downloading"):
                return dict(self.update_state)
            self.update_state.update(
                {
                    "status": "checking",
                    "error": "",
                    "silent": silent,
                }
            )

        def _worker() -> None:
            try:
                info = fetch_latest_release()
                with self.lock:
                    if is_newer_version(info.version, APP_VERSION):
                        self.update_state.update(
                            {
                                "status": "available",
                                "release": asdict(info),
                                "error": "",
                            }
                        )
                    else:
                        self.update_state.update(
                            {
                                "status": "up_to_date",
                                "release": asdict(info),
                                "error": "",
                            }
                        )
            except Exception as exc:
                with self.lock:
                    self.update_state.update(
                        {
                            "status": "error" if not silent else "idle",
                            "error": str(exc),
                        }
                    )

        threading.Thread(target=_worker, name="KeepFocusUpdateCheck", daemon=True).start()
        return dict(self.update_state)

    def start_update_download(self) -> Dict[str, Any]:
        with self.lock:
            rel = self.update_state.get("release")
            if not rel or self.update_state["status"] == "downloading":
                return dict(self.update_state)
            info = ReleaseInfo(**rel)
            self._download_cancel = False
            self.update_state.update(
                {
                    "status": "downloading",
                    "progress_pct": 0,
                    "downloaded_bytes": 0,
                    "total_bytes": 0,
                    "error": "",
                }
            )

        def _on_progress(downloaded: int, total: int) -> None:
            pct = int(downloaded * 100 / total) if total > 0 else 0
            with self.lock:
                self.update_state["downloaded_bytes"] = downloaded
                self.update_state["total_bytes"] = total
                self.update_state["progress_pct"] = min(100, pct)

        def _worker() -> None:
            try:
                path = download_update_exe(
                    info,
                    progress_cb=_on_progress,
                    cancel_check=lambda: self._download_cancel,
                )
                with self.lock:
                    self.update_state.update(
                        {
                            "status": "ready",
                            "progress_pct": 100,
                            "downloaded_path": str(path),
                            "error": "",
                        }
                    )
            except Exception as exc:
                with self.lock:
                    self.update_state.update(
                        {
                            "status": "error",
                            "error": str(exc),
                        }
                    )

        threading.Thread(target=_worker, name="KeepFocusUpdateDownload", daemon=True).start()
        return dict(self.update_state)

    def apply_downloaded_update(self) -> Dict[str, Any]:
        with self.lock:
            dl = self.update_state.get("downloaded_path")
        if not dl or not Path(dl).exists():
            return {"ok": False, "error": "未找到已下载的安装包"}
        try:
            launch_self_replace_and_restart(Path(dl))
            if self.on_quit_app:
                threading.Timer(0.25, self.on_quit_app).start()
            return {"ok": True}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}


# ── Local 127.0.0.1 HTTP Server (Static Web Dist + JSON API) ──────────────────
class LocalWebServer:
    def __init__(self, engine: KeepFocusEngine, dist_dir: Path = WEB_DIST_DIR) -> None:
        self.engine = engine
        self.dist_dir = dist_dir
        self.httpd: Optional[ThreadingHTTPServer] = None
        self.port: int = 0
        self._thread: Optional[threading.Thread] = None

    def start(self) -> int:
        engine = self.engine
        dist_dir = self.dist_dir

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:
                return  # keep silent in production

            def _send_json(self, data: Any, status: int = 200) -> None:
                body = json.dumps(data, ensure_ascii=False).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _read_json(self) -> Dict[str, Any]:
                length = int(self.headers.get("Content-Length") or 0)
                if length <= 0:
                    return {}
                raw = self.rfile.read(length)
                try:
                    obj = json.loads(raw.decode("utf-8"))
                    return obj if isinstance(obj, dict) else {}
                except Exception:
                    return {}

            def do_GET(self) -> None:
                parsed = urllib.parse.urlsplit(self.path)
                path = parsed.path
                qs = urllib.parse.parse_qs(parsed.query)

                if path == "/api/state":
                    date_str = qs.get("date", [None])[0]
                    self._send_json(engine.get_state(date_str))
                    return
                if path == "/api/ping":
                    self._send_json({"ok": True, "version": APP_VERSION})
                    return
                if path in ("/api/wallpaper/light", "/api/wallpaper/dark"):
                    kind = "light" if path.endswith("/light") else "dark"
                    wp_path = engine.get_custom_wallpaper_path(kind)
                    if wp_path is None or not wp_path.exists():
                        self.send_error(HTTPStatus.NOT_FOUND)
                        return
                    ctype, _ = mimetypes.guess_type(str(wp_path))
                    data = wp_path.read_bytes()
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", ctype or "image/jpeg")
                    self.send_header("Cache-Control", "public, max-age=31536000, immutable")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return

                # Serve static dist files
                rel = path.lstrip("/") or "index.html"
                candidate = (dist_dir / rel).resolve()
                try:
                    candidate.relative_to(dist_dir.resolve())
                except ValueError:
                    self.send_error(HTTPStatus.FORBIDDEN)
                    return

                if not candidate.exists() or candidate.is_dir():
                    candidate = dist_dir / "index.html"
                if not candidate.exists():
                    self.send_error(HTTPStatus.NOT_FOUND, "frontend dist missing")
                    return

                ctype, _ = mimetypes.guess_type(str(candidate))
                if candidate.suffix == ".js":
                    ctype = "application/javascript; charset=utf-8"
                elif candidate.suffix == ".css":
                    ctype = "text/css; charset=utf-8"
                elif candidate.suffix == ".html":
                    ctype = "text/html; charset=utf-8"

                if candidate.name == "index.html":
                    html_txt = candidate.read_text(encoding="utf-8")
                    init_state = engine.get_state()
                    st_settings = init_state.get("settings") or {}
                    cur_skin = str(st_settings.get("skin") or "")
                    is_light = cur_skin == "glass-light"
                    preload_href = ""
                    if cur_skin == "glass-light" and st_settings.get("glass_light_preset") == "custom" and st_settings.get("has_custom_light"):
                        preload_href = f"/api/wallpaper/light?v={st_settings.get('wp_rev', 1)}"
                    elif cur_skin == "glass-dark":
                        if st_settings.get("glass_dark_preset") == "custom" and st_settings.get("has_custom_dark"):
                            preload_href = f"/api/wallpaper/dark?v={st_settings.get('wp_rev', 1)}"
                        elif st_settings.get("glass_dark_preset") == "horizon":
                            preload_href = "/wallpapers/horizon.jpg"
                        else:
                            preload_href = "/wallpapers/aurora.jpg"

                    safe_json = json.dumps(init_state, ensure_ascii=False).replace("</", "<\\/")
                    bg_hex = "#dbeafe" if is_light else "#050814"
                    inject_parts = [
                        f'<style>html,body{{background:{bg_hex};}}</style>',
                        f'<script>window.__INITIAL_STATE__={safe_json};</script>',
                    ]
                    if preload_href:
                        inject_parts.insert(0, f'<link rel="preload" as="image" href="{preload_href}" fetchpriority="high" />')
                    if is_light:
                        html_txt = html_txt.replace('data-theme="dark"', 'data-theme="light"', 1)
                    html_txt = html_txt.replace("</head>", "\n".join(inject_parts) + "\n</head>", 1)
                    data = html_txt.encode("utf-8")
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return

                data = candidate.read_bytes()
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", ctype or "application/octet-stream")
                if rel.startswith("assets/") or rel.startswith("wallpapers/"):
                    self.send_header("Cache-Control", "public, max-age=31536000, immutable")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_POST(self) -> None:
                parsed = urllib.parse.urlsplit(self.path)
                path = parsed.path
                body = self._read_json()

                try:
                    if path == "/api/window/show":
                        if engine.on_show_main:
                            engine.on_show_main()
                        self._send_json({"ok": True})
                    elif path == "/api/window/minimize":
                        if engine.on_minimize_main:
                            engine.on_minimize_main()
                        self._send_json({"ok": True})
                    elif path == "/api/window/toggle-maximize":
                        maximized = False
                        if engine.on_toggle_maximize_main:
                            maximized = bool(engine.on_toggle_maximize_main())
                        self._send_json({"ok": True, "maximized": maximized})
                    elif path == "/api/window/close":
                        if engine.on_close_main:
                            engine.on_close_main()
                        self._send_json({"ok": True})
                    elif path == "/api/window/resize":
                        if engine.on_resize_main:
                            engine.on_resize_main(
                                int(body.get("width", 1100)),
                                int(body.get("height", 740)),
                            )
                        self._send_json({"ok": True})
                    elif path == "/api/window/begin-resize":
                        if engine.on_begin_resize_main:
                            engine.on_begin_resize_main(str(body.get("edge", "se")))
                        self._send_json({"ok": True})
                    elif path == "/api/window/begin-move":
                        if engine.on_begin_move_main:
                            engine.on_begin_move_main()
                        self._send_json({"ok": True})
                    elif path == "/api/tasks/add":
                        self._send_json(
                            engine.add_task(
                                title=str(body.get("title", "")),
                                date_str=str(body.get("date", "")),
                                time_str=str(body.get("time", "")),
                                duration_min=int(body.get("duration_min", 25)),
                                note=str(body.get("note", "")),
                            )
                        )
                    elif path == "/api/tasks/quick-countdown":
                        self._send_json(
                            engine.add_quick_countdown(
                                title=str(body.get("title", "")),
                                delay_min=int(body.get("delay_min", 5)),
                                duration_min=int(body.get("duration_min", 25)),
                                note=str(body.get("note", "")),
                            )
                        )
                    elif path == "/api/tasks/update":
                        res = engine.update_task(
                            task_id=str(body.get("task_id", "")),
                            title=body.get("title"),
                            date_str=body.get("date"),
                            time_str=body.get("time"),
                            duration_min=body.get("duration_min"),
                            note=body.get("note"),
                            status=body.get("status"),
                        )
                        self._send_json(res or {"error": "not_found"}, 200 if res else 404)
                    elif path == "/api/tasks/delete":
                        self._send_json({"ok": engine.delete_task(str(body.get("task_id", "")))})
                    elif path == "/api/tasks/start-now":
                        res = engine.start_task_now(str(body.get("task_id", "")))
                        self._send_json(res or {"error": "not_found"}, 200 if res else 404)
                    elif path == "/api/tasks/trigger-overlay":
                        res = engine.trigger_task_overlay(str(body.get("task_id", "")))
                        self._send_json(res or {"error": "not_found"}, 200 if res else 404)
                    elif path == "/api/tasks/demo":
                        self._send_json(engine.trigger_demo_overlay())
                    elif path == "/api/import/parse-text":
                        self._send_json(engine.parse_import_text(str(body.get("text", ""))))
                    elif path == "/api/import/pick-file":
                        self._send_json(engine.pick_and_parse_document())
                    elif path == "/api/import/commit":
                        self._send_json(
                            engine.commit_import(
                                date_str=str(body.get("date", "")),
                                items=list(body.get("items") or []),
                            )
                        )
                    elif path == "/api/routines/add":
                        self._send_json(
                            engine.add_routine(
                                title=str(body.get("title", "")),
                                time_str=str(body.get("time", "09:30")),
                                duration_min=int(body.get("duration_min", 25)),
                                note=str(body.get("note", "")),
                                repeat=str(body.get("repeat", "daily")),
                            )
                        )
                    elif path == "/api/routines/update":
                        res = engine.update_routine(str(body.get("routine_id", "")), body)
                        self._send_json(res or {"error": "not_found"}, 200 if res else 404)
                    elif path == "/api/routines/delete":
                        self._send_json({"ok": engine.delete_routine(str(body.get("routine_id", "")))})
                    elif path == "/api/routines/sync":
                        self._send_json(engine.sync_routines_today())
                    elif path == "/api/overlay/start":
                        self._send_json(engine.overlay_confirm_start() or {"ok": True})
                    elif path == "/api/overlay/snooze":
                        self._send_json(engine.overlay_snooze(int(body.get("minutes", 5))))
                    elif path == "/api/overlay/emergency-exit":
                        self._send_json(engine.overlay_emergency_exit())
                    elif path == "/api/focus/toggle-pause":
                        self._send_json(engine.toggle_focus_pause(str(body.get("task_id", ""))) or {"ok": False})
                    elif path == "/api/focus/finish":
                        self._send_json(engine.finish_focus(str(body.get("task_id", "")), str(body.get("note", ""))))
                    elif path == "/api/focus/extend":
                        self._send_json(
                            engine.extend_focus(
                                str(body.get("task_id", "")),
                                int(body.get("extra_min", 10)),
                                str(body.get("note", "")),
                            )
                            or {"ok": False}
                        )
                    elif path == "/api/focus/reschedule":
                        self._send_json(
                            engine.reschedule_focus(
                                task_id=str(body.get("task_id", "")),
                                delay_min=body.get("delay_min"),
                                target_hm=body.get("target_hm"),
                                note=str(body.get("note", "")),
                            )
                        )
                    elif path == "/api/focus/abandon":
                        self._send_json(engine.abandon_focus(str(body.get("task_id", "")), str(body.get("note", ""))))
                    elif path == "/api/focus/dismiss-mid-check":
                        self._send_json(engine.dismiss_mid_check(str(body.get("prompt_id", ""))))
                    elif path == "/api/focus/pills-visible":
                        self._send_json(engine.set_pills_visible(bool(body.get("visible", True))))
                    elif path == "/api/settings/skin":
                        self._send_json(engine.set_skin(str(body.get("skin", DEFAULT_SKIN))))
                    elif path == "/api/settings/sound":
                        self._send_json(engine.set_sound_enabled(bool(body.get("enabled", True))))
                    elif path == "/api/settings/autostart":
                        self._send_json(engine.set_autostart(bool(body.get("enabled", False))))
                    elif path == "/api/settings/minimize-to-tray":
                        self._send_json(engine.set_minimize_to_tray(bool(body.get("enabled", True))))
                    elif path == "/api/settings/pill-mode":
                        self._send_json(engine.set_pill_mode(str(body.get("mode", "separate"))))
                    elif path == "/api/settings/glass-blur":
                        self._send_json(engine.set_glass_blur(int(body.get("glass_blur", 45))))
                    elif path == "/api/settings/wallpaper-preset":
                        self._send_json(
                            engine.set_wallpaper_preset(
                                str(body.get("target", "dark")),
                                str(body.get("preset", "aurora")),
                            )
                        )
                    elif path == "/api/settings/pick-wallpaper":
                        self._send_json(engine.pick_custom_wallpaper(str(body.get("target", "dark"))))
                    elif path == "/api/settings/quiet-windows":
                        self._send_json(engine.save_quiet_windows(list(body.get("quiet_windows") or [])))
                    elif path == "/api/settings/toggle-pause":
                        self._send_json(engine.toggle_global_pause())
                    elif path == "/api/settings/temp-override":
                        self._send_json(engine.enable_temp_override())
                    elif path == "/api/updater/check":
                        self._send_json(engine.check_updates(silent=bool(body.get("silent", False))))
                    elif path == "/api/updater/download":
                        self._send_json(engine.start_update_download())
                    elif path == "/api/updater/apply":
                        self._send_json(engine.apply_downloaded_update())
                    else:
                        self._send_json({"error": f"unknown endpoint {path}"}, 404)
                except Exception as exc:
                    self._send_json({"error": str(exc)}, 500)

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.httpd.server_address[1]
        self._thread = threading.Thread(
            target=self.httpd.serve_forever, name="KeepFocusHTTP", daemon=True
        )
        self._thread.start()
        return self.port

    def stop(self) -> None:
        if self.httpd:
            self.httpd.shutdown()
            self.httpd.server_close()
            self.httpd = None
