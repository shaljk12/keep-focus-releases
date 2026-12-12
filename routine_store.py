from __future__ import annotations

import json
import os
import tempfile
import uuid
from dataclasses import asdict, dataclass
from datetime import date, timedelta
from pathlib import Path
from typing import Dict, List, Optional

from storage import DATA_DIR, TaskItem, TaskStore


ROUTINES_FILE = DATA_DIR / "routines.json"


@dataclass
class DailyRoutine:
    id: str
    title: str
    time: str                  # "HH:MM"
    duration_min: int = 25
    note: str = ""
    repeat: str = "daily"      # "daily" | "weekdays"
    enabled: bool = True

    @classmethod
    def create(
        cls,
        title: str,
        time_str: str,
        duration_min: int = 25,
        note: str = "",
        repeat: str = "daily",
        enabled: bool = True,
    ) -> "DailyRoutine":
        return cls(
            id=uuid.uuid4().hex[:10],
            title=title.strip(),
            time=time_str,
            duration_min=max(1, min(360, int(duration_min))),
            note=note.strip(),
            repeat=repeat if repeat in ("daily", "weekdays") else "daily",
            enabled=enabled,
        )

    def applies_to_date(self, target: date) -> bool:
        if not self.enabled:
            return False
        if self.repeat == "weekdays":
            return target.weekday() < 5
        return True


class RoutineStore:
    def __init__(self, path: Path = ROUTINES_FILE) -> None:
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.routines: List[DailyRoutine] = []
        self.dismissed_dates: Dict[str, List[str]] = {}
        self.load()

    def load(self) -> None:
        if not self.path.exists():
            self.routines = []
            self.dismissed_dates = {}
            return
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                self.routines = []
                self.dismissed_dates = {}
                return
            loaded: List[DailyRoutine] = []
            for item in raw.get("routines", []):
                if not isinstance(item, dict):
                    continue
                try:
                    loaded.append(
                        DailyRoutine(
                            id=str(item.get("id") or uuid.uuid4().hex[:10]),
                            title=str(item["title"]),
                            time=str(item["time"]),
                            duration_min=int(item.get("duration_min", 25)),
                            note=str(item.get("note", "")),
                            repeat=str(item.get("repeat", "daily")),
                            enabled=bool(item.get("enabled", True)),
                        )
                    )
                except (KeyError, TypeError, ValueError):
                    continue
            self.routines = loaded
            dismissed = raw.get("dismissed_dates", {})
            self.dismissed_dates = (
                {str(k): [str(v) for v in vs] for k, vs in dismissed.items() if isinstance(vs, list)}
                if isinstance(dismissed, dict)
                else {}
            )
        except (OSError, json.JSONDecodeError):
            self.routines = []
            self.dismissed_dates = {}

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        # Prune dismissed_dates older than 10 days
        cutoff = (date.today() - timedelta(days=10)).strftime("%Y-%m-%d")
        self.dismissed_dates = {
            k: v for k, v in self.dismissed_dates.items() if k >= cutoff and v
        }

        payload = {
            "version": 1,
            "routines": [asdict(r) for r in self.routines],
            "dismissed_dates": self.dismissed_dates,
        }
        fd, tmp_path = tempfile.mkstemp(
            dir=str(self.path.parent), prefix="routines_", suffix=".tmp"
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

    def mark_dismissed_for_date(self, date_str: str, routine_id: str) -> None:
        if not routine_id:
            return
        bucket = self.dismissed_dates.setdefault(date_str, [])
        if routine_id not in bucket:
            bucket.append(routine_id)
            self.save()

    def clear_dismissed_for_date(self, date_str: str) -> None:
        if date_str in self.dismissed_dates:
            del self.dismissed_dates[date_str]
            self.save()

    def sync_to_store(
        self,
        task_store: TaskStore,
        target_date: Optional[date] = None,
        update_existing_pending: bool = False,
    ) -> List[str]:
        """
        Ensure enabled routines applicable to target_date exist in task_store.
        Returns list of created or updated task IDs.
        """
        day = target_date or date.today()
        date_str = day.strftime("%Y-%m-%d")
        existing = task_store.list_by_date(date_str)
        by_routine = {t.routine_id: t for t in existing if t.routine_id}
        dismissed = set(self.dismissed_dates.get(date_str, []))
        touched_ids: List[str] = []

        for r in self.routines:
            if not r.applies_to_date(day):
                continue
            if r.id in by_routine:
                if update_existing_pending:
                    t = by_routine[r.id]
                    if t.status == "pending":
                        changed = (
                            t.title != r.title
                            or t.time != r.time
                            or t.duration_min != r.duration_min
                            or t.note != r.note
                        )
                        if changed:
                            t.title = r.title
                            t.time = r.time
                            t.duration_min = r.duration_min
                            t.note = r.note
                            task_store.update(t)
                            touched_ids.append(t.id)
                continue
            if r.id in dismissed:
                continue

            new_task = TaskItem.create(
                date_str=date_str,
                time_str=r.time,
                title=r.title,
                duration_min=r.duration_min,
                note=r.note,
                routine_id=r.id,
            )
            task_store.add(new_task)
            touched_ids.append(new_task.id)

        return touched_ids
