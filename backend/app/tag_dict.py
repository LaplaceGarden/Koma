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


@dataclass(frozen=True, slots=True)
class DictEntry:
    tag: str          # Display tag with spaces (e.g. "long hair")
    tag_lower: str    # Lowercased space form
    raw_lower: str    # Lowercased underscore form (e.g. "long_hair")
    zh: str           # Concise primary Chinese label (e.g. "长发")
    zh_all: str       # Cleaned full Chinese aliases for search (e.g. "长发|齐腰")
    zh_lower: str     # Lowercased zh_all for search
    rank: int         # Popularity rank (0 = most frequent)


def _clean_zh(raw_zh: str) -> tuple[str, str]:
    """Return (primary_concise_zh, cleaned_full_zh)."""
    text = raw_zh.strip()
    if not text:
        return "", ""
    parts: list[str] = []
    for seg in text.split("|"):
        s = seg.strip()
        if not s or s == "禁":
            continue
        s = _LEADING_DIGITS_RE.sub("", s).strip()
        if s and s not in parts:
            parts.append(s)
    if not parts:
        cleaned = _TRAILING_NSFW_MARKER_RE.sub("", text).strip()
        return cleaned, cleaned
    return parts[0], "|".join(parts)


class TagDictionary:
    """
    100% offline local Danbooru EN <-> ZH tag dictionary.
    Loads CSV files placed under `data/dict/` (gitignored).
    Supports:
      - 2-column CSV: tag,zh_translation
      - 4-column CSV: tag,category,post_count,zh_or_aliases
    """

    def __init__(self, dict_dirs: list[Path] | None = None) -> None:
        # Load user override CSVs (data/dict) first, then built-in dictionary (backend/app/assets/dict)
        self.dict_dirs = dict_dirs or [DICT_DIR, BUILTIN_DICT_DIR]
        self._lock = threading.RLock()
        self._loaded = False
        self._entries: list[DictEntry] = []
        self._by_key: dict[str, DictEntry] = {}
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
                            if len(row) < 2:
                                continue
                            raw_tag = row[0].strip()
                            if not raw_tag or raw_tag.startswith("#"):
                                continue
                            # Support 2-col (tag, zh) and 4-col (tag, cat, count, zh)
                            if len(row) >= 4 and row[1].strip().isdigit() and row[2].strip().isdigit():
                                raw_zh = row[3].strip()
                            else:
                                raw_zh = row[1].strip()
                            primary_zh, all_zh = _clean_zh(raw_zh)
                            if not primary_zh:
                                continue

                            display_tag = raw_tag.replace("_", " ").strip()
                            tag_lower = display_tag.lower()
                            raw_lower = raw_tag.lower()
                            if tag_lower in by_key:
                                continue

                            entry = DictEntry(
                                tag=display_tag,
                                tag_lower=tag_lower,
                                raw_lower=raw_lower,
                                zh=primary_zh,
                                zh_all=all_zh,
                                zh_lower=all_zh.lower(),
                                rank=rank,
                            )
                            entries.append(entry)
                            by_key[tag_lower] = entry
                            if raw_lower != tag_lower:
                                by_key[raw_lower] = entry
                            rank += 1
                            file_added += 1
                        if file_added > 0:
                            loaded_files.append(csv_path.name)
                except Exception:
                    continue

        self._entries = entries
        self._by_key = by_key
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
        Ranked by: exact match -> prefix match -> substring match, tie-broken by Danbooru popularity.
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
        prefix: list[DictEntry] = []
        contains: list[DictEntry] = []

        # Since _entries is already sorted by frequency rank, collecting in order keeps popularity ranking!
        for e in self._entries:
            if is_cjk:
                if e.zh == q or q in e.zh_all.split("|"):
                    exact.append(e)
                elif e.zh.startswith(q):
                    prefix.append(e)
                elif q in e.zh_lower:
                    contains.append(e)
            else:
                if e.tag_lower == q_space or e.raw_lower == q_under:
                    exact.append(e)
                elif e.tag_lower.startswith(q_space) or e.raw_lower.startswith(q_under):
                    prefix.append(e)
                elif q_space in e.tag_lower or q in e.zh_lower:
                    contains.append(e)

            # Early exit once we have plenty of high-frequency prefix + exact hits
            if len(exact) + len(prefix) >= cap * 2 and len(contains) >= cap:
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
