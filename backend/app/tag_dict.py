from __future__ import annotations

import csv
import re
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .config import BUILTIN_DICT_DIR, DICT_DIR

_LEADING_DIGITS_RE = re.compile(r"^\d+(?=(?:超高|高|低)分辨率)")
_TRAILING_NSFW_MARKER_RE = re.compile(r"\|禁$")
_ALIAS_SPLIT_RE = re.compile(r"[|、]+")
_OUTER_PARENS_RE = re.compile(r"^[（(](.+)[）)]$")


@dataclass(frozen=True, slots=True)
class DictEntry:
    tag: str                          # Display tag with spaces (e.g. "long hair")
    tag_lower: str                    # Lowercased space form
    raw_lower: str                    # Lowercased underscore form (e.g. "long_hair")
    zh: str                           # Concise primary Chinese label (may be "" for EN-only tags)
    zh_all: str                       # Cleaned full Chinese aliases (e.g. "长发|齐腰")
    zh_lower: str                     # Lowercased zh_all for substring search
    zh_parts_lower: tuple[str, ...]   # Lowercased individual alias segments for exact/prefix search
    rank: int                         # Popularity rank (0 = most frequent)


def _clean_zh(raw_zh: str) -> tuple[str, str, tuple[str, ...]]:
    """Return (primary_concise_zh, cleaned_full_zh, lowercased_parts)."""
    text = raw_zh.strip()
    if not text:
        return "", "", ()
    parts: list[str] = []
    index_parts: list[str] = []
    for seg in text.split("|"):
        s = seg.strip()
        if not s or s == "禁":
            continue
        s = _LEADING_DIGITS_RE.sub("", s).strip()
        if s and s not in parts:
            parts.append(s)
        for sub in _ALIAS_SPLIT_RE.split(s):
            sub_clean = sub.strip()
            if not sub_clean or sub_clean == "禁":
                continue
            low = sub_clean.lower()
            if low not in index_parts:
                index_parts.append(low)
            m = _OUTER_PARENS_RE.match(sub_clean)
            if m:
                inner = m.group(1).strip().lower()
                if inner and inner not in index_parts:
                    index_parts.append(inner)
    if not parts:
        cleaned = _TRAILING_NSFW_MARKER_RE.sub("", text).strip()
        if not cleaned:
            return "", "", ()
        return cleaned, cleaned, (cleaned.lower(),)
    return parts[0], "|".join(parts), tuple(index_parts)


class TagDictionary:
    """
    100% offline local Danbooru EN <-> ZH tag dictionary.
    Loads user override CSVs (`data/dict/`) first, then built-in CSVs (`backend/app/assets/dict/`).
    Supports:
      - 2-column CSV: tag,zh_translation (empty zh is retained for English autocomplete)
      - 4-column CSV: tag,category,post_count,zh_or_aliases
    """

    def __init__(self, dict_dirs: list[Path] | None = None) -> None:
        self.dict_dirs = dict_dirs or [DICT_DIR, BUILTIN_DICT_DIR]
        self._lock = threading.RLock()
        self._loaded = False
        self._entries: list[DictEntry] = []
        self._by_key: dict[str, DictEntry] = {}
        self._by_zh_exact: dict[str, list[DictEntry]] = {}
        self._files: list[str] = []

    def _ensure_loaded(self) -> None:
        if self._loaded:
            return
        with self._lock:
            if self._loaded:
                return
            self._load_unlocked()

    def reload(self) -> dict[str, Any]:
        with self._lock:
            self._loaded = False
            self._load_unlocked()
            return self.status()

    def _load_unlocked(self) -> None:
        entries: list[DictEntry] = []
        by_key: dict[str, DictEntry] = {}
        by_zh_exact: dict[str, list[DictEntry]] = {}
        loaded_files: list[str] = []

        rank = 0
        for d in self.dict_dirs:
            if not d.exists() or not d.is_dir():
                continue
            csv_files = sorted(d.glob("*.csv"))
            for csv_path in csv_files:
                try:
                    with csv_path.open("r", encoding="utf-8-sig", errors="replace", newline="") as f:
                        reader = csv.reader(f)
                        file_added = 0
                        for row in reader:
                            if not row:
                                continue
                            raw_tag = row[0].strip()
                            if not raw_tag or raw_tag.startswith("#"):
                                continue
                            # Support 1-col (EN-only), 2-col (tag, zh), and 4-col (tag, cat, count, zh)
                            if len(row) >= 4 and row[1].strip().isdigit() and row[2].strip().isdigit():
                                raw_zh = row[3].strip()
                            elif len(row) >= 2:
                                raw_zh = row[1].strip()
                            else:
                                raw_zh = ""

                            primary_zh, all_zh, parts_lower = _clean_zh(raw_zh)
                            display_tag = raw_tag.replace("_", " ").strip()
                            tag_lower = display_tag.lower()
                            raw_lower = raw_tag.lower()
                            if not tag_lower or tag_lower in by_key:
                                continue

                            entry = DictEntry(
                                tag=display_tag,
                                tag_lower=tag_lower,
                                raw_lower=raw_lower,
                                zh=primary_zh,
                                zh_all=all_zh,
                                zh_lower=all_zh.lower(),
                                zh_parts_lower=parts_lower,
                                rank=rank,
                            )
                            entries.append(entry)
                            by_key[tag_lower] = entry
                            if raw_lower != tag_lower:
                                by_key[raw_lower] = entry
                            for part in parts_lower:
                                bucket = by_zh_exact.get(part)
                                if bucket is None:
                                    by_zh_exact[part] = [entry]
                                elif len(bucket) < 16:
                                    bucket.append(entry)
                            rank += 1
                            file_added += 1
                        if file_added > 0:
                            loaded_files.append(csv_path.name)
                except Exception:
                    continue

        self._entries = entries
        self._by_key = by_key
        self._by_zh_exact = by_zh_exact
        self._files = loaded_files
        self._loaded = True

    def status(self) -> dict[str, Any]:
        self._ensure_loaded()
        return {
            "loaded": len(self._entries) > 0,
            "entry_count": len(self._entries),
            "files": list(self._files),
            "dict_dir": str(BUILTIN_DICT_DIR),
            "user_dict_dir": str(DICT_DIR),
        }

    def lookup(self, text: str) -> str:
        """Return concise Chinese label for an English tag, or '' if not found."""
        self._ensure_loaded()
        key = text.strip().lower()
        if not key:
            return ""
        entry = self._by_key.get(key)
        if entry:
            return entry.zh
        alt = key.replace("_", " ") if "_" in key else key.replace(" ", "_")
        entry = self._by_key.get(alt)
        return entry.zh if entry else ""

    def lookup_batch(self, texts: list[str]) -> dict[str, str]:
        self._ensure_loaded()
        out: dict[str, str] = {}
        for t in texts:
            zh = self.lookup(t)
            if zh:
                out[t] = zh
        return out

    def search(self, query: str, limit: int = 15) -> list[dict[str, Any]]:
        """
        Fast offline bidirectional search (English or Chinese).
        Ranked by: O(1) exact match -> prefix match -> substring match, tie-broken by Danbooru popularity.
        """
        self._ensure_loaded()
        q = query.strip().lower()
        if not q or not self._entries:
            return []

        q_space = q.replace("_", " ")
        q_under = q.replace(" ", "_")
        cap = max(1, min(int(limit), 50))
        is_cjk = any("\u4e00" <= ch <= "\u9fff" for ch in q)

        exact: list[DictEntry] = []
        seen_tags: set[str] = set()

        # 1. O(1) exact matches first so low-frequency exact hits are never missed
        if is_cjk:
            for e in self._by_zh_exact.get(q, ()):
                if e.tag_lower not in seen_tags:
                    seen_tags.add(e.tag_lower)
                    exact.append(e)
        else:
            for key in (q_space, q_under):
                e = self._by_key.get(key)
                if e and e.tag_lower not in seen_tags:
                    seen_tags.add(e.tag_lower)
                    exact.append(e)
            for e in self._by_zh_exact.get(q, ()):
                if e.tag_lower not in seen_tags:
                    seen_tags.add(e.tag_lower)
                    exact.append(e)

        prefix: list[DictEntry] = []
        contains: list[DictEntry] = []

        # 2. Scan frequency-ordered entries for prefix & substring matches
        for e in self._entries:
            if e.tag_lower in seen_tags:
                continue
            if is_cjk:
                if not e.zh_lower:
                    continue
                if any(part.startswith(q) for part in e.zh_parts_lower):
                    prefix.append(e)
                elif q in e.zh_lower:
                    contains.append(e)
            else:
                if e.tag_lower.startswith(q_space) or e.raw_lower.startswith(q_under):
                    prefix.append(e)
                elif q_space in e.tag_lower or (e.zh_lower and q in e.zh_lower):
                    contains.append(e)

            # Safe early exit: exact matches were already collected in O(1),
            # so once prefix alone fills the remaining cap, no lower-frequency item can rank higher.
            if len(exact) + len(prefix) >= cap:
                break

        merged = (exact + prefix + contains)[:cap]
        return [
            {
                "tag": e.tag,
                "zh": e.zh,
                "zh_all": e.zh_all,
                "rank": e.rank,
            }
            for e in merged
        ]


tag_dictionary = TagDictionary()
