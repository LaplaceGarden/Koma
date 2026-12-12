from __future__ import annotations

import asyncio
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

# Ensure isolated temporary KOMA_DATA_DIR when run standalone (never pollute production data/)
_OWNED_DATA_DIR: Path | None = None
if not os.environ.get("KOMA_DATA_DIR"):
    _OWNED_DATA_DIR = Path(tempfile.mkdtemp(prefix="koma_p0_test_"))
    os.environ["KOMA_DATA_DIR"] = str(_OWNED_DATA_DIR)

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import comfy_launcher as cl  # noqa: E402
from app.comfy_client import apply_workflow_bindings, inspect_comfy_workflow  # noqa: E402
from app.db import close_shared_connection, init_db  # noqa: E402
from app.metadata_parser import _extract_comfyui_graph  # noqa: E402
from app.routers import loras as loras_router  # noqa: E402
from app.schemas import GenerateRequest, LoraAutoDetectRequest, LoraProfileUpsert  # noqa: E402


def _write_fake_safetensors(path: Path, metadata: dict[str, str], tensor_key: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    header = {
        "__metadata__": metadata,
        tensor_key: {"dtype": "F16", "shape": [2, 2], "data_offsets": [0, 8]},
    }
    raw_header = json.dumps(header).encode("utf-8")
    with path.open("wb") as f:
        f.write(struct.pack("<Q", len(raw_header)))
        f.write(raw_header)
        f.write(b"\x00" * 8)


def setUpModule() -> None:
    init_db()


def tearDownModule() -> None:
    if _OWNED_DATA_DIR is not None:
        close_shared_connection()
        shutil.rmtree(_OWNED_DATA_DIR, ignore_errors=True)


class P0RegressionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        init_db()

    def test_silent_launch_args_and_user_override(self) -> None:
        with tempfile.TemporaryDirectory(prefix="koma_fake_portable_") as tmp:
            fake_root = Path(tmp)
            (fake_root / "python_embeded").mkdir(parents=True)
            (fake_root / "python_embeded" / "python.exe").write_bytes(b"")
            (fake_root / "ComfyUI").mkdir(parents=True)
            (fake_root / "ComfyUI" / "main.py").write_text("", encoding="utf-8")

            argv_default, _ = cl._build_launch_command(
                fake_root,
                {"comfyui_launch_args": "--windows-standalone-build --disable-auto-launch", "comfyui_url": "http://127.0.0.1:8188"},
            )
            self.assertIn("--disable-auto-launch", argv_default)
            self.assertIn("--windows-standalone-build", argv_default)

            argv_legacy, _ = cl._build_launch_command(
                fake_root,
                {"comfyui_launch_args": "--windows-standalone-build", "comfyui_url": "http://127.0.0.1:8188"},
            )
            self.assertIn("--disable-auto-launch", argv_legacy)

            argv_empty, _ = cl._build_launch_command(
                fake_root,
                {"comfyui_launch_args": "", "comfyui_url": "http://127.0.0.1:8188"},
            )
            self.assertNotIn("--windows-standalone-build", argv_empty)
            self.assertIn("--disable-auto-launch", argv_empty)

            argv_auto, _ = cl._build_launch_command(
                fake_root,
                {"comfyui_launch_args": "--windows-standalone-build --auto-launch", "comfyui_url": "http://127.0.0.1:8188"},
            )
            self.assertIn("--auto-launch", argv_auto)
            self.assertNotIn("--disable-auto-launch", argv_auto)

    def test_persisted_pid_recovery_and_stop_cleanup(self) -> None:
        dummy = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(30)"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            ct = cl._get_process_create_time(dummy.pid)
            self.assertIsNotNone(ct)
            cl._save_managed_state(dummy.pid, ct, "test-root")
            cl._managed_proc = None

            st = cl.get_launcher_status(False)
            self.assertTrue(st["managed"])
            self.assertEqual(st["pid"], dummy.pid)
            self.assertTrue(st["starting"])

            res = cl.stop_comfyui_background()
            self.assertTrue(res["stopped"])
            self.assertEqual(res["pid"], dummy.pid)
            dummy.wait(timeout=5)
            self.assertIsNotNone(dummy.poll())
            self.assertFalse(cl.COMFY_STATE_PATH.exists())
            self.assertFalse(cl.get_launcher_status(False)["managed"])
        finally:
            if dummy.poll() is None:
                dummy.kill()
            try:
                dummy.wait(timeout=5)
            except Exception:
                pass
            cl._clear_managed_state()

    def test_sdxl_external_vae_not_overwritten_by_hidden_qwen_defaults(self) -> None:
        sdxl_graph = {
            "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "old_sdxl.safetensors"}},
            "2": {"class_type": "VAELoader", "inputs": {"vae_name": "sdxl_vae_fp16.safetensors"}},
            "3": {"class_type": "CLIPTextEncode", "inputs": {"text": "old pos", "clip": ["1", 1]}},
            "4": {"class_type": "CLIPTextEncode", "inputs": {"text": "old neg", "clip": ["1", 1]}},
            "5": {"class_type": "EmptyLatentImage", "inputs": {"width": 832, "height": 1216, "batch_size": 1}},
            "6": {
                "class_type": "KSampler",
                "inputs": {
                    "model": ["1", 0],
                    "positive": ["3", 0],
                    "negative": ["4", 0],
                    "latent_image": ["5", 0],
                    "seed": 1,
                    "steps": 28,
                    "cfg": 6.0,
                    "sampler_name": "euler_ancestral",
                    "scheduler": "normal",
                    "denoise": 1.0,
                },
            },
            "7": {"class_type": "VAEDecode", "inputs": {"samples": ["6", 0], "vae": ["2", 0]}},
            "8": {"class_type": "SaveImage", "inputs": {"images": ["7", 0], "filename_prefix": "out"}},
        }
        insp = inspect_comfy_workflow(sdxl_graph)
        req = GenerateRequest(
            model_arch="custom",
            checkpoint="WAI-Nsfw-Illustrious-17.safetensors",
            unet_name="WAI-ANIMA1.safetensors",
            clip_name="qwen_3_06b_base.safetensors",
            vae_name="qwen_image_vae.safetensors",
            override_workflow_model=True,
        )
        applied = apply_workflow_bindings(sdxl_graph, insp["bindings"], req, "pos", "neg", 99)
        self.assertEqual(applied["1"]["inputs"]["ckpt_name"], "WAI-Nsfw-Illustrious-17.safetensors")
        self.assertEqual(applied["2"]["inputs"]["vae_name"], "sdxl_vae_fp16.safetensors")

    def test_multistage_hires_and_detailer_selects_primary_sampler(self) -> None:
        hires_graph = {
            "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "WAI-Nsfw-Illustrious-17.safetensors"}},
            "2": {"class_type": "CLIPTextEncode", "inputs": {"text": "main prompt, 1girl", "clip": ["1", 1]}},
            "3": {"class_type": "CLIPTextEncode", "inputs": {"text": "main neg", "clip": ["1", 1]}},
            "4": {"class_type": "EmptyLatentImage", "inputs": {"width": 832, "height": 1216, "batch_size": 1}},
            "5": {
                "class_type": "KSampler",
                "inputs": {
                    "model": ["1", 0],
                    "positive": ["2", 0],
                    "negative": ["3", 0],
                    "latent_image": ["4", 0],
                    "seed": 111111,
                    "steps": 28,
                    "cfg": 6.0,
                    "sampler_name": "euler_ancestral",
                    "scheduler": "normal",
                    "denoise": 1.0,
                },
            },
            "6": {"class_type": "LatentUpscaleBy", "inputs": {"samples": ["5", 0], "upscale_method": "nearest-exact", "scale_by": 1.5}},
            "7": {"class_type": "CLIPTextEncode", "inputs": {"text": "face detailer prompt", "clip": ["1", 1]}},
            "8": {
                "class_type": "KSampler",
                "inputs": {
                    "model": ["1", 0],
                    "positive": ["7", 0],
                    "negative": ["3", 0],
                    "latent_image": ["6", 0],
                    "seed": 222222,
                    "steps": 12,
                    "cfg": 5.0,
                    "sampler_name": "dpmpp_2m",
                    "scheduler": "karras",
                    "denoise": 0.4,
                },
            },
            "9": {"class_type": "VAEDecode", "inputs": {"samples": ["8", 0], "vae": ["1", 2]}},
            "10": {"class_type": "SaveImage", "inputs": {"images": ["9", 0], "filename_prefix": "hires"}},
        }
        parsed = _extract_comfyui_graph(hires_graph)
        self.assertEqual(parsed["seed"], "111111")
        self.assertEqual(parsed["steps"], 28)
        self.assertEqual(parsed["denoise"], 1.0)
        self.assertEqual(parsed["prompt"], "main prompt, 1girl")

    def test_remote_comfyui_url_blocked_and_sync_probe_prevents_duplicate_start(self) -> None:
        self.assertTrue(cl.is_local_comfyui_url("http://127.0.0.1:8188"))
        self.assertTrue(cl.is_local_comfyui_url("http://localhost:8188"))
        self.assertTrue(cl.is_local_comfyui_url("http://[::1]:8188"))
        self.assertFalse(cl.is_local_comfyui_url("http://192.168.1.50:8188"))
        self.assertFalse(cl.is_local_comfyui_url("https://comfy.example.com"))

        with patch.object(cl, "get_settings", return_value={"comfyui_url": "http://192.168.1.50:8188"}):
            st = cl.get_launcher_status(False)
            self.assertFalse(st["configured"])
            self.assertFalse(st["starting"])
            with self.assertRaises(RuntimeError):
                cl.start_comfyui_background()

        with patch.object(cl, "get_settings", return_value={"comfyui_url": "http://127.0.0.1:8188"}), \
             patch.object(cl, "probe_comfyui_reachable", return_value=True) as mock_probe:
            res = cl.start_comfyui_background()
            mock_probe.assert_called_once()
            self.assertTrue(res["ok"])
            self.assertTrue(res["already_running"])
            self.assertFalse(res["starting"])

    def test_cancel_job_interrupts_comfyui_before_cancelling_task(self) -> None:
        from app.routers import generate as gen

        events: list[str] = []

        class DummyTask:
            def done(self) -> bool:
                return False

            def cancel(self) -> bool:
                events.append("task.cancel")
                return True

        async def fake_interrupt(_self) -> dict[str, bool]:
            events.append("client.interrupt")
            return {"ok": True}

        async def run_test() -> None:
            job_id = "test-cancel-order-1"
            gen._active_tasks[job_id] = DummyTask()  # type: ignore[assignment]
            gen._running_comfy_job_id = job_id
            fake_row = {"id": job_id, "status": "running", "engine": "comfyui"}

            class FakeCursor:
                def fetchone(self):
                    return fake_row

            class FakeConn:
                def execute(self, *_a, **_kw):
                    return FakeCursor()

            class FakeCtx:
                def __enter__(self):
                    return FakeConn()

                def __exit__(self, *_a):
                    return False

            try:
                with patch.object(gen, "db_session", return_value=FakeCtx()), \
                     patch.object(gen, "get_settings", return_value={"comfyui_url": "http://127.0.0.1:8188"}), \
                     patch.object(gen.ComfyUIClient, "interrupt", new=fake_interrupt), \
                     patch.object(gen, "_update_job"), \
                     patch.object(gen, "_broadcast", new=AsyncMock()):
                    await gen.cancel_job(job_id)
            finally:
                gen._active_tasks.pop(job_id, None)
                gen._cancelled_job_ids.discard(job_id)
                if gen._running_comfy_job_id == job_id:
                    gen._running_comfy_job_id = None

        asyncio.run(run_test())
        self.assertEqual(events, ["client.interrupt", "task.cancel"])

    def test_get_lora_dirs_never_falls_back_to_generic_models_root_and_parses_yaml(self) -> None:
        with tempfile.TemporaryDirectory(prefix="koma_models_test_") as tmp:
            root = Path(tmp)
            # Case 1: Generic models root with checkpoints/ but NO loras/ subdir
            generic_root = root / "AI-Models"
            (generic_root / "checkpoints").mkdir(parents=True)
            _write_fake_safetensors(generic_root / "checkpoints" / "huge_ckpt.safetensors", {}, "model.weight")

            with patch.object(loras_router, "get_settings", return_value={"shared_models_root": str(generic_root)}), \
                 patch.object(loras_router, "resolve_comfyui_root", return_value=None):
                self.assertEqual(loras_router._get_lora_dirs(), [])
                self.assertEqual(loras_router._find_local_lora_files(), {})

            # Case 2: A1111 models/Lora + extra_model_paths.yaml loras entry
            a1111_root = root / "A1111"
            (a1111_root / "models" / "Lora").mkdir(parents=True)
            _write_fake_safetensors(a1111_root / "models" / "Lora" / "a1111_style.safetensors", {}, "lora_unet.weight")

            comfy_root = root / "ComfyPortable"
            (comfy_root / "ComfyUI").mkdir(parents=True)
            extra_loras = root / "ExtraModels" / "custom_loras"
            extra_loras.mkdir(parents=True)
            _write_fake_safetensors(extra_loras / "yaml_style.safetensors", {}, "lora_unet.weight")
            (comfy_root / "ComfyUI" / "extra_model_paths.yaml").write_text(
                f"custom:\n  base_path: {root / 'ExtraModels'}\n  loras: custom_loras\n",
                encoding="utf-8",
            )

            with patch.object(loras_router, "get_settings", return_value={"shared_models_root": str(a1111_root)}), \
                 patch.object(loras_router, "resolve_comfyui_root", return_value=comfy_root):
                found = loras_router._find_local_lora_files()
                self.assertIn("a1111_style.safetensors", found)
                self.assertIn("yaml_style.safetensors", found)
                self.assertNotIn("checkpoints/huge_ckpt.safetensors", found)

    def test_same_basename_loras_in_different_subdirs_stay_isolated(self) -> None:
        with tempfile.TemporaryDirectory(prefix="koma_subdir_loras_") as tmp:
            loras_dir = Path(tmp) / "loras"
            _write_fake_safetensors(
                loras_dir / "Anima" / "lighting.safetensors",
                {"ss_sd_model_name": "WAI-ANIMA1.safetensors", "modelspec.title": "Anima Lighting"},
                "lora_unet_blocks_0_cross_attn_k_proj.alpha",
            )
            _write_fake_safetensors(
                loras_dir / "Illustrious" / "lighting.safetensors",
                {"ss_sd_model_name": "illustriousXL_v01.safetensors", "modelspec.title": "IL Lighting"},
                "lora_te2_text_model_encoder.alpha",
            )

            with patch.object(loras_router, "get_settings", return_value={"shared_models_root": str(loras_dir)}), \
                 patch.object(loras_router, "resolve_comfyui_root", return_value=None):
                found = loras_router._find_local_lora_files()
                self.assertIn("Anima/lighting.safetensors", found)
                self.assertIn("Illustrious/lighting.safetensors", found)
                self.assertNotIn("lighting.safetensors", found)

                res = asyncio.run(
                    loras_router.auto_detect_lora_profiles(
                        LoraAutoDetectRequest(fetch_civitai=False, overwrite=True)
                    )
                )
                self.assertEqual(res["detected"], 2)
                by_key = {p["file_name"]: p for p in res["profiles"]}
                self.assertEqual(by_key["Anima/lighting.safetensors"]["model_arch"], "anima")
                self.assertEqual(by_key["Illustrious/lighting.safetensors"]["model_arch"], "illustrious")

                # Editing Illustrious\lighting.safetensors (backslash variant) must not touch Anima's profile
                updated = loras_router.upsert_lora_profile(
                    r"Illustrious\lighting.safetensors",
                    LoraProfileUpsert(
                        display_name="IL 专属光影",
                        model_arch="illustrious",
                        recommended_weight=0.75,
                        trigger_words=["il_light"],
                        recommended_tags=[],
                        notes="仅用于 Illustrious",
                    ),
                )
                self.assertEqual(updated["file_name"], "Illustrious/lighting.safetensors")
                all_profs = {p["file_name"]: p for p in loras_router.list_lora_profiles()}
                self.assertEqual(all_profs["Anima/lighting.safetensors"]["model_arch"], "anima")
                self.assertEqual(all_profs["Illustrious/lighting.safetensors"]["display_name"], "IL 专属光影")

    def test_auto_detect_dry_run_does_not_mutate_database(self) -> None:
        with tempfile.TemporaryDirectory(prefix="koma_dryrun_loras_") as tmp:
            loras_dir = Path(tmp) / "loras"
            _write_fake_safetensors(
                loras_dir / "preview_only.safetensors",
                {"ss_sd_model_name": "illustriousXL_v01.safetensors", "modelspec.title": "Preview Title"},
                "lora_te2_layer0.alpha",
            )
            with patch.object(loras_router, "get_settings", return_value={"shared_models_root": str(loras_dir)}), \
                 patch.object(loras_router, "resolve_comfyui_root", return_value=None):
                res = asyncio.run(
                    loras_router.auto_detect_lora_profiles(
                        LoraAutoDetectRequest(
                            file_name="preview_only.safetensors",
                            fetch_civitai=False,
                            overwrite=True,
                            dry_run=True,
                        )
                    )
                )
                self.assertTrue(res["dry_run"])
                self.assertEqual(res["profiles"][0]["display_name"], "Preview Title")
                self.assertEqual(res["profiles"][0]["model_arch"], "illustrious")
                saved_names = {p["file_name"] for p in loras_router.list_lora_profiles()}
                self.assertNotIn("preview_only.safetensors", saved_names)

    def test_safetensors_full_key_scan_detects_late_lora_te2_sdxl(self) -> None:
        with tempfile.TemporaryDirectory(prefix="koma_late_te2_") as tmp:
            p = Path(tmp) / "stripped_sdxl.safetensors"
            header: dict[str, object] = {"__metadata__": {}}
            offset = 0
            for idx in range(195):
                header[f"lora_te1_text_model_encoder_layers_{idx}.alpha"] = {
                    "dtype": "F16",
                    "shape": [1],
                    "data_offsets": [offset, offset + 2],
                }
                offset += 2
            header["lora_te2_text_model_encoder_layers_0.alpha"] = {
                "dtype": "F16",
                "shape": [1],
                "data_offsets": [offset, offset + 2],
            }
            offset += 2
            raw_h = json.dumps(header).encode("utf-8")
            with p.open("wb") as f:
                f.write(struct.pack("<Q", len(raw_h)))
                f.write(raw_h)
                f.write(b"\x00" * offset)

            info = loras_router._inspect_safetensors_local(p)
            self.assertEqual(info["model_arch"], "illustrious")

    def test_civitai_circuit_breaker_trips_on_consecutive_network_failures(self) -> None:
        with tempfile.TemporaryDirectory(prefix="koma_cb_loras_") as tmp:
            loras_dir = Path(tmp) / "loras"
            for i in range(6):
                _write_fake_safetensors(
                    loras_dir / f"cb_lora_{i}.safetensors",
                    {"ss_sd_model_name": "illustriousXL_v01.safetensors"},
                    "lora_te2_layer0.alpha",
                )

            call_count = 0

            async def failing_lookup(_client, _sha):
                nonlocal call_count
                call_count += 1
                await asyncio.sleep(0.01)
                return None, True

            with patch.object(loras_router, "get_settings", return_value={"shared_models_root": str(loras_dir)}), \
                 patch.object(loras_router, "resolve_comfyui_root", return_value=None), \
                 patch.object(loras_router, "_lookup_civitai_by_hash", side_effect=failing_lookup):
                res = asyncio.run(
                    loras_router.auto_detect_lora_profiles(
                        LoraAutoDetectRequest(fetch_civitai=True, overwrite=True, dry_run=True)
                    )
                )
                self.assertTrue(res["civitai_circuit_opened"])
                self.assertEqual(res["detected"], 6)
                self.assertLess(call_count, 6)

    def test_civitai_backfill_after_circuit_breaker_and_os_sep_offline_loras(self) -> None:
        from app.routers import generate as gen

        with tempfile.TemporaryDirectory(prefix="koma_backfill_loras_") as tmp:
            loras_dir = Path(tmp) / "loras"
            for i in range(4):
                _write_fake_safetensors(
                    loras_dir / "Anima" / f"bf_{i}.safetensors",
                    {"ss_sd_model_name": "WAI-ANIMA1.safetensors"},
                    "lora_unet_blocks_0_cross_attn_k_proj.alpha",
                )

            async def failing_lookup(_client, _sha):
                await asyncio.sleep(0.01)
                return None, True

            async def ok_lookup(_client, sha):
                return {
                    "civitai_model_id": 999,
                    "display_name": "Backfilled Style",
                    "model_arch": "anima",
                    "trigger_words": [f"@trig_{sha[:6]}"],
                    "notes": "Recovered from Civitai",
                }, False

            with patch.object(loras_router, "get_settings", return_value={"shared_models_root": str(loras_dir)}), \
                 patch.object(loras_router, "resolve_comfyui_root", return_value=None):
                # 1) Offline resources list must match current OS separator (e.g. '\' on Windows)
                with patch.object(gen, "get_settings", return_value={"comfyui_url": "http://127.0.0.1:8188"}), \
                     patch.object(gen.ComfyUIClient, "check_health", new=AsyncMock(return_value={"connected": False, "url": "http://127.0.0.1:8188"})):
                    res_offline = asyncio.run(gen.get_generation_resources())
                expected_entry = str(Path("Anima") / "bf_0.safetensors")
                self.assertIn(expected_entry, res_offline["resources"]["loras"])

                # 2) First scan trips circuit breaker and persists local profiles with empty sha256
                with patch.object(loras_router, "_lookup_civitai_by_hash", side_effect=failing_lookup):
                    r1 = asyncio.run(
                        loras_router.auto_detect_lora_profiles(
                            LoraAutoDetectRequest(fetch_civitai=True, overwrite=False)
                        )
                    )
                self.assertTrue(r1["civitai_circuit_opened"])
                self.assertEqual(r1["detected"], 4)
                for p in r1["profiles"]:
                    self.assertEqual(p["sha256"], "")
                    self.assertEqual(p["trigger_words"], [])

                # 3) Network recovers -> non-overwrite scan automatically backfills all 4 profiles
                with patch.object(loras_router, "_lookup_civitai_by_hash", side_effect=ok_lookup):
                    r2 = asyncio.run(
                        loras_router.auto_detect_lora_profiles(
                            LoraAutoDetectRequest(fetch_civitai=True, overwrite=False)
                        )
                    )
                self.assertFalse(r2["civitai_circuit_opened"])
                self.assertEqual(r2["detected"], 4)
                self.assertEqual(r2["skipped"], 0)
                for p in r2["profiles"]:
                    self.assertTrue(len(p["sha256"]) == 64)
                    self.assertTrue(len(p["trigger_words"]) == 1)

                # 4) Third scan skips all 4 because sha256 is now populated
                with patch.object(loras_router, "_lookup_civitai_by_hash", side_effect=ok_lookup):
                    r3 = asyncio.run(
                        loras_router.auto_detect_lora_profiles(
                            LoraAutoDetectRequest(fetch_civitai=True, overwrite=False)
                        )
                    )
                self.assertEqual(r3["detected"], 0)
                self.assertEqual(r3["skipped"], 4)


if __name__ == "__main__":
    unittest.main()
