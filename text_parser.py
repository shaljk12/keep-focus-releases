from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import List, Optional, Tuple


@dataclass
class ParsedTask:
    title: str
    note: str = ""
    suggested_start: str = ""   # HH:MM if found inline
    suggested_end: str = ""     # HH:MM if found inline
    source_date: str = ""       # YYYY-MM-DD if a date header preceded it


# Matches headers like "11.9工作:", "11.17回家工作：", "12月7日工作:", "2026-12-07 工作："
_DATE_HEADER_RE = re.compile(
    r"^\s*(?:(?P<year>20\d{2})\s*[-/.年]\s*)?"
    r"(?P<month>1[0-2]|0?[1-9])\s*[./月-]\s*(?P<day>3[01]|[12]\d|0?[1-9])\s*日?"
    r"(?P<label>[^:\n：]{0,16})\s*[:：]?\s*$"
)

# Matches numbered or bulleted items like "1.xxx", "1、xxx", "1) xxx", "(1) xxx", "① xxx", "- xxx"
_ITEM_PREFIX_RE = re.compile(
    r"^\s*(?:"
    r"\d{1,2}\s*[\.、\)）]\s*"
    r"|[\(（]\d{1,2}[\)）]\s*"
    r"|[一二三四五六七八九十]{1,2}\s*[、\.．]\s*"
    r"|[①②③④⑤⑥⑦⑧⑨⑩]\s*"
    r"|[-•·*]\s+"
    r")(?P<body>.+?)\s*$"
)

# Matches trailing parentheses note like "整理会议纪要（补充行动项）"
_TRAILING_NOTE_RE = re.compile(
    r"^(?P<main>.+?)\s*[（(](?P<note>[^()（）]{2,120})[）)]\s*$"
)

# Matches inline time range like "14:00-15:30 xxx" or "9:30~10:15 xxx"
_INLINE_RANGE_RE = re.compile(
    r"^(?P<sh>[01]?\d|2[0-3])[:：](?P<sm>[0-5]\d)\s*[-~—至到]\s*"
    r"(?P<eh>[01]?\d|2[0-3])[:：](?P<em>[0-5]\d)\s*(?P<rest>.+)$"
)

# Matches inline single time like "14:30 xxx"
_INLINE_SINGLE_TIME_RE = re.compile(
    r"^(?P<sh>[01]?\d|2[0-3])[:：](?P<sm>[0-5]\d)\s+(?P<rest>.+)$"
)

# WeChat chat timestamp separator lines like "11月10日 18:59" or "2026年12月7日 20:30"
_CHAT_TIMESTAMP_RE = re.compile(
    r"^\s*(?:20\d{2}年)?\s*\d{1,2}月\d{1,2}日\s+\d{1,2}:\d{2}\s*$"
)


def read_document_text(file_path: str | Path) -> str:
    path = Path(file_path)
    suffix = path.suffix.lower()
    if suffix == ".docx":
        try:
            from docx import Document  # type: ignore
        except ImportError as exc:
            raise RuntimeError("未安装 python-docx，无法读取 .docx 文件。") from exc
        doc = Document(str(path))
        lines: List[str] = []
        for p in doc.paragraphs:
            if p.text.strip():
                lines.append(p.text.strip())
        # Also include simple table rows if user placed tasks in a table
        for table in doc.tables:
            for row in table.rows:
                cells = [c.text.strip() for c in row.cells if c.text.strip()]
                if cells:
                    lines.append(" ".join(cells))
        return "\n".join(lines)

    # Plain text / markdown with graceful encoding fallback
    raw_bytes = path.read_bytes()
    for enc in ("utf-8-sig", "utf-8", "gb18030", "gbk"):
        try:
            return raw_bytes.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw_bytes.decode("utf-8", errors="replace")


def _try_parse_date_header(line: str, default_year: int) -> Optional[str]:
    m = _DATE_HEADER_RE.match(line)
    if not m:
        return None
    label = (m.group("label") or "").strip()
    # Avoid misclassifying a numbered task like "1.2倍速看视频" as Jan 2 header:
    # A genuine date header usually has empty label, ends with colon, or contains 工作/计划/任务/安排/日程/回家/待办
    has_colon = line.rstrip().endswith((":", "："))
    header_keywords = ("工作", "计划", "任务", "安排", "日程", "待办", "回家", "清单", "todo", "TODO")
    is_header_word = any(kw in label for kw in header_keywords) or label == ""
    if not has_colon and not is_header_word:
        return None

    year = int(m.group("year")) if m.group("year") else default_year
    month = int(m.group("month"))
    day = int(m.group("day"))
    try:
        return date(year, month, day).strftime("%Y-%m-%d")
    except ValueError:
        return None


def _clean_task_fields(raw_body: str, source_date: str) -> ParsedTask:
    text = raw_body.strip()
    start_str = ""
    end_str = ""

    m_range = _INLINE_RANGE_RE.match(text)
    if m_range:
        start_str = f"{int(m_range.group('sh')):02d}:{int(m_range.group('sm')):02d}"
        end_str = f"{int(m_range.group('eh')):02d}:{int(m_range.group('em')):02d}"
        text = m_range.group("rest").strip()
    else:
        m_single = _INLINE_SINGLE_TIME_RE.match(text)
        if m_single:
            start_str = f"{int(m_single.group('sh')):02d}:{int(m_single.group('sm')):02d}"
            text = m_single.group("rest").strip()

    note = ""
    m_note = _TRAILING_NOTE_RE.match(text)
    if m_note:
        main_part = m_note.group("main").strip()
        note_part = m_note.group("note").strip()
        if len(main_part) >= 2:
            text = main_part
            note = note_part

    return ParsedTask(
        title=text,
        note=note,
        suggested_start=start_str,
        suggested_end=end_str,
        source_date=source_date,
    )


def parse_task_text(text: str, default_year: Optional[int] = None) -> Tuple[List[ParsedTask], Optional[str]]:
    """
    Parses pasted text / document content into a list of ParsedTask items.
    Returns (tasks, detected_date_if_single_or_latest).
    """
    year = default_year or date.today().year
    raw_lines = [ln.strip() for ln in text.replace("\r\n", "\n").replace("\r", "\n").split("\n")]

    # First pass: check whether numbered/bulleted items exist
    has_prefixed_items = any(_ITEM_PREFIX_RE.match(ln) for ln in raw_lines if ln)

    results: List[ParsedTask] = []
    current_date = ""
    detected_dates: List[str] = []

    for ln in raw_lines:
        if not ln:
            continue
        if _CHAT_TIMESTAMP_RE.match(ln):
            continue

        # Check date header line (e.g., "11.10工作:")
        hdr_date = _try_parse_date_header(ln, year)
        if hdr_date is not None:
            current_date = hdr_date
            if hdr_date not in detected_dates:
                detected_dates.append(hdr_date)
            continue

        # Skip pure section headers ending with ":" that aren't items (e.g. "今日工作:")
        if ln.endswith((":", "：")) and len(ln) <= 14 and not _ITEM_PREFIX_RE.match(ln):
            continue

        m_item = _ITEM_PREFIX_RE.match(ln)
        if m_item:
            body = m_item.group("body").strip()
            if body:
                results.append(_clean_task_fields(body, current_date))
        elif has_prefixed_items and results:
            # Wrapped continuation line belonging to the previous numbered item
            prev = results[-1]
            merged = (prev.title + (f"（{prev.note}）" if prev.note else "")) + ln
            results[-1] = _clean_task_fields(merged, prev.source_date)
        else:
            # Plain unnumbered list: one line = one task
            results.append(_clean_task_fields(ln, current_date))

    detected = detected_dates[-1] if len(detected_dates) == 1 else (detected_dates[0] if detected_dates else None)
    return results, detected
