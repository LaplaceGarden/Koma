from __future__ import annotations

import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

# Use an isolated temporary data directory for clean test execution
TEST_DATA_DIR = Path(tempfile.mkdtemp(prefix="koma_test_"))
os.environ["KOMA_DATA_DIR"] = str(TEST_DATA_DIR)

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from fastapi.testclient import TestClient  # noqa: E402
from app.main import app  # noqa: E402


def run_all_tests() -> None:
    try:
        with TestClient(app) as client:
            # 1. Health & System status
            r = client.get("/api/health")
            assert r.status_code == 200 and r.json()["status"] == "ok"

            r = client.get("/api/system/status")
            assert r.status_code == 200
            status = r.json()
            assert status["counts"]["categories"] >= 8
            assert status["counts"]["tags"] >= 40
            print("[PASS] 1. Health & seeded SQLite verified")

            # 2. Categories & Tags CRUD
            r = client.post(
                "/api/tags/categories",
                json={"name": "画师专精", "description": "特定画师测试", "color_token": "pink", "sort_order": 99},
            )
            assert r.status_code == 200, r.text
            cat_id = r.json()["id"]

            r = client.patch(f"/api/tags/categories/{cat_id}", json={"description": "已更新描述"})
            assert r.status_code == 200 and r.json()["description"] == "已更新描述"

            r = client.post(
                "/api/tags",
                json={
                    "category_id": cat_id,
                    "text": "artist:sample_painter",
                    "label_zh": "示例画师",
                    "polarity": "positive",
                    "default_weight": 1.15,
                    "model_hint": "illustrious",
                    "notes": "测试备注",
                    "is_favorite": True,
                },
            )
            assert r.status_code == 200, r.text
            tag_id = r.json()["id"]

            r = client.patch(f"/api/tags/{tag_id}", json={"label_zh": "示例画师(改)", "default_weight": 1.2})
            assert r.status_code == 200 and r.json()["default_weight"] == 1.2

            # Batch parse Booru prompt with weights
            r = client.post(
                "/api/tags/batch-import",
                json={
                    "raw_prompt": "starry night, (glowing petals:1.25), translucent wings, starry night",
                    "category_id": cat_id,
                    "polarity": "positive",
                    "model_hint": "anima",
                },
            )
            assert r.status_code == 200 and r.json()["created"] == 3, r.text

            # Export & delete tag
            exp = client.get("/api/tags/export").json()
            assert len(exp["tags"]) >= 44
            assert client.delete(f"/api/tags/{tag_id}").status_code == 200

            # Safe category deletion migrating tags to first category
            first_cat_id = client.get("/api/tags/categories").json()[0]["id"]
            assert client.delete(f"/api/tags/categories/{cat_id}?move_to_category_id={first_cat_id}").status_code == 200
            print("[PASS] 2. Categories & Prompt Tags CRUD + batch parse + safe migration verified")

            # 3. Workflow builder verification (Illustrious-XL + LoRA & Anima UNET/Qwen)
            r = client.post(
                "/api/generate/preview-workflow",
                json={
                    "model_arch": "illustrious",
                    "checkpoint": "illustriousXL_v10.safetensors",
                    "loras": [{"name": "style_a.safetensors", "strength_model": 0.75, "strength_clip": 0.75, "enabled": True}],
                    "positive_tags": [{"text": "1girl", "weight": 1.0, "muted": False}, {"text": "silver hair", "weight": 1.2, "muted": False}],
                    "negative_tags": [{"text": "lowres", "weight": 1.0, "muted": False}],
                    "steps": 28,
                    "cfg": 6.0,
                },
            )
            assert r.status_code == 200, r.text
            wf_il = r.json()["workflow"]
            classes_il = {node["class_type"] for node in wf_il.values()}
            assert {"CheckpointLoaderSimple", "LoraLoader", "KSampler", "VAEDecode", "SaveImage"} <= classes_il

            r = client.post(
                "/api/generate/preview-workflow",
                json={
                    "model_arch": "anima",
                    "unet_name": "anima_aesthetic_v1.safetensors",
                    "clip_name": "qwen_3_06b_base.safetensors",
                    "clip_type": "qwen_image",
                    "vae_name": "qwen_image_vae.safetensors",
                    "positive_tags": [{"text": "1girl", "weight": 1.0, "muted": False}],
                    "natural_prompt": "A serene night street with neon rain reflections.",
                    "steps": 25,
                    "cfg": 5.0,
                },
            )
            assert r.status_code == 200, r.text
            wf_an = r.json()["workflow"]
            classes_an = {node["class_type"] for node in wf_an.values()}
            assert {"UNETLoader", "CLIPLoader", "VAELoader", "KSampler", "VAEDecode", "SaveImage"} <= classes_an
            print("[PASS] 3. ComfyUI Illustrious-XL & Anima workflow graph builders verified")

            # 4. Sandbox End-to-End Generation + PNG Metadata Roundtrip + Thumbnail Caching
            r = client.post(
                "/api/generate",
                json={
                    "engine": "sandbox",
                    "model_arch": "illustrious",
                    "positive_tags": [
                        {"text": "1girl", "weight": 1.0, "muted": False},
                        {"text": "cherry blossoms", "weight": 1.1, "muted": False},
                    ],
                    "negative_tags": [{"text": "worst quality", "weight": 1.0, "muted": False}],
                    "steps": 12,
                    "cfg": 6.0,
                    "width": 512,
                    "height": 768,
                    "seed": 424242,
                    "batch_size": 1,
                },
            )
            assert r.status_code == 200, r.text
            job_id = r.json()["id"]

            # Wait briefly for async sandbox job to finish
            art_id = None
            for _ in range(40):
                jobs = client.get("/api/generate/jobs?limit=5").json()
                match = next((j for j in jobs if j["id"] == job_id), None)
                if match and match["status"] == "completed":
                    art_id = match["artifact_ids"][0]
                    break
                time.sleep(0.15)
            assert art_id is not None, "Sandbox generation did not complete in time"

            art = client.get(f"/api/artifacts/{art_id}").json()
            assert art["seed"] == "424242"
            assert art["steps"] == 12
            assert "cherry blossoms" in art["prompt"]
            assert art["width"] == 512 and art["height"] == 768

            # Verify original & lazy WebP thumbnail streaming
            img_r = client.get(f"/api/artifacts/{art_id}/image")
            assert img_r.status_code == 200 and len(img_r.content) > 1000
            thumb_r = client.get(f"/api/artifacts/{art_id}/thumb?w=320")
            assert thumb_r.status_code == 200 and thumb_r.headers["content-type"] == "image/webp"
            assert len(thumb_r.content) < len(img_r.content)
            print("[PASS] 4. Sandbox generation, embedded PNG metadata parse, and WebP thumbnail verified")

            # 5. Artifacts Update, Extract Tags, Duplicate Hardlink Dedupe, PNG->WebP with EXIF preservation
            upd = client.patch(
                f"/api/artifacts/{art_id}",
                json={"is_favorite": True, "rating": 5, "notes": "黄金构图", "custom_tags": ["壁纸", "樱花"]},
            )
            assert upd.status_code == 200 and upd.json()["rating"] == 5 and upd.json()["is_favorite"] is True

            # Create an exact physical duplicate in a second zero-copy watched folder to test hardlink dedupe!
            extra_dir = TEST_DATA_DIR / "extra_watch"
            extra_dir.mkdir(parents=True, exist_ok=True)
            dup_copy = extra_dir / "duplicate_copy.png"
            shutil.copy2(art["file_path"], dup_copy)

            wf_resp = client.post("/api/system/folders", json={"name": "外部目录", "path": str(extra_dir)})
            assert wf_resp.status_code == 200, wf_resp.text

            dups = client.get("/api/system/storage/duplicates").json()
            assert len(dups) == 1 and dups[0]["physical_copies"] == 2

            dedupe_res = client.post(
                "/api/system/storage/dedupe",
                json={"mode": "hardlink", "keep_strategy": "favorited_or_oldest"},
            ).json()
            assert dedupe_res["processed_files"] == 1 and dedupe_res["freed_bytes"] > 0
            # Verify both paths now share the exact same physical inode!
            assert os.stat(art["file_path"]).st_ino == os.stat(dup_copy).st_ino
            # And duplicate scanner now reports 0 physical duplicates!
            assert len(client.get("/api/system/storage/duplicates").json()) == 0

            # Test PNG -> WebP conversion while preserving metadata
            opt = client.post(
                "/api/system/storage/optimize-webp",
                json={"lossless": False, "quality": 90, "min_size_kb": 1, "limit": 10},
            ).json()
            assert opt["converted"] >= 1 and opt["saved_bytes"] > 0

            # Re-read metadata directly from the converted WebP file on disk to prove metadata survived!
            from app.metadata_parser import extract_image_metadata

            converted_art = client.get(f"/api/artifacts/{art_id}").json()
            assert converted_art["file_ext"] == "webp"
            disk_meta = extract_image_metadata(Path(converted_art["file_path"]))
            assert disk_meta["seed"] == "424242" and "cherry blossoms" in disk_meta["prompt"]

            # Test extra_model_paths.yaml generator
            yml = client.post(
                "/api/system/storage/extra-model-paths",
                json={"base_path": "D:\\AI-Models", "include_a1111_style": True},
            ).json()
            assert "diffusion_models:" in yml["yaml"] and "D:\\AI-Models" in yml["yaml"]

            # Test Soft-delete & Restore
            assert client.delete(f"/api/artifacts/{art_id}").status_code == 200
            trashed = client.get("/api/artifacts?trashed=true").json()
            assert trashed["total"] >= 1
            assert client.post(f"/api/artifacts/{art_id}/restore").status_code == 200
            print("[PASS] 5. Artifact CRUD, NTFS/APFS hardlink dedupe, WebP EXIF conversion & YAML generator verified")

            # 6. ComfyUI Workflow Library: builtin list, UI-format friendly error, PNG import, from-artifact, & smart node binding
            wfs = client.get("/api/workflows").json()
            assert len(wfs) >= 2, f"Expected >=2 builtin ComfyUI workflows, got {len(wfs)}"

            # Reject UI-format JSON with helpful guidance
            ui_fmt_err = client.post(
                "/api/workflows/inspect",
                json={"workflow_json": '{"nodes": [{"id": 1}], "links": []}'},
            )
            assert ui_fmt_err.status_code == 400 and "Save (API Format)" in ui_fmt_err.json()["detail"]

            # Import ComfyUI API workflow directly from a generated ComfyUI-metadata PNG!
            # Generate a fresh PNG first so it still has PNG format
            r_png = client.post(
                "/api/generate",
                json={
                    "engine": "sandbox",
                    "model_arch": "anima",
                    "positive_tags": [{"text": "1girl", "weight": 1.0, "muted": False}],
                    "steps": 10,
                    "cfg": 5.0,
                    "width": 512,
                    "height": 512,
                    "seed": 77777,
                },
            )
            png_job_id = r_png.json()["id"]
            png_art_id = None
            for _ in range(40):
                jobs = client.get("/api/generate/jobs?limit=5").json()
                match = next((j for j in jobs if j["id"] == png_job_id), None)
                if match and match["status"] == "completed":
                    png_art_id = match["artifact_ids"][0]
                    break
                time.sleep(0.15)
            assert png_art_id is not None

            # Extract workflow from Artifact directly
            extracted_wf = client.post(f"/api/workflows/from-artifact/{png_art_id}").json()
            assert extracted_wf["node_count"] >= 5
            assert extracted_wf["bindings"].get("sampler_node") == "5"
            assert extracted_wf["bindings"].get("positive_node") == "2"

            # Import workflow directly via multipart .png upload
            png_art = client.get(f"/api/artifacts/{png_art_id}").json()
            with open(png_art["file_path"], "rb") as f:
                imp_r = client.post(
                    "/api/workflows/import-file",
                    files={"file": ("my_comfy_render.png", f, "image/png")},
                    data={"name": "PNG提取测试流", "save": "true"},
                )
            assert imp_r.status_code == 200 and imp_r.json()["saved"] is True
            imp_wf_id = imp_r.json()["workflow"]["id"]

            # Verify smart node binding injection preserves custom nodes and injects new prompt/seed/steps/cfg!
            prev_wf = client.post(
                "/api/generate/preview-workflow",
                json={
                    "model_arch": "custom",
                    "workflow_id": imp_wf_id,
                    "positive_tags": [{"text": "masterpiece", "weight": 1.0, "muted": False}, {"text": "sunset", "weight": 1.2, "muted": False}],
                    "negative_tags": [{"text": "blurry", "weight": 1.0, "muted": False}],
                    "steps": 30,
                    "cfg": 5.5,
                    "width": 832,
                    "height": 1216,
                    "seed": 999888,
                },
            )
            assert prev_wf.status_code == 200, prev_wf.text
            injected = prev_wf.json()["workflow"]
            assert "sunset:1.2" in injected["2"]["inputs"]["text"]
            assert injected["3"]["inputs"]["text"] == "blurry"
            assert injected["5"]["inputs"]["seed"] == 999888
            assert injected["5"]["inputs"]["steps"] == 30
            assert injected["4"]["inputs"]["width"] == 832

            assert client.delete(f"/api/workflows/{imp_wf_id}").status_code == 200
            print("[PASS] 6. ComfyUI Workflow Library (PNG/JSON import, UI-format check, smart node injection) verified")

        print("\nALL BACKEND TESTS PASSED!")
    finally:
        shutil.rmtree(TEST_DATA_DIR, ignore_errors=True)


if __name__ == "__main__":
    run_all_tests()
