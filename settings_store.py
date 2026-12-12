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

try:
    import winreg
except ImportError:  # pragma: no cover
    winreg = None

from storage import APP_DIR, DATA_DIR


SETTINGS_FILE = DATA_DIR / "settings.json"
AUTOSTART_REG_PATH = r"Software\Microsoft\Windows\CurrentVersion\Run"
AUTOSTART_VALUE_NAME = "KeepFocusApp"


@dataclass
class QuietWindow:
    id: str
    name: str
    start: str           # "HH:MM"
    end: str             # "HH:MM"
    enabled: bool = True

    @classmethod
    def create(
        cls, name: str, start: str, end: str, enabled: bool = True
    ) -> "QuietWindow":
        return cls(
            id=uuid.uuid4().hex[:10],
            name=name.strip() or "休息时段",
            start=start,
            end=end,
            enabled=enabled,
        )

    @staticmethod
    def _to_minutes(hm: str) -> int:
        h, m = map(int, hm.split(":"))
        return h * 60 + m

    def is_overnight(self) -> bool:
        try:
            return self._to_minutes(self.start) > self._to_minutes(self.end)
        except ValueError:
            return False

    def contains_datetime(self, dt: datetime) -> bool:
        if not self.enabled:
            return False
        try:
            s_min = self._to_minutes(self.start)
            e_min = self._to_minutes(self.end)
        except ValueError:
            return False
        if s_min == e_min:
            return False
        cur = dt.hour * 60 + dt.minute
        if s_min < e_min:
            return s_min <= cur < e_min
        return cur >= s_min or cur < e_min

    def end_datetime_for(self, dt: datetime) -> datetime:
        eh, em = map(int, self.end.split(":"))
        s_min = self._to_minutes(self.start)
        e_min = eh * 60 + em
        cur = dt.hour * 60 + dt.minute

        target = dt.replace(hour=eh, minute=em, second=0, microsecond=0)
        if s_min > e_min and cur >= s_min:
            # Overnight window started tonight, ends tomorrow morning
            target = target + timedelta(days=1)
        return target

    def display_range(self) -> str:
        if self.is_overnight():
            return f"{self.start} - 次日 {self.end}"
        return f"{self.start} - {self.end}"


def get_autostart_enabled() -> bool:
    if winreg is None:
        return False
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, AUTOSTART_REG_PATH, 0, winreg.KEY_READ) as key:
            val, _ = winreg.QueryValueEx(key, AUTOSTART_VALUE_NAME)
            return bool(val)
    except OSError:
        return False


def set_autostart_enabled(enabled: bool) -> bool:
    if winreg is None:
        return False
    try:
        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            AUTOSTART_REG_PATH,
            0,
            winreg.KEY_SET_VALUE,
        ) as key:
            if enabled:
                if getattr(sys, "frozen", False):
                    cmd = f'"{sys.executable}" --silent'
                else:
                    pythonw = APP_DIR / ".venv" / "Scripts" / "pythonw.exe"
                    exe = str(pythonw) if pythonw.exists() else sys.executable
                    script = str(APP_DIR / "main.py")
                    cmd = f'"{exe}" "{script}" --silent'
                winreg.SetValueEx(key, AUTOSTART_VALUE_NAME, 0, winreg.REG_SZ, cmd)
            else:
                try:
                    winreg.DeleteValue(key, AUTOSTART_VALUE_NAME)
                except FileNotFoundError:
                    pass
        return True
    except OSError:
        return False


VALID_SKINS = ("classic", "glass-light", "liquid-ether", "antigravity", "glass-dark")
DEFAULT_SKIN = "antigravity"
_LEGACY_SKIN_MAP = {
    "tahoe": "glass-light",
    "aurora": "glass-dark",
    "horizon": "glass-dark",
}


class SettingsStore:
    def __init__(self, path: Path = SETTINGS_FILE) -> None:
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.quiet_windows: List[QuietWindow] = []
        self.skin: str = DEFAULT_SKIN
        self.sound_enabled: bool = True
        self.minimize_to_tray: bool = True
        self.pill_mode: str = "separate"  # "merged" | "separate"
        self.glass_dark_preset: str = "aurora"  # "aurora" | "horizon" | "custom"
        self.glass_light_preset: str = "tahoe"  # "tahoe" | "custom"
        self.custom_wallpaper_dark: str = ""
        self.custom_wallpaper_light: str = ""
        self.glass_blur: int = 45  # 0..100 (0 = ultra-clear wallpaper, 100 = heavy frosted glass)
        self.override_until: Optional[datetime] = None
        self.load()

    def load(self) -> None:
        if not self.path.exists():
            self.quiet_windows = [
                QuietWindow.create("午休时间", "12:00", "13:30", enabled=True),
                QuietWindow.create("夜间休息", "23:00", "08:30", enabled=True),
            ]
            self.skin = DEFAULT_SKIN
            self.sound_enabled = True
            self.minimize_to_tray = True
            self.pill_mode = "separate"
            self.glass_dark_preset = "aurora"
            self.glass_light_preset = "tahoe"
            self.custom_wallpaper_dark = ""
            self.custom_wallpaper_light = ""
            self.glass_blur = 45
            self.save()
            return

        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            items = raw.get("quiet_windows", []) if isinstance(raw, dict) else []
            loaded: List[QuietWindow] = []
            for item in items:
                if not isinstance(item, dict):
                    continue
                try:
                    loaded.append(
                        QuietWindow(
                            id=str(item.get("id") or uuid.uuid4().hex[:10]),
                            name=str(item.get("name") or "休息时段"),
                            start=str(item["start"]),
                            end=str(item["end"]),
                            enabled=bool(item.get("enabled", True)),
                        )
                    )
                except (KeyError, TypeError, ValueError):
                    continue
            self.quiet_windows = loaded
            if isinstance(raw, dict):
                raw_skin = str(raw.get("skin", DEFAULT_SKIN))
                mapped = _LEGACY_SKIN_MAP.get(raw_skin, raw_skin)
                self.skin = mapped if mapped in VALID_SKINS else DEFAULT_SKIN
                self.sound_enabled = bool(raw.get("sound_enabled", True))
                self.minimize_to_tray = bool(raw.get("minimize_to_tray", True))
                pm = str(raw.get("pill_mode", "separate"))
                self.pill_mode = pm if pm in ("merged", "separate") else "separate"
                gdp = str(raw.get("glass_dark_preset", "horizon" if raw_skin == "horizon" else "aurora"))
                self.glass_dark_preset = gdp if gdp in ("aurora", "horizon", "custom") else "aurora"
                glp = str(raw.get("glass_light_preset", "tahoe"))
                self.glass_light_preset = glp if glp in ("tahoe", "custom") else "tahoe"
                self.custom_wallpaper_dark = str(raw.get("custom_wallpaper_dark", ""))
                self.custom_wallpaper_light = str(raw.get("custom_wallpaper_light", ""))
                try:
                    self.glass_blur = max(0, min(100, int(raw.get("glass_blur", 45))))
                except (TypeError, ValueError):
                    self.glass_blur = 45
        except (OSError, json.JSONDecodeError):
            self.quiet_windows = []
            self.skin = DEFAULT_SKIN
            self.sound_enabled = True
            self.minimize_to_tray = True
            self.pill_mode = "separate"
            self.glass_blur = 45

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "version": 2,
            "skin": self.skin,
            "sound_enabled": self.sound_enabled,
            "minimize_to_tray": self.minimize_to_tray,
            "pill_mode": self.pill_mode,
            "glass_dark_preset": self.glass_dark_preset,
            "glass_light_preset": self.glass_light_preset,
            "custom_wallpaper_dark": self.custom_wallpaper_dark,
            "custom_wallpaper_light": self.custom_wallpaper_light,
            "glass_blur": self.glass_blur,
            "quiet_windows": [asdict(w) for w in self.quiet_windows],
        }
        fd, tmp_path = tempfile.mkstemp(
            dir=str(self.path.parent), prefix="settings_", suffix=".tmp"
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

    def is_overridden(self, now: Optional[datetime] = None) -> bool:
        if self.override_until is None:
            return False
        cur = now or datetime.now()
        if cur >= self.override_until:
            self.override_until = None
            return False
        return True

    def set_temporary_override(self, now: Optional[datetime] = None) -> Optional[datetime]:
        cur = now or datetime.now()
        win = self.find_quiet_window_at(cur)
        if win is None:
            self.override_until = None
            return None
        self.override_until = win.end_datetime_for(cur)
        return self.override_until

    def clear_temporary_override(self) -> None:
        self.override_until = None

    def find_quiet_window_at(self, dt: datetime) -> Optional[QuietWindow]:
        for w in self.quiet_windows:
            if w.contains_datetime(dt):
                return w
        return None

    def active_quiet_window(self, now: Optional[datetime] = None) -> Optional[QuietWindow]:
        cur = now or datetime.now()
        if self.is_overridden(cur):
            return None
        return self.find_quiet_window_at(cur)

    def resolve_deferred_datetime(
        self, trigger_dt: datetime, respect_override: bool = True
    ) -> datetime:
        """
        If trigger_dt falls inside any enabled quiet window, shift it forward
        to the end of that quiet window (handles chained/overlapping windows too).
        """
        cur = trigger_dt
        for _ in range(8):
            if respect_override and self.is_overridden(cur):
                break
            win = self.find_quiet_window_at(cur)
            if win is None:
                break
            nxt = win.end_datetime_for(cur)
            if nxt <= cur:
                break
            cur = nxt
        return cur
