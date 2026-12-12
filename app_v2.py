from __future__ import annotations

import ctypes
import os
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

import pystray
import webview
from PIL import Image

from backend_engine import KeepFocusEngine, LocalWebServer
from storage import DATA_DIR, RESOURCE_DIR, WEB_DIST_DIR
from version import APP_NAME, APP_VERSION


APP_USER_MODEL_ID = "KeepFocus.DesktopApp.2"
MUTEX_NAME = "Local\\KeepFocus_SingleInstance_v2"
PORT_FILE = Path(tempfile.gettempdir()) / "keepfocus_v2_ipc.port"


def _set_app_user_model_id() -> None:
    try:
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(APP_USER_MODEL_ID)
    except Exception:
        pass


def _find_icon_path() -> Optional[Path]:
    for candidate in (RESOURCE_DIR / "app.ico", DATA_DIR / "app.ico"):
        if candidate.exists():
            return candidate
    return None


def _apply_win32_window_icon(title: str, ico_path: Optional[Path]) -> None:
    if ico_path is None or not ico_path.exists():
        return
    try:
        user32 = ctypes.windll.user32
        IMAGE_ICON = 1
        LR_LOADFROMFILE = 0x0010
        WM_SETICON = 0x0080
        ICON_SMALL = 0
        ICON_BIG = 1
        hwnd = user32.FindWindowW(None, title)
        if not hwnd:
            return
        hicon_big = user32.LoadImageW(None, str(ico_path), IMAGE_ICON, 48, 48, LR_LOADFROMFILE)
        hicon_small = user32.LoadImageW(None, str(ico_path), IMAGE_ICON, 16, 16, LR_LOADFROMFILE)
        if hicon_big:
            user32.SendMessageW(hwnd, WM_SETICON, ICON_BIG, hicon_big)
        if hicon_small:
            user32.SendMessageW(hwnd, WM_SETICON, ICON_SMALL, hicon_small)
    except Exception:
        pass


def _resolve_win_hwnd(win: Optional[webview.Window], title: str) -> int:
    if win is not None:
        try:
            native = getattr(win, "native", None)
            if native is not None and hasattr(native, "Handle"):
                h = native.Handle
                if hasattr(h, "ToInt64"):
                    val = int(h.ToInt64())
                else:
                    val = int(h)
                if val:
                    return val
        except Exception:
            pass
    try:
        return int(ctypes.windll.user32.FindWindowW(None, title) or 0)
    except Exception:
        return 0


def _get_monitor_work_area(hwnd: int) -> Optional[tuple[int, int, int, int]]:
    """Return (left, top, right, bottom) physical work area of the monitor containing hwnd (excluding taskbar)."""
    try:
        user32 = ctypes.windll.user32

        class _RECT(ctypes.Structure):
            _fields_ = [
                ("left", ctypes.c_long),
                ("top", ctypes.c_long),
                ("right", ctypes.c_long),
                ("bottom", ctypes.c_long),
            ]

        class _MONITORINFO(ctypes.Structure):
            _fields_ = [
                ("cbSize", ctypes.c_uint),
                ("rcMonitor", _RECT),
                ("rcWork", _RECT),
                ("dwFlags", ctypes.c_uint),
            ]

        MONITOR_DEFAULTTONEAREST = 2
        hmon = user32.MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST)
        mi = _MONITORINFO()
        mi.cbSize = ctypes.sizeof(_MONITORINFO)
        if hmon and user32.GetMonitorInfoW(hmon, ctypes.byref(mi)):
            wa = mi.rcWork
            return (wa.left, wa.top, wa.right, wa.bottom)
    except Exception:
        pass
    return None


def _apply_win32_native_round(win: Optional[webview.Window], title: str) -> None:
    """Enable Windows 11 native DWM anti-aliased rounded corners without fighting DWM shadow."""
    try:
        hwnd = _resolve_win_hwnd(win, title)
        if not hwnd:
            return
        DWMWA_WINDOW_CORNER_PREFERENCE = 33
        DWMWCP_ROUND = 2
        val = ctypes.c_int(DWMWCP_ROUND)
        ctypes.windll.dwmapi.DwmSetWindowAttribute(
            hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, ctypes.byref(val), ctypes.sizeof(val)
        )
    except Exception:
        pass


def _force_foreground_by_title(title: str, topmost: bool = False) -> None:
    try:
        user32 = ctypes.windll.user32
        hwnd = user32.FindWindowW(None, title)
        if not hwnd:
            return
        SW_SHOW = 5
        SW_RESTORE = 9
        user32.ShowWindow(hwnd, SW_SHOW if topmost else SW_RESTORE)
        if topmost:
            HWND_TOPMOST = -1
            SWP_NOMOVE = 0x0002
            SWP_NOSIZE = 0x0001
            SWP_SHOWWINDOW = 0x0040
            user32.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW)
        user32.SetForegroundWindow(hwnd)
    except Exception:
        pass


def _acquire_single_instance() -> Optional[int]:
    """
    Returns Win32 mutex handle if this is the primary instance.
    If another instance is already running, notifies it to wake up and returns None.
    """
    try:
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.CreateMutexW(None, False, MUTEX_NAME)
        last_err = kernel32.GetLastError()
        ERROR_ALREADY_EXISTS = 183
        if last_err == ERROR_ALREADY_EXISTS:
            if PORT_FILE.exists():
                try:
                    port = int(PORT_FILE.read_text(encoding="utf-8").strip())
                    req = urllib.request.Request(
                        f"http://127.0.0.1:{port}/api/window/show",
                        data=b"{}",
                        method="POST",
                        headers={"Content-Type": "application/json"},
                    )
                    urllib.request.urlopen(req, timeout=2.0).read()
                except Exception:
                    pass
            if handle:
                kernel32.CloseHandle(handle)
            return None
        return int(handle) if handle else 1
    except Exception:
        return 1


class DesktopShell:
    def __init__(self, start_silent: bool = False) -> None:
        self.start_silent = start_silent
        self.quitting = False
        self.allow_overlay_close = False
        self.ico_path = _find_icon_path()

        self.engine = KeepFocusEngine()
        self.server = LocalWebServer(self.engine, WEB_DIST_DIR)
        self.port = self.server.start()
        try:
            PORT_FILE.write_text(str(self.port), encoding="utf-8")
        except OSError:
            pass

        self.base_url = f"http://127.0.0.1:{self.port}"
        self.main_title = f"{APP_NAME} v{APP_VERSION}"
        self.overlay_title = f"{APP_NAME} · 全屏强提醒"
        self.pill_title = f"{APP_NAME} · 专注倒计时"
        self.prompt_title = f"{APP_NAME} · 专注状态确认"

        self.main_win: Optional[webview.Window] = None
        self.overlay_win: Optional[webview.Window] = None
        self.curtain_wins: List[webview.Window] = []
        self.pill_win: Optional[webview.Window] = None
        self.separate_pill_wins: List[Optional[webview.Window]] = [None, None, None, None]
        self.prompt_win: Optional[webview.Window] = None
        self.tray_icon: Optional[pystray.Icon] = None
        self._main_maximized: bool = False
        self._main_normal_rect: Optional[tuple[int, int, int, int]] = None
        self._vert_snapped: bool = False
        self._pre_snap_vbounds: Optional[tuple[int, int]] = None
        self._resize_lock = threading.Lock()
        self._win_lock = threading.Lock()
        self._primary_screen = None
        self._sw: int = 1920
        self._sh: int = 1080

        # Wire engine callbacks
        self.engine.on_show_main = self.show_main
        self.engine.on_minimize_main = self.minimize_main
        self.engine.on_toggle_maximize_main = self.toggle_maximize_main
        self.engine.on_close_main = self.close_main
        self.engine.on_resize_main = self.resize_main
        self.engine.on_begin_resize_main = self.begin_resize_main
        self.engine.on_begin_move_main = self.begin_move_main
        self.engine.on_overlay_state = self.handle_overlay_state
        self.engine.on_pills_state = self.handle_pills_state
        self.engine.on_prompt_state = self.handle_prompt_state
        self.engine.on_pick_document = self.pick_document_file
        self.engine.on_pick_image = self.pick_image_file
        self.engine.on_quit_app = self.quit_app
        self.engine.on_tray_refresh = self._refresh_tray_title

    def _create_windows(self) -> None:
        """Create ONLY the primary main window at boot for fast 1-WebView startup; aux windows are lazy."""
        screens = webview.screens or []
        primary = screens[0] if screens else None
        self._primary_screen = primary
        self._sw = primary.width if primary else 1920
        self._sh = primary.height if primary else 1080
        mw = min(1240, max(980, int(self._sw * 0.72)))
        mh = min(840, max(680, int(self._sh * 0.78)))
        mx = max(40, (self._sw - mw) // 2)
        my = max(30, (self._sh - mh) // 2)
        init_bg = "#dbeafe" if self.engine.settings.skin == "glass-light" else "#050814"

        self.main_win = webview.create_window(
            self.main_title,
            url=f"{self.base_url}/?view=main",
            width=mw,
            height=mh,
            x=mx,
            y=my,
            min_size=(840, 600),
            resizable=True,
            frameless=True,
            easy_drag=False,
            hidden=self.start_silent,
            background_color=init_bg,
        )
        self.main_win.events.closing += self._on_main_closing

    def _ensure_overlay_wins(self) -> None:
        with self._win_lock:
            if self.quitting or self.overlay_win is not None:
                return
            screens = webview.screens or []
            primary = screens[0] if screens else self._primary_screen
            self.overlay_win = webview.create_window(
                self.overlay_title,
                url=f"{self.base_url}/?view=overlay",
                screen=primary,
                fullscreen=True,
                frameless=True,
                on_top=True,
                easy_drag=False,
                hidden=True,
                background_color="#040712",
            )
            self.overlay_win.events.closing += self._on_overlay_closing
            for idx, scr in enumerate(screens[1:], start=2):
                cw = webview.create_window(
                    f"{APP_NAME} · 副屏守护 {idx}",
                    url=f"{self.base_url}/?view=curtain",
                    screen=scr,
                    fullscreen=True,
                    frameless=True,
                    on_top=True,
                    easy_drag=False,
                    hidden=True,
                    background_color="#040712",
                )
                cw.events.closing += self._on_overlay_closing
                self.curtain_wins.append(cw)

    def _ensure_pill_win(self) -> Optional[webview.Window]:
        with self._win_lock:
            if self.quitting:
                return None
            if self.pill_win is None:
                pill_w, single_h = 440, 48
                pill_x = max(20, (self._sw - pill_w) // 2)
                self.pill_win = webview.create_window(
                    self.pill_title,
                    url=f"{self.base_url}/?view=pill&mode=merged",
                    width=pill_w,
                    height=single_h,
                    min_size=(260, 40),
                    x=pill_x,
                    y=14,
                    resizable=False,
                    frameless=True,
                    on_top=True,
                    easy_drag=True,
                    hidden=True,
                    background_color="#0f172a",
                )
                self.pill_win.events.closing += self._on_aux_closing
            return self.pill_win

    def _ensure_separate_pill_win(self, slot: int) -> Optional[webview.Window]:
        if slot < 0 or slot >= len(self.separate_pill_wins):
            return None
        with self._win_lock:
            if self.quitting:
                return None
            if self.separate_pill_wins[slot] is None:
                pill_w, single_h = 440, 48
                pill_x = max(20, (self._sw - pill_w) // 2)
                swin = webview.create_window(
                    f"{self.pill_title} #{slot + 1}",
                    url=f"{self.base_url}/?view=pill&mode=separate&slot={slot}",
                    width=pill_w,
                    height=single_h,
                    min_size=(260, 40),
                    x=pill_x,
                    y=14 + slot * 56,
                    resizable=False,
                    frameless=True,
                    on_top=True,
                    easy_drag=True,
                    hidden=True,
                    background_color="#0f172a",
                )
                swin.events.closing += self._on_aux_closing
                self.separate_pill_wins[slot] = swin
            return self.separate_pill_wins[slot]

    def _ensure_prompt_win(self) -> Optional[webview.Window]:
        with self._win_lock:
            if self.quitting:
                return None
            if self.prompt_win is None:
                pw, ph = 660, 490
                self.prompt_win = webview.create_window(
                    self.prompt_title,
                    url=f"{self.base_url}/?view=prompt",
                    width=pw,
                    height=ph,
                    min_size=(400, 220),
                    x=max(40, (self._sw - pw) // 2),
                    y=max(40, (self._sh - ph) // 2),
                    resizable=False,
                    frameless=True,
                    easy_drag=True,
                    on_top=True,
                    hidden=True,
                    background_color="#091021",
                )
                self.prompt_win.events.closing += self._on_aux_closing
            return self.prompt_win

    def _on_main_closing(self) -> bool:
        if self.quitting:
            return True
        if not self.engine.settings.minimize_to_tray:
            threading.Timer(0.05, self.quit_app).start()
            return True
        if self.main_win:
            try:
                self.main_win.hide()
            except Exception:
                pass
        return False

    def _on_overlay_closing(self) -> bool:
        if self.quitting or self.allow_overlay_close:
            return True
        return False

    def _on_aux_closing(self) -> bool:
        if self.quitting:
            return True
        return False

    # ── Callbacks from Backend Engine ─────────────────────────────────────────
    def show_main(self) -> None:
        if not self.main_win:
            return
        try:
            self.main_win.show()
            self.main_win.restore()
        except Exception:
            pass
        threading.Timer(0.08, lambda: _apply_win32_native_round(self.main_win, self.main_title)).start()
        threading.Timer(0.12, lambda: _apply_win32_window_icon(self.main_title, self.ico_path)).start()
        threading.Timer(0.15, lambda: _force_foreground_by_title(self.main_title, topmost=False)).start()

    def minimize_main(self) -> None:
        if not self.main_win:
            return
        try:
            self.main_win.minimize()
        except Exception:
            pass

    def toggle_maximize_main(self) -> bool:
        if not self.main_win:
            return False
        try:
            user32 = ctypes.windll.user32
            hwnd = _resolve_win_hwnd(self.main_win, self.main_title)
            if not hwnd:
                return self._main_maximized

            class _RECT(ctypes.Structure):
                _fields_ = [
                    ("left", ctypes.c_long),
                    ("top", ctypes.c_long),
                    ("right", ctypes.c_long),
                    ("bottom", ctypes.c_long),
                ]

            class _MONITORINFO(ctypes.Structure):
                _fields_ = [
                    ("cbSize", ctypes.c_uint),
                    ("rcMonitor", _RECT),
                    ("rcWork", _RECT),
                    ("dwFlags", ctypes.c_uint),
                ]

            SWP_NOZORDER = 0x0004
            SWP_SHOWWINDOW = 0x0040
            MONITOR_DEFAULTTONEAREST = 2

            if not self._main_maximized:
                cur = _RECT()
                if user32.GetWindowRect(hwnd, ctypes.byref(cur)):
                    self._main_normal_rect = (
                        cur.left,
                        cur.top,
                        max(400, cur.right - cur.left),
                        max(300, cur.bottom - cur.top),
                    )
                hmon = user32.MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST)
                mi = _MONITORINFO()
                mi.cbSize = ctypes.sizeof(_MONITORINFO)
                if hmon and user32.GetMonitorInfoW(hmon, ctypes.byref(mi)):
                    wa = mi.rcWork
                    user32.SetWindowPos(
                        hwnd,
                        0,
                        wa.left,
                        wa.top,
                        max(400, wa.right - wa.left),
                        max(300, wa.bottom - wa.top),
                        SWP_NOZORDER | SWP_SHOWWINDOW,
                    )
                    self._main_maximized = True
            else:
                if self._main_normal_rect:
                    nx, ny, nw, nh = self._main_normal_rect
                    user32.SetWindowPos(hwnd, 0, nx, ny, nw, nh, SWP_NOZORDER | SWP_SHOWWINDOW)
                self._main_maximized = False
                threading.Timer(
                    0.06, lambda: _apply_win32_native_round(self.main_win, self.main_title)
                ).start()
        except Exception:
            pass
        return self._main_maximized

    def close_main(self) -> None:
        if self.quitting:
            return
        if not self.engine.settings.minimize_to_tray:
            threading.Timer(0.05, self.quit_app).start()
            return
        if self.main_win:
            try:
                self.main_win.hide()
            except Exception:
                pass

    def resize_main(self, width: int, height: int) -> None:
        if not self.main_win:
            return
        try:
            self._main_maximized = False
            w = max(840, min(3840, int(width)))
            h = max(600, min(2160, int(height)))
            self.main_win.resize(w, h)
        except Exception:
            pass

    def begin_resize_main(self, edge: str) -> None:
        """Smooth native Win32 120Hz pointer-tracking resize from any of the 8 edges/corners."""
        if not self.main_win:
            return
        edge = edge.lower().strip()
        if edge not in ("n", "s", "e", "w", "ne", "nw", "se", "sw"):
            return
        hwnd = _resolve_win_hwnd(self.main_win, self.main_title)
        if not hwnd:
            return

        def _worker() -> None:
            if not self._resize_lock.acquire(blocking=False):
                return
            try:
                user32 = ctypes.windll.user32

                class _POINT(ctypes.Structure):
                    _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]

                class _RECT(ctypes.Structure):
                    _fields_ = [
                        ("left", ctypes.c_long),
                        ("top", ctypes.c_long),
                        ("right", ctypes.c_long),
                        ("bottom", ctypes.c_long),
                    ]

                pt0 = _POINT()
                rect0 = _RECT()
                if not user32.GetCursorPos(ctypes.byref(pt0)):
                    return
                if not user32.GetWindowRect(hwnd, ctypes.byref(rect0)):
                    return

                try:
                    dpi = int(user32.GetDpiForWindow(hwnd)) or 96
                except Exception:
                    dpi = 96
                scale = dpi / 96.0
                min_w = max(640, int(round(840 * scale)))
                min_h = max(460, int(round(600 * scale)))

                SWP_NOZORDER = 0x0004
                SWP_NOACTIVATE = 0x0010
                VK_LBUTTON = 0x01

                self._main_maximized = False
                last_geom = (
                    rect0.left,
                    rect0.top,
                    rect0.right - rect0.left,
                    rect0.bottom - rect0.top,
                )
                deadline = time.monotonic() + 20.0
                while time.monotonic() < deadline and not self.quitting:
                    if not (user32.GetAsyncKeyState(VK_LBUTTON) & 0x8000):
                        break
                    pt = _POINT()
                    if not user32.GetCursorPos(ctypes.byref(pt)):
                        break
                    dx = pt.x - pt0.x
                    dy = pt.y - pt0.y

                    left = rect0.left
                    top = rect0.top
                    right = rect0.right
                    bottom = rect0.bottom

                    if "e" in edge:
                        right = max(left + min_w, rect0.right + dx)
                    if "w" in edge:
                        left = min(right - min_w, rect0.left + dx)
                    if "s" in edge:
                        bottom = max(top + min_h, rect0.bottom + dy)
                    if "n" in edge:
                        top = min(bottom - min_h, rect0.top + dy)

                    geom = (left, top, right - left, bottom - top)
                    if geom != last_geom:
                        user32.SetWindowPos(
                            hwnd, 0, geom[0], geom[1], geom[2], geom[3], SWP_NOZORDER | SWP_NOACTIVATE
                        )
                        last_geom = geom
                    time.sleep(0.008)

                # Windows Aero Snap: dragging top border to screen top (or bottom border to taskbar) snaps top+bottom!
                wa = _get_monitor_work_area(hwnd)
                if wa and ("n" in edge or "s" in edge):
                    wa_l, wa_t, wa_r, wa_b = wa
                    snap_margin = max(12, int(round(14 * scale)))
                    final_l, final_t, final_w, final_h = last_geom
                    if ("n" in edge and final_t <= wa_t + snap_margin) or (
                        "s" in edge and (final_t + final_h) >= wa_b - snap_margin
                    ):
                        if not self._vert_snapped:
                            self._pre_snap_vbounds = (rect0.top, rect0.bottom - rect0.top)
                        user32.SetWindowPos(
                            hwnd,
                            0,
                            final_l,
                            wa_t,
                            final_w,
                            max(min_h, wa_b - wa_t),
                            SWP_NOZORDER | SWP_NOACTIVATE,
                        )
                        self._vert_snapped = True
                    else:
                        self._vert_snapped = False
            except Exception:
                pass
            finally:
                self._resize_lock.release()

        threading.Thread(target=_worker, name="KeepFocusResize", daemon=True).start()

    def begin_move_main(self) -> None:
        """Smooth native Win32 120Hz window drag with sticky vertical-snap horizontal rail gliding."""
        if not self.main_win:
            return
        hwnd = _resolve_win_hwnd(self.main_win, self.main_title)
        if not hwnd:
            return

        def _worker() -> None:
            if not self._resize_lock.acquire(blocking=False):
                return
            try:
                user32 = ctypes.windll.user32

                class _POINT(ctypes.Structure):
                    _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]

                class _RECT(ctypes.Structure):
                    _fields_ = [
                        ("left", ctypes.c_long),
                        ("top", ctypes.c_long),
                        ("right", ctypes.c_long),
                        ("bottom", ctypes.c_long),
                    ]

                pt0 = _POINT()
                rect0 = _RECT()
                if not user32.GetCursorPos(ctypes.byref(pt0)):
                    return
                if not user32.GetWindowRect(hwnd, ctypes.byref(rect0)):
                    return

                try:
                    dpi = int(user32.GetDpiForWindow(hwnd)) or 96
                except Exception:
                    dpi = 96
                scale = dpi / 96.0
                pull_out_px = max(36, int(round(46 * scale)))
                top_magnet_px = max(8, int(round(10 * scale)))

                SWP_NOZORDER = 0x0004
                SWP_NOACTIVATE = 0x0010
                VK_LBUTTON = 0x01

                w0 = max(400, rect0.right - rect0.left)
                h0 = max(300, rect0.bottom - rect0.top)
                wa = _get_monitor_work_area(hwnd)
                is_vert_snapped = self._vert_snapped
                if wa and not self._main_maximized:
                    wa_l, wa_t, wa_r, wa_b = wa
                    if rect0.top <= wa_t + 6 and rect0.bottom >= wa_b - 6:
                        is_vert_snapped = True
                        self._vert_snapped = True

                cur_left, cur_top, cur_w, cur_h = rect0.left, rect0.top, w0, h0
                anchor_x = pt0.x - rect0.left
                anchor_y = pt0.y - rect0.top
                started_drag = False
                last_geom = (cur_left, cur_top, cur_w, cur_h)

                deadline = time.monotonic() + 25.0
                while time.monotonic() < deadline and not self.quitting:
                    if not (user32.GetAsyncKeyState(VK_LBUTTON) & 0x8000):
                        break
                    pt = _POINT()
                    if not user32.GetCursorPos(ctypes.byref(pt)):
                        break
                    dx = pt.x - pt0.x
                    dy = pt.y - pt0.y
                    if not started_drag:
                        if abs(dx) < 3 and abs(dy) < 3:
                            time.sleep(0.008)
                            continue
                        started_drag = True

                    # Un-maximize smoothly if dragged away while full maximized
                    if self._main_maximized:
                        if abs(dx) > 10 or abs(dy) > 10:
                            self._main_maximized = False
                            if self._main_normal_rect:
                                _, _, nw, nh = self._main_normal_rect
                            else:
                                nw, nh = int(1120 * scale), int(760 * scale)
                            ratio = max(0.15, min(0.85, anchor_x / float(max(1, cur_w))))
                            cur_w, cur_h = nw, nh
                            anchor_x = int(nw * ratio)
                            anchor_y = min(anchor_y, int(34 * scale))
                            is_vert_snapped = False
                            self._vert_snapped = False
                        else:
                            time.sleep(0.008)
                            continue

                    wa = _get_monitor_work_area(hwnd) or wa
                    if is_vert_snapped and wa:
                        wa_l, wa_t, wa_r, wa_b = wa
                        if dy >= pull_out_px:
                            # User intentionally pulled downward -> detach from top/bottom rail
                            is_vert_snapped = False
                            self._vert_snapped = False
                            if self._pre_snap_vbounds:
                                cur_h = max(int(600 * scale), self._pre_snap_vbounds[1])
                            else:
                                cur_h = max(int(600 * scale), int(round(740 * scale)))
                            anchor_y = min(anchor_y, int(28 * scale))
                            new_left = pt.x - anchor_x
                            new_top = pt.y - anchor_y
                        else:
                            # Sticky horizontal rail: stay snapped cleanly to top & bottom work-area edges!
                            new_left = pt.x - anchor_x
                            new_top = wa_t
                            cur_h = max(int(600 * scale), wa_b - wa_t)
                    else:
                        new_left = pt.x - anchor_x
                        new_top = pt.y - anchor_y
                        if wa:
                            _, wa_t, _, _ = wa
                            if wa_t - top_magnet_px <= new_top <= wa_t + top_magnet_px:
                                new_top = wa_t

                    geom = (int(new_left), int(new_top), int(cur_w), int(cur_h))
                    if geom != last_geom:
                        user32.SetWindowPos(
                            hwnd, 0, geom[0], geom[1], geom[2], geom[3], SWP_NOZORDER | SWP_NOACTIVATE
                        )
                        last_geom = geom
                    time.sleep(0.008)
            except Exception:
                pass
            finally:
                self._resize_lock.release()

        threading.Thread(target=_worker, name="KeepFocusMove", daemon=True).start()

    def handle_overlay_state(self, ov: Optional[Dict[str, Any]]) -> None:
        if ov is not None:
            self._ensure_overlay_wins()
            self.allow_overlay_close = False
            for cw in self.curtain_wins:
                try:
                    cw.show()
                except Exception:
                    pass
            if self.overlay_win:
                try:
                    self.overlay_win.show()
                except Exception:
                    pass
                threading.Timer(
                    0.12, lambda: _force_foreground_by_title(self.overlay_title, topmost=True)
                ).start()
        else:
            for cw in self.curtain_wins:
                try:
                    cw.hide()
                except Exception:
                    pass
            if self.overlay_win:
                try:
                    self.overlay_win.hide()
                except Exception:
                    pass

    def handle_pills_state(self, visible: bool, count: int, mode: str = "separate") -> None:
        try:
            if not visible or count <= 0:
                if self.pill_win:
                    self.pill_win.hide()
                for swin in self.separate_pill_wins:
                    if swin is not None:
                        swin.hide()
                return

            if mode == "merged":
                for swin in self.separate_pill_wins:
                    if swin is not None:
                        swin.hide()
                pwin = self._ensure_pill_win()
                if pwin:
                    rows = max(1, min(4, count))
                    target_h = 44 * rows + 4
                    pwin.resize(440, target_h)
                    pwin.show()
                    threading.Timer(
                        0.06,
                        lambda: _apply_win32_native_round(pwin, self.pill_title),
                    ).start()
            else:
                if self.pill_win:
                    self.pill_win.hide()
                active_slots = min(count, len(self.separate_pill_wins))
                for idx in range(len(self.separate_pill_wins)):
                    if idx < active_slots:
                        swin = self._ensure_separate_pill_win(idx)
                        if swin is not None:
                            swin.resize(440, 48)
                            swin.show()
                            t_name = f"{self.pill_title} #{idx + 1}"
                            threading.Timer(
                                0.06,
                                lambda w_obj=swin, name=t_name: _apply_win32_native_round(w_obj, name),
                            ).start()
                    else:
                        existing = self.separate_pill_wins[idx]
                        if existing is not None:
                            existing.hide()
        except Exception:
            pass

    def handle_prompt_state(self, prompt: Optional[Dict[str, Any]]) -> None:
        try:
            if prompt is not None:
                pwin = self._ensure_prompt_win()
                if not pwin:
                    return
                is_mid = str(prompt.get("kind") or "") == "mid_check"
                pw, ph = (640, 274) if is_mid else (660, 490)
                screens = webview.screens or []
                primary = screens[0] if screens else None
                sw = primary.width if primary else self._sw
                sh = primary.height if primary else self._sh
                pwin.resize(pw, ph)
                pwin.move(max(40, (sw - pw) // 2), max(40, (sh - ph) // 2))
                pwin.show()
                pwin.restore()
                threading.Timer(
                    0.06,
                    lambda: _apply_win32_native_round(pwin, self.prompt_title),
                ).start()
                threading.Timer(
                    0.12, lambda: _force_foreground_by_title(self.prompt_title, topmost=True)
                ).start()
            else:
                if self.prompt_win:
                    self.prompt_win.hide()
        except Exception:
            pass

    def pick_document_file(self) -> Optional[str]:
        if not self.main_win:
            return None
        try:
            res = self.main_win.create_file_dialog(
                webview.FileDialog.OPEN,
                allow_multiple=False,
                file_types=(
                    "工作计划文档 (*.txt;*.md;*.docx)",
                    "所有文件 (*.*)",
                ),
            )
            if res and len(res) > 0:
                return str(res[0])
        except Exception:
            pass
        return None

    def pick_image_file(self) -> Optional[str]:
        if not self.main_win:
            return None
        try:
            res = self.main_win.create_file_dialog(
                webview.FileDialog.OPEN,
                allow_multiple=False,
                file_types=(
                    "背景图片 (*.png;*.jpg;*.jpeg;*.webp;*.bmp)",
                    "所有文件 (*.*)",
                ),
            )
            if res and len(res) > 0:
                return str(res[0])
        except Exception:
            pass
        return None

    # ── System Tray ───────────────────────────────────────────────────────────
    def _build_tray_image(self) -> Image.Image:
        if self.ico_path and self.ico_path.exists():
            try:
                return Image.open(self.ico_path)
            except Exception:
                pass
        return Image.new("RGBA", (64, 64), (56, 189, 248, 255))

    def _refresh_tray_title(self) -> None:
        if not self.tray_icon:
            return
        try:
            n = len(self.engine.sessions)
            status = "已暂停" if self.engine.global_paused else (f"专注中({n})" if n > 0 else "运行中")
            self.tray_icon.title = f"{APP_NAME} v{APP_VERSION} · 全屏强提醒（{status}）"
        except Exception:
            pass

    def _start_tray(self) -> None:
        def _menu_show(icon, item):
            self.show_main()

        def _menu_pills(icon, item):
            self.engine.set_pills_visible(True)

        def _menu_pause(icon, item):
            self.engine.toggle_global_pause()

        def _menu_demo(icon, item):
            self.engine.trigger_demo_overlay()

        def _menu_update(icon, item):
            self.show_main()
            self.engine.check_updates(silent=False)

        def _menu_quit(icon, item):
            self.quit_app()

        menu = pystray.Menu(
            pystray.MenuItem("打开规划面板", _menu_show, default=True),
            pystray.MenuItem("唤出倒计时浮窗", _menu_pills),
            pystray.MenuItem(
                lambda _: "恢复全局提醒" if self.engine.global_paused else "暂停全局提醒",
                _menu_pause,
            ),
            pystray.MenuItem("测试全屏强提醒", _menu_demo),
            pystray.MenuItem(f"检查更新（当前 v{APP_VERSION}）", _menu_update),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem(f"退出 {APP_NAME}", _menu_quit),
        )
        self.tray_icon = pystray.Icon(
            "KeepFocusTray",
            self._build_tray_image(),
            f"{APP_NAME} v{APP_VERSION} · 全屏强提醒（运行中）",
            menu,
        )
        threading.Thread(target=self.tray_icon.run, name="KeepFocusTray", daemon=True).start()

    def _on_webview_started(self) -> None:
        self._start_tray()
        if not self.start_silent:
            threading.Timer(0.15, lambda: _apply_win32_native_round(self.main_win, self.main_title)).start()
            threading.Timer(0.3, lambda: _apply_win32_window_icon(self.main_title, self.ico_path)).start()
        # Quietly pre-warm ONLY the fullscreen alarm overlay once the app is idle (zero boot/drag contention)
        threading.Timer(8.0, self._ensure_overlay_wins).start()

    def quit_app(self) -> None:
        if self.quitting:
            return
        self.quitting = True
        self.allow_overlay_close = True
        self.engine.stop()
        if self.tray_icon:
            try:
                self.tray_icon.stop()
            except Exception:
                pass
        for win in [
            self.prompt_win,
            self.pill_win,
            *self.separate_pill_wins,
            self.overlay_win,
            *self.curtain_wins,
            self.main_win,
        ]:
            if win is not None:
                try:
                    win.destroy()
                except Exception:
                    pass
        self.server.stop()
        try:
            PORT_FILE.unlink(missing_ok=True)
        except OSError:
            pass

    def run(self) -> int:
        self._create_windows()
        cache_dir = DATA_DIR / "webview_cache"
        try:
            cache_dir.mkdir(parents=True, exist_ok=True)
        except OSError:
            pass
        webview.start(
            func=self._on_webview_started,
            gui="edgechromium",
            debug=False,
            private_mode=False,
            storage_path=str(cache_dir),
        )
        self.quit_app()
        return 0


def run(argv: Optional[List[str]] = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    _set_app_user_model_id()

    mutex_handle = _acquire_single_instance()
    if mutex_handle is None:
        return 0

    start_silent = "--silent" in args
    shell = DesktopShell(start_silent=start_silent)
    try:
        return shell.run()
    finally:
        try:
            if isinstance(mutex_handle, int) and mutex_handle > 1:
                ctypes.windll.kernel32.CloseHandle(mutex_handle)
        except Exception:
            pass


if __name__ == "__main__":
    raise SystemExit(run())
