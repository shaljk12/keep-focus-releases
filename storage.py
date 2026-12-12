from __future__ import annotations

import json
import os
import sys
import tempfile
import uuid
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import List, Optional


IS_FROZEN = getattr(sys, "frozen", False)
APP_DIR = Path(sys.executable).resolve().parent if IS_FROZEN else Path(__file__).resolve().parent
RESOURCE_DIR = Path(getattr(sys, "_MEIPASS", APP_DIR)) if IS_FROZEN else (APP_DIR / "data")
WEB_DIST_DIR = (Path(getattr(sys, "_MEIPASS", APP_DIR)) / "web_dist") if IS_FROZEN else (APP_DIR / "frontend" / "dist")
if IS_FROZEN:
    DATA_DIR = Path(os.environ.get("APPDATA") or str(Path.home())) / "KeepFocus"
else:
    DATA_DIR = APP_DIR / "data"
TASKS_FILE = DATA_DIR / "tasks.json"


@dataclass
class TaskItem:
    id: str
    date: str                 # YYYY-MM-DD
    time: str                 # HH:MM
    title: str
    duration_min: int = 25
    note: str = ""
    status: str = "pending"   # pending | active | done | incomplete
    snooze_count: int = 0
    snooze_until: str = ""    # ISO datetime string, e.g. 2026-12-07T20:35:00
    created_at: str = ""
    completed_at: str = ""
    checkin_note: str = ""
    progress_pct: int = 0
    routine_id: str = ""

    @classmethod
    def create(
        cls,
        date_str: str,
        time_str: str,
        title: str,
        duration_min: int = 25,
        note: str = "",
        routine_id: str = "",
    ) -> "TaskItem":
        return cls(
            id=uuid.uuid4().hex[:12],
            date=date_str,
            time=time_str,
            title=title.strip(),
            duration_min=max(1, min(360, int(duration_min))),
            note=note.strip(),
            status="pending",
            snooze_count=0,
            snooze_until="",
            created_at=datetime.now().isoformat(timespec="seconds"),
            completed_at="",
            checkin_note="",
            progress_pct=0,
            routine_id=routine_id,
        )

    def scheduled_datetime(self) -> datetime:
        return datetime.strptime(f"{self.date} {self.time}", "%Y-%m-%d %H:%M")

    def snooze_datetime(self) -> Optional[datetime]:
        if not self.snooze_until:
            return None
        try:
            return datetime.fromisoformat(self.snooze_until)
        except ValueError:
            return None

    def effective_trigger_datetime(self) -> datetime:
        sd = self.snooze_datetime()
        if sd is not None:
            return sd
        return self.scheduled_datetime()


class TaskStore:
    def __init__(self, path: Path = TASKS_FILE) -> None:
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._tasks: List[TaskItem] = []
        self.load()

    def load(self) -> None:
        if not self.path.exists():
            self._tasks = []
            return
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            items = raw.get("tasks", []) if isinstance(raw, dict) else []
            loaded: List[TaskItem] = []
            for item in items:
                if not isinstance(item, dict):
                    continue
                try:
                    loaded.append(
                        TaskItem(
                            id=str(item.get("id") or uuid.uuid4().hex[:12]),
                            date=str(item["date"]),
                            time=str(item["time"]),
                            title=str(item["title"]),
                            duration_min=int(item.get("duration_min", 25)),
                            note=str(item.get("note", "")),
                            status=str(item.get("status", "pending")),
                            snooze_count=int(item.get("snooze_count", 0)),
                            snooze_until=str(item.get("snooze_until", "")),
                            created_at=str(item.get("created_at", "")),
                            completed_at=str(item.get("completed_at", "")),
                            checkin_note=str(item.get("checkin_note", "")),
                            progress_pct=int(item.get("progress_pct", 0)),
                            routine_id=str(item.get("routine_id", "")),
                        )
                    )
                except (KeyError, TypeError, ValueError):
                    continue
            self._tasks = loaded
        except (OSError, json.JSONDecodeError):
            self._tasks = []

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {"version": 1, "tasks": [asdict(t) for t in self._tasks]}
        fd, tmp_path = tempfile.mkstemp(
            dir=str(self.path.parent), prefix="tasks_", suffix=".tmp"
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(payload, f, ensure_ascii=False, indent=2)
            os.replace(tmp_path, self.path)
        finally:
            if os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass

    def list_by_date(self, date_str: str) -> List[TaskItem]:
        filtered = [t for t in self._tasks if t.date == date_str]
        filtered.sort(key=lambda t: (t.time, t.created_at))
        return filtered

    def get(self, task_id: str) -> Optional[TaskItem]:
        for t in self._tasks:
            if t.id == task_id:
                return t
        return None

    def add(self, task: TaskItem) -> TaskItem:
        self._tasks.append(task)
        self.save()
        return task

    def update(self, task: TaskItem) -> None:
        for idx, existing in enumerate(self._tasks):
            if existing.id == task.id:
                self._tasks[idx] = task
                self.save()
                return

    def delete(self, task_id: str) -> bool:
        before = len(self._tasks)
        self._tasks = [t for t in self._tasks if t.id != task_id]
        if len(self._tasks) != before:
            self.save()
            return True
        return False

    def snooze_task(self, task_id: str, minutes: int = 5) -> Optional[TaskItem]:
        task = self.get(task_id)
        if task is None:
            return None
        target = datetime.now() + timedelta(minutes=minutes)
        task.snooze_count += 1
        task.snooze_until = target.isoformat(timespec="seconds")
        task.status = "pending"
        self.save()
        return task

    def mark_active(self, task_id: str) -> Optional[TaskItem]:
        task = self.get(task_id)
        if task is None:
            return None
        task.status = "active"
        task.snooze_until = ""
        self.save()
        return task

    def mark_finished(
        self, task_id: str, done: bool, checkin_note: str = ""
    ) -> Optional[TaskItem]:
        task = self.get(task_id)
        if task is None:
            return None
        task.status = "done" if done else "incomplete"
        if done:
            task.progress_pct = 100
        task.snooze_until = ""
        task.completed_at = datetime.now().isoformat(timespec="seconds")
        if checkin_note.strip():
            task.checkin_note = checkin_note.strip()
        self.save()
        return task

    def record_progress(
        self, task_id: str, progress_pct: int, note: str = ""
    ) -> Optional[TaskItem]:
        task = self.get(task_id)
        if task is None:
            return None
        task.progress_pct = max(0, min(100, int(progress_pct)))
        if note.strip():
            task.checkin_note = note.strip()
        self.save()
        return task

    def reschedule_followup(
        self, task_id: str, target_dt: datetime, checkin_note: str = ""
    ) -> Optional[TaskItem]:
        task = self.get(task_id)
        if task is None:
            return None
        task.status = "pending"
        task.snooze_count += 1
        task.snooze_until = target_dt.isoformat(timespec="seconds")
        if checkin_note.strip():
            task.checkin_note = checkin_note.strip()
        self.save()
        return task

    def stats_for_date(self, date_str: str) -> tuple[int, int]:
        tasks = self.list_by_date(date_str)
        done = sum(1 for t in tasks if t.status == "done")
        return done, len(tasks)
