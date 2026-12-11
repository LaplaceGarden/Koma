from __future__ import annotations

import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.comfy_client import _should_bypass_proxy
from app.metadata_parser import _extract_a1111_parameters
from app.schemas import GenerateRequest
from app.tag_dict import tag_dictionary


def test_tag_dictionary_full_coverage_and_ranking() -> None:
    st = tag_dictionary.status()
    assert st["loaded"] is True
    # Includes both translated (~98k) and pure-English (~52k) Danbooru tags
    assert st["entry_count"] > 145000, f"Unexpected entry_count: {st['entry_count']}"

    for en_only in ("black shoes", "black hat", "see-through clothes", "hand on own hip"):
        hits = tag_dictionary.search(en_only, 3)
        assert hits and hits[0]["tag"] == en_only, f"Missing EN-only tag {en_only}: {hits}"

    for short_exact in ("pin", "w", "no"):
        hits = tag_dictionary.search(short_exact, 5)
        assert hits and hits[0]["tag"] == short_exact, f"Exact match not #1 for {short_exact}: {hits}"

    bi_hits = tag_dictionary.search("碧", 10)
    assert any(h["tag"] == "blue eyes" for h in bi_hits), f"Alias prefix missed blue eyes: {bi_hits}"

    tshirt_hits = tag_dictionary.search("T恤", 5)
    assert tshirt_hits, "Mixed-case CJK query 'T恤' returned empty"
    ba_hits = tag_dictionary.search("碧蓝档案", 5)
    assert any(h["tag"] == "blue archive" for h in ba_hits), f"Comma-separated alias 碧蓝档案 missed blue archive: {ba_hits}"
    th_hits = tag_dictionary.search("东方Project", 5)
    assert any(h["tag"] == "touhou" for h in th_hits), f"Parenthesized alias 东方Project missed touhou: {th_hits}"
    assert tag_dictionary.lookup("1girl") == "1个女孩"
    assert tag_dictionary.lookup("highres") == "高分辨率"


def test_comfy_proxy_bypass_rules() -> None:
    for local_host in ("127.0.0.1", "localhost", "::1", "192.168.1.100", "172.18.0.2", "10.0.0.5", "workstation.local"):
        assert _should_bypass_proxy(local_host) is True, f"Should bypass proxy for {local_host}"
    for remote_host in ("comfy.example.com", "8.8.8.8"):
        assert _should_bypass_proxy(remote_host) is False, f"Should not bypass proxy for {remote_host}"


def test_a1111_lora_stripping_and_cfg_zero() -> None:
    parsed = _extract_a1111_parameters(
        "masterpiece, 1girl, <lora:my_style:0.8>, solo\n"
        "Negative prompt: lowres\n"
        "Steps: 20, CFG scale: 0, Seed: 42"
    )
    assert len(parsed["loras"]) == 1
    assert parsed["loras"][0]["name"] == "my_style"
    assert "<lora:" not in parsed["prompt"]
    assert "1girl" in parsed["prompt"] and "solo" in parsed["prompt"]

    req = GenerateRequest(cfg=0.0)
    assert req.cfg == 0.0


if __name__ == "__main__":
    test_tag_dictionary_full_coverage_and_ranking()
    test_comfy_proxy_bypass_rules()
    test_a1111_lora_stripping_and_cfg_zero()
    print("ALL TESTS PASSED!")
