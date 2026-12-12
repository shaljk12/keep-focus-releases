from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, List, Optional, Tuple

try:
    from PySide6.QtCore import QThread, Signal
except ImportError:  # v2.0 WebView2 frozen build excludes PySide6
    QThread = object  # type: ignore
    Signal = lambda *a, **kw: None  # type: ignore

from version import APP_VERSION, GITHUB_REPO, MANIFEST_FILENAME


USER_AGENT = "KeepFocus-Updater/2.0"


@dataclass
class ReleaseInfo:
    version: str
    notes: str
    exe_url: str
    sha256: str = ""
    release_page: str = f"https://github.com/{GITHUB_REPO}/releases/latest"


def parse_version(ver: str) -> Tuple[int, ...]:
    cleaned = ver.strip().lstrip("vV")
    parts: List[int] = []
    for p in cleaned.split("."):
        digits = "".join(ch for ch in p if ch.isdigit())
        parts.append(int(digits) if digits else 0)
    return tuple(parts) or (0,)


def is_newer_version(remote_ver: str, local_ver: str = APP_VERSION) -> bool:
    r = parse_version(remote_ver)
    l = parse_version(local_ver)
    max_len = max(len(r), len(l))
    r_pad = r + (0,) * (max_len - len(r))
    l_pad = l + (0,) * (max_len - len(l))
    return r_pad > l_pad


def _manifest_urls() -> List[str]:
    raw_url = f"https://raw.githubusercontent.com/{GITHUB_REPO}/main/{MANIFEST_FILENAME}"
    return [
        raw_url,
        f"https://gh-proxy.com/{raw_url}",
        f"https://ghfast.top/{raw_url}",
        f"https://cdn.jsdelivr.net/gh/{GITHUB_REPO}@main/{MANIFEST_FILENAME}",
    ]


def _download_candidates(exe_url: str) -> List[str]:
    if "github.com/" in exe_url:
        return [
            f"https://gh-proxy.com/{exe_url}",
            f"https://ghfast.top/{exe_url}",
            exe_url,
        ]
    return [exe_url]


def fetch_latest_release(timeout_sec: int = 8) -> ReleaseInfo:
    last_err: Optional[Exception] = None
    for url in _manifest_urls():
        try:
            req = urllib.request.Request(
                url,
                headers={
                    "User-Agent": USER_AGENT,
                    "Cache-Control": "no-cache",
                },
            )
            with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            if not isinstance(data, dict) or not data.get("version") or not data.get("exe_url"):
                raise ValueError("version.json 格式无效")
            return ReleaseInfo(
                version=str(data["version"]).strip().lstrip("vV"),
                notes=str(data.get("notes", "")).strip(),
                exe_url=str(data["exe_url"]).strip(),
                sha256=str(data.get("sha256", "")).strip().lower(),
                release_page=str(
                    data.get("release_page")
                    or f"https://github.com/{GITHUB_REPO}/releases/latest"
                ),
            )
        except Exception as exc:
            last_err = exc
            continue
    raise RuntimeError(f"无法连接更新服务器（可能受当前网络限制）：{last_err}")


def download_update_exe(
    info: ReleaseInfo,
    progress_cb: Optional[Callable[[int, int], None]] = None,
    cancel_check: Optional[Callable[[], bool]] = None,
) -> Path:
    dest_path = Path(tempfile.gettempdir()) / f"KeepFocus_v{info.version}.exe"
    last_err: Optional[Exception] = None

    for url in _download_candidates(info.exe_url):
        tmp_path = Path(tempfile.gettempdir()) / f"KeepFocus_v{info.version}.part"
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=25) as resp:
                total = int(resp.headers.get("Content-Length") or 0)
                downloaded = 0
                hasher = hashlib.sha256()
                first_chunk = b""

                with open(tmp_path, "wb") as f:
                    while True:
                        if cancel_check and cancel_check():
                            raise InterruptedError("用户取消了下载")
                        chunk = resp.read(65536)
                        if not chunk:
                            break
                        if not first_chunk:
                            first_chunk = chunk[:2]
                            if first_chunk != b"MZ":
                                raise ValueError("下载内容不是有效的 Windows 可执行文件")
                        f.write(chunk)
                        hasher.update(chunk)
                        downloaded += len(chunk)
                        if progress_cb:
                            progress_cb(downloaded, total)

            if downloaded < 1024 * 1024:
                raise ValueError("下载的文件体积异常偏小")
            if info.sha256 and hasher.hexdigest().lower() != info.sha256:
                raise ValueError("文件 SHA-256 校验不匹配")

            os.replace(tmp_path, dest_path)
            return dest_path
        except InterruptedError:
            if tmp_path.exists():
                try:
                    tmp_path.unlink()
                except OSError:
                    pass
            raise
        except Exception as exc:
            last_err = exc
            if tmp_path.exists():
                try:
                    tmp_path.unlink()
                except OSError:
                    pass
            continue

    raise RuntimeError(f"下载更新失败，所有线路均不可用：{last_err}")


def launch_self_replace_and_restart(new_exe_path: Path) -> None:
    """
    When running as frozen exe, spawn a hidden helper .bat that waits for this
    process to exit, atomically replaces the current exe, and relaunches it.
    """
    if not getattr(sys, "frozen", False):
        raise RuntimeError("当前为源码开发模式，请运行打包后的独立 .exe 使用自动替换更新。")

    current_exe = Path(sys.executable).resolve()
    bat_path = Path(tempfile.gettempdir()) / "keepfocus_apply_update.bat"
    script = (
        "@echo off\r\n"
        "chcp 65001 >nul\r\n"
        "set /a tries=0\r\n"
        ":wait_loop\r\n"
        "ping 127.0.0.1 -n 2 >nul\r\n"
        f'move /y "{new_exe_path}" "{current_exe}" >nul 2>&1\r\n'
        "if errorlevel 1 (\r\n"
        "  set /a tries+=1\r\n"
        "  if %tries% LSS 25 goto wait_loop\r\n"
        "  exit /b 1\r\n"
        ")\r\n"
        f'start "" "{current_exe}"\r\n'
        'del "%~f0"\r\n'
    )
    bat_path.write_text(script, encoding="utf-8")

    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    subprocess.Popen(
        ["cmd.exe", "/c", str(bat_path)],
        creationflags=creationflags,
        close_fds=True,
    )


class UpdateCheckThread(QThread):
    found_update = Signal(object)   # ReleaseInfo
    up_to_date = Signal(str)        # current version
    failed = Signal(str)            # error message

    def __init__(self, silent: bool = True, parent=None) -> None:
        super().__init__(parent)
        self.silent = silent

    def run(self) -> None:
        try:
            info = fetch_latest_release()
            if is_newer_version(info.version, APP_VERSION):
                self.found_update.emit(info)
            else:
                self.up_to_date.emit(APP_VERSION)
        except Exception as exc:
            self.failed.emit(str(exc))


class UpdateDownloadThread(QThread):
    progress = Signal(int, int)   # downloaded_bytes, total_bytes
    finished_ok = Signal(str)     # downloaded exe path
    failed = Signal(str)

    def __init__(self, info: ReleaseInfo, parent=None) -> None:
        super().__init__(parent)
        self.info = info
        self._cancelled = False

    def cancel(self) -> None:
        self._cancelled = True

    def run(self) -> None:
        try:
            path = download_update_exe(
                self.info,
                progress_cb=lambda d, t: self.progress.emit(d, t),
                cancel_check=lambda: self._cancelled,
            )
            self.finished_ok.emit(str(path))
        except Exception as exc:
            self.failed.emit(str(exc))
