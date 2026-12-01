import json
import random
import time
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from core import app as server
from core.config import DEFAULTS, write_json
from core.store import Store
from core import media
from workers.media_worker import finish_receipt


def test_telegram_gateway_forwards_json_content_type(client, monkeypatch):
    import httpx

    async_client = httpx.AsyncClient

    def accept(request):
        assert request.headers['content-type'] == 'application/json'
        assert json.loads(request.content) == {'megabytes_per_second': 2}
        assert request.headers['X-NAS-Download-Token'] == 'private-test-key'
        return httpx.Response(200, stream=httpx.ByteStream(b'{"ok":true}'), headers={'Content-Type': 'application/json'})

    monkeypatch.setattr(server.httpx, 'AsyncClient', lambda **kwargs: async_client(transport=httpx.MockTransport(accept), **kwargs))
    response = client.post('/api/telegram/api/controls/limit', json={'megabytes_per_second': 2})
    assert response.status_code == 200 and response.json() == {'ok': True}


def test_telegram_gateway_keeps_documents_as_downloads_and_video_seekable(client, monkeypatch):
    import httpx

    async_client = httpx.AsyncClient

    def accept(request):
        if request.url.path.startswith("/files/files/"):
            assert request.url.path == "/files/files/notes #1.html"
            return httpx.Response(
                200,
                stream=httpx.ByteStream(b"<p>Plain notes</p>"),
                headers={
                    "Content-Type": "text/html",
                    "Content-Disposition": "attachment; filename*=utf-8''notes%20%231.html",
                },
            )
        assert request.url.path == "/files/videos/clip.mp4"
        assert request.headers["range"] == "bytes=0-3"
        return httpx.Response(
            206,
            stream=httpx.ByteStream(b"ftyp"),
            headers={
                "Content-Type": "video/mp4",
                "Content-Range": "bytes 0-3/10",
                "Accept-Ranges": "bytes",
            },
        )

    monkeypatch.setattr(
        server.httpx, "AsyncClient",
        lambda **kwargs: async_client(transport=httpx.MockTransport(accept), **kwargs),
    )
    document = client.get("/api/telegram/files/files/notes%20%231.html")
    assert document.status_code == 200
    assert document.headers["content-type"] == "application/octet-stream"
    assert document.headers["content-disposition"] == "attachment; filename*=utf-8''notes%20%231.html"
    assert document.headers["content-security-policy"] == "sandbox; default-src 'none'"
    assert document.headers["cache-control"] == "private, no-store"
    assert document.content == b"<p>Plain notes</p>"

    video = client.get("/api/telegram/files/videos/clip.mp4", headers={"Range": "bytes=0-3"})
    assert video.status_code == 206
    assert video.headers["content-type"] == "video/mp4"
    assert video.headers["content-range"] == "bytes 0-3/10"
    assert video.headers["accept-ranges"] == "bytes"
    assert video.content == b"ftyp"


def test_xhs_legacy_schedule_migrates_can_be_saved_and_enqueues(client, tmp_path, monkeypatch):
    import asyncio
    from core import config, migrate

    for key in ("x", "pixiv", "douyin", "xhs"):
        monkeypatch.setitem(config.CONFIG_PATHS, key, tmp_path / key / "config.json")
    write_json(config.CONFIG_PATHS['xhs'], {'database': str(tmp_path / 'missing.sqlite3'), 'run_interval_seconds': 1800})
    migrate.import_legacy(server.store)
    prefs = server.settings()
    assert prefs['schedule']['xhs'] == {'enabled': True, 'hours': 0.5}
    assert client.patch('/api/settings', json={'schedule': prefs['schedule']}).status_code == 200
    server.store.set('due:xhs', time.time() - 1)
    monkeypatch.setattr(server, 'check_updates', lambda store: None)
    monkeypatch.setattr(server, 'schedule_xhs_retries', lambda now: None)

    async def stop_after_cycle(delay):
        raise asyncio.CancelledError

    monkeypatch.setattr(server.asyncio, 'sleep', stop_after_cycle)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(server.scheduler())
    with server.store.connect() as db:
        row = db.execute('SELECT platform,kind,state FROM tasks').fetchone()
    assert tuple(row) == ('xhs', 'sync', 'queued')
    assert server.store.get('due:xhs') > time.time() + 1700


def test_console_standalone_starts_and_saves_threshold_without_worker_package(tmp_path):
    isolated = tmp_path / "console-only"
    shutil.copytree(
        Path(server.__file__).parent,
        isolated / "core",
        ignore=shutil.ignore_patterns("__pycache__"),
    )
    environment = dict(
        os.environ,
        NAS_CORE_DATA=str(isolated / "state"),
        NAS_SCHEDULER="false",
        NAS_IMPORT_LEGACY="false",
        NAS_INITIALIZE_CONFIGS="true",
        NAS_CONSOLE_AUTH_REQUIRED="false",
        NAS_CONSOLE_INITIAL_PASSWORD="",
        INTERNAL_API_TOKEN="standalone-test",
        PYTHONPATH=str(isolated),
    )
    for platform in ("x", "pixiv", "douyin", "xhs", "telegram", "instagram"):
        environment[platform.upper() + "_CONFIG_PATH"] = str(
            isolated / "config" / platform / "config.json"
        )
    code = """from core.app import app
from fastapi.testclient import TestClient
with TestClient(app) as client:
    assert client.get('/healthz').status_code == 200
    response = client.patch('/api/platforms/x/settings',json={'fields':{'known_stop_consecutive':7}})
    assert response.status_code == 200, response.text
    assert response.json()['fields']['known_stop_consecutive'] == 7
"""
    result = subprocess.run(
        [sys.executable, "-c", code],
        cwd=isolated,
        env=environment,
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert result.returncode == 0, result.stderr


def test_cumulative_savings_counts_only_confirmed_assets_once_and_survives_restart(
    client, tmp_path
):
    headers = {"X-NAS-Download-Token": "private-test-key"}
    for index, (state, output) in enumerate(
        [("complete", 60), ("complete", 100), ("complete", 140), ("failed", 20)]
    ):
        source = tmp_path / "workspace" / f"{index}.png"
        source.write_bytes(b"x" * 100)
        identifier = client.post(
            "/internal/intake",
            headers=headers,
            json={
                "platform": "xhs",
                "source": str(source),
                "target": str(tmp_path / "archive" / source.name),
            },
        ).json()["id"]
        job = server.store.claim("assets", "media")
        payload = {
            "owner": "media",
            "attempt": job["attempt"],
            "state": state,
            "output_bytes": output,
        }
        for _ in range(2):
            assert (
                client.post(
                    "/internal/execution/assets/" + identifier,
                    headers=headers,
                    json=payload,
                ).status_code
                == 200
            )
    assert client.get("/api/workspace").json()["saved_bytes_total"] == 40
    server.store = Store(server.store.path)
    assert client.get("/api/workspace").json()["saved_bytes_total"] == 40
    assert (
        client.post("/api/assets/" + identifier + "/retry", json={}).status_code == 200
    )
    rerun = server.store.claim("assets", "media")
    assert (
        client.post(
            "/internal/execution/assets/" + identifier,
            headers=headers,
            json={
                "owner": "media",
                "attempt": rerun["attempt"],
                "state": "complete",
                "output_bytes": 90,
            },
        ).status_code
        == 200
    )
    assert client.get("/api/workspace").json()["saved_bytes_total"] == 50


def test_stopping_threshold_validation_and_batch_record_lookup(
    client, tmp_path, monkeypatch
):
    path = tmp_path / "x-config.json"
    monkeypatch.setitem(server.CONFIG_PATHS, "x", path)
    for value in (0, -1, 1.5, True, 1001):
        assert (
            client.patch(
                "/api/platforms/x/settings",
                json={"fields": {"known_stop_consecutive": value}},
            ).status_code
            == 422
        )
    assert not path.exists()
    assert (
        client.patch(
            "/api/platforms/x/settings", json={"fields": {"known_stop_consecutive": 10}}
        ).status_code
        == 200
    )
    headers = {"X-NAS-Download-Token": "private-test-key"}
    client.post(
        "/internal/records",
        headers=headers,
        json={
            "platform": "x",
            "source_id": "a",
            "state": "complete",
            "files": ["one.jpg"],
        },
    )
    response = client.post(
        "/internal/records/lookup",
        headers=headers,
        json={"platform": "x", "source_ids": ["a", "missing"]},
    )
    assert list(response.json()["records"]) == ["a"]
    assert (
        client.post(
            "/internal/records/lookup",
            headers=headers,
            json={"platform": "x", "source_ids": ["a"] * 101},
        ).status_code
        == 422
    )


def test_x_error_api_paginates_and_deletes_only_selected_error(client, tmp_path):
    keep = tmp_path / 'manual.jpg'
    keep.write_bytes(b'manual-download')
    for index in range(32):
        server.record({'platform': 'x', 'source_id': str(index), 'state': 'failed', 'files': [str(keep)],
                       'metadata': {'url': f'https://x.com/user/status/{index}', 'attempts': 4, 'retry_exhausted': True, 'error': 'ct0=private-csrf'}})
    server.record({'platform': 'pixiv', 'source_id': 'x', 'state': 'failed', 'metadata': {'retry_exhausted': True}})
    data = client.get('/api/errors?platform=x').json()
    assert data['total'] == 32 and len(data['items']) == 30
    assert len(client.get('/api/errors?platform=x&page=2').json()['items']) == 2
    assert 'private-csrf' not in json.dumps(data)
    identifier = data['items'][0]['source_id']
    assert client.delete('/api/errors/x/' + identifier).status_code == 200
    assert client.delete('/api/errors/x/' + identifier).status_code == 404
    assert client.get('/api/errors?platform=x').json()['total'] == 31
    assert keep.read_bytes() == b'manual-download'
    assert server.get_record('x', identifier)['metadata']['error_dismissed']
    assert client.delete('/api/errors/pixiv/x').status_code == 200


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "store", Store(tmp_path / "state.sqlite3"))
    monkeypatch.setattr(server, "TOKEN", "private-test-key")
    monkeypatch.setenv("NAS_SCHEDULER", "false")
    monkeypatch.setenv("NAS_INITIALIZE_CONFIGS", "false")
    monkeypatch.setenv("NAS_CONSOLE_AUTH_REQUIRED", "false")
    monkeypatch.delenv("NAS_CONSOLE_INITIAL_PASSWORD", raising=False)
    monkeypatch.setenv("NAS_MEDIA_ROOTS", str(tmp_path))
    root = tmp_path / "workspace"
    root.mkdir()
    server.store.set("preferences", {**DEFAULTS, "workspace_root": str(root)})
    with TestClient(server.app) as http:
        yield http


def test_instagram_is_removed_from_settings_and_task_scope(client):
    server.store.set("preferences", {"schedule": {"x": {"enabled": True, "hours": 6}, "instagram": {"enabled": True, "hours": 72}}, "workspace": {"instagram": True}, "max_minutes": {"instagram": 120}})
    prefs = client.get("/api/settings").json()
    assert all('instagram' not in prefs[key] for key in ['schedule', 'workspace', 'max_minutes'])
    assert prefs["schedule"]["x"] == {"enabled": True, "hours": 6}
    assert client.patch("/api/settings", json={"schedule": prefs["schedule"]}).status_code == 200
    for kind in ("sync", "test", "retry", "links", "oauth-start"):
        assert client.post("/api/tasks", json={"platform": "instagram", "kind": kind}).status_code == 422


def test_removed_instagram_cannot_save_credentials(client, tmp_path, monkeypatch):
    from core.config import CONFIG_PATHS, read_json
    path, cookies = tmp_path / "instagram.json", tmp_path / "cookies.txt"
    monkeypatch.setitem(CONFIG_PATHS, "instagram", path)
    write_json(path, {"cookie_file": str(cookies)})
    url = "/api/platforms/instagram/settings"
    bad = client.patch(url, json={"fields": {"known_stop_consecutive": 5}, "credential": "sessionid=must-stay-secret"})
    assert bad.status_code == 404 and "must-stay-secret" not in bad.text
    assert not cookies.exists() and "known_stop_consecutive" not in read_json(path)
    assert client.get(url).status_code == 404


def test_partial_download_cannot_be_completed_by_one_asset(client, tmp_path):
    source = Path(server.settings()["workspace_root"]) / "5_51.jpg"
    source.write_bytes(b"owned-test-source")
    target = tmp_path / "archive" / source.name
    headers = {"X-NAS-Download-Token": "private-test-key"}
    payload = {"platform": "pixiv", "source_id": "5", "state": "failed", "files": [str(source)], "metadata": {"download_incomplete": True, "media_ids": ["51", "52"]}}
    client.post("/internal/records", headers=headers, json=payload)
    identifier = client.post("/internal/intake", headers=headers, json={"platform": "pixiv", "source": str(source), "target": str(target), "details": {"source_id": "5"}}).json()["id"]
    with server.store.connect() as db:
        db.execute("UPDATE assets SET state='complete' WHERE id=?", (identifier,))
    server.reconcile_asset(identifier)
    value = client.get("/internal/record/pixiv/5", headers=headers).json()
    assert value["state"] == "failed" and value["metadata"]["download_incomplete"]


def test_console_requires_deployment_password_by_default(client, monkeypatch):
    monkeypatch.delenv("NAS_CONSOLE_AUTH_REQUIRED")
    assert client.get("/healthz").status_code == 200
    assert client.get("/api/auth/status").json() == {
        "enabled": True,
        "authenticated": False,
        "bootstrap_required": True,
    }
    for path in ("/api/settings", "/api/records", "/api/browser-push/token"):
        assert client.get(path).status_code == 401
    assert client.patch("/api/settings", json={"password": "not-a-real-password"}).status_code == 401
    assert not server.store.get("password")

    monkeypatch.setenv("NAS_CONSOLE_INITIAL_PASSWORD", "fixture-bootstrap-password")
    with TestClient(server.app) as restarted:
        assert not restarted.get("/api/auth/status").json()["bootstrap_required"]
        assert restarted.post(
            "/api/auth/login", json={"password": "fixture-bootstrap-password"}
        ).status_code == 200
        assert restarted.get("/api/settings").json()["auth_required"] is True
        assert restarted.patch("/api/settings", json={"auth_enabled": False}).status_code == 422
        assert restarted.patch("/api/settings", json={"auth_enabled": True}).status_code == 200

    saved_password = server.store.get("password")
    monkeypatch.setenv("NAS_CONSOLE_INITIAL_PASSWORD", "different-bootstrap-password")
    with TestClient(server.app):
        assert server.store.get("password") == saved_password


def test_password_is_opt_in_when_deployment_does_not_require_it(client):
    assert client.get("/api/auth/status").json()["authenticated"]
    assert client.patch("/api/settings", json={"auth_enabled": True}).status_code == 422
    assert client.patch("/api/settings", json={"password": "x" * 1025}).status_code == 422
    assert (
        client.patch(
            "/api/settings", json={"password": "secret", "log_preview_lines": 2}
        ).status_code
        == 422
    )
    assert not server.store.get("password")
    assert (
        client.patch(
            "/api/settings", json={"password": "test-password", "auth_enabled": True}
        ).status_code
        == 200
    )
    assert client.get("/api/overview").status_code == 401
    assert client.post("/api/auth/login", json={"password": "wrong"}).status_code == 401
    assert (
        client.post("/api/auth/login", json={"password": "test-password"}).status_code
        == 200
    )
    assert client.get("/api/overview").status_code == 200


def test_task_dedup_fencing_and_minute_limit_result(client):
    task = client.post("/api/tasks", json={"platform": "x"}).json()["id"]
    assert not client.post("/api/tasks", json={"platform": "x"}).json()["created"]
    job = server.store.claim("tasks", "worker", ["x"])
    assert not server.store.claim("tasks", "second-worker", ["x"])
    assert not server.store.update_execution(
        "tasks", task, "wrong-worker", 1, state="complete"
    )
    headers = {"X-NAS-Download-Token": "private-test-key"}
    assert (
        client.post(
            "/internal/execution/tasks/" + task,
            headers=headers,
            json={
                "owner": "worker",
                "attempt": job["attempt"],
                "state": "limited",
                "error": "上限，本次未完成",
            },
        ).status_code
        == 200
    )
    assert client.post("/api/tasks/" + task + "/retry", json={}).status_code == 200
    rerun = server.store.claim("tasks", "second-worker", ["x"])
    assert rerun["attempt"] == 2
    assert not server.store.update_execution(
        "tasks", task, "worker", 1, state="complete"
    )


def test_workspace_bypass_health_and_record_reconciliation(client, tmp_path):
    assert not client.get("/api/workspace").json()["available"]
    headers = {"X-NAS-Download-Token": "private-test-key"}
    assert (
        client.post(
            "/internal/heartbeat",
            headers=headers,
            json={"owner": "media", "platforms": ["media"], "details": {"ready": True}},
        ).status_code
        == 200
    )
    assert client.get("/api/workspace").json()["available"]
    source = tmp_path / "workspace" / "one.png"
    Image.new("RGB", (20, 30)).save(source)
    target = tmp_path / "archive" / "one.png"
    body = {
        "platform": "telegram",
        "source": str(source),
        "target": str(target),
        "details": {"source_id": "message-1"},
    }
    identifier = client.post("/internal/intake", headers=headers, json=body).json()[
        "id"
    ]
    assert (
        client.post("/internal/intake", headers=headers, json=body).json()["id"]
        == identifier
    )
    job = client.post(
        "/internal/claim/assets",
        headers=headers,
        json={"owner": "media", "platforms": ["media"], "details": {"ready": True}},
    ).json()["job"]
    target.parent.mkdir()
    target.write_bytes(source.read_bytes())
    payload = {
        "owner": "media",
        "attempt": job["attempt"],
        "state": "complete",
        "target": str(target),
        "output_bytes": target.stat().st_size,
        "details": job["details"],
    }
    assert (
        client.post(
            "/internal/execution/assets/" + identifier, headers=headers, json=payload
        ).status_code
        == 200
    )
    # Downloader's record may arrive after media has already finished.
    assert (
        client.post(
            "/internal/records",
            headers=headers,
            json={
                "platform": "telegram",
                "source_id": "message-1",
                "state": "processing",
                "files": [str(source)],
            },
        ).status_code
        == 200
    )
    value = client.get("/internal/record/telegram/message-1", headers=headers).json()
    assert value["state"] == "complete" and value["files"] == [str(target)]
    assert (
        client.post(
            "/internal/execution/assets/" + identifier, headers=headers, json=payload
        ).status_code
        == 200
    )


def test_png_transparency_inflation_and_resolution(tmp_path):
    source = tmp_path / "alpha.png"
    Image.new("RGBA", (100, 80), (200, 100, 40, 100)).save(source)
    chosen, reason, _ = media.convert(source)
    assert chosen == source and "透明" in reason
    Image.new("RGB", (100, 80), (200, 100, 40)).save(source)
    chosen, reason, _ = media.convert(source)
    assert chosen == source and "不更小" in reason
    noise = random.Random(12).randbytes(300 * 200 * 3)
    Image.frombytes("RGB", (300, 200), noise).save(source)
    chosen, reason, _ = media.convert(source)
    assert chosen.suffix == ".jpg" and chosen.stat().st_size < source.stat().st_size
    with Image.open(chosen) as image:
        assert image.size == (300, 200)


def test_retry_once_then_keep_valid_original(tmp_path, monkeypatch):
    source = tmp_path / "original.png"
    Image.new("RGB", (30, 40)).save(source)
    calls = []

    def fail(*args):
        calls.append(1)
        raise RuntimeError("synthetic conversion failure")

    monkeypatch.setattr(media, "png_candidate", fail)
    monkeypatch.setattr(media.time, "sleep", lambda value: None)
    chosen, reason, _ = media.convert(source)
    assert len(calls) == 2 and chosen == source and "重试仍失败" in reason
    source.write_bytes(b"not-a-png")
    with pytest.raises(Exception):
        media.convert(source)


def test_publish_resume_and_delete_only_after_core_ack(tmp_path):
    source = tmp_path / "source.png"
    source.write_bytes(b"original-file")
    chosen = tmp_path / "converted.jpg"
    chosen.write_bytes(b"converted")
    receipt_path = tmp_path / ".archive-one.json"
    receipt = {
        "id": "one",
        "source": str(source),
        "chosen": str(chosen),
        "archive_target": str(tmp_path / "archive" / "media.png"),
        "report": {"owner": "media", "attempt": 1, "state": "complete"},
    }
    write_json(receipt_path, receipt)

    class Client:
        failed = True

        def request(self, path, payload):
            if self.failed:
                raise RuntimeError("core disconnected")
            return {"ok": True}

    client = Client()
    with pytest.raises(RuntimeError):
        finish_receipt(client, receipt, receipt_path)
    assert source.exists() and chosen.exists()
    destination = Path(json.loads(receipt_path.read_text())["destination"])
    assert destination.read_bytes() == b"converted"
    client.failed = False
    finish_receipt(client, json.loads(receipt_path.read_text()), receipt_path)
    assert not source.exists() and not chosen.exists() and not receipt_path.exists()
    assert list(destination.parent.iterdir()) == [destination]


def test_hardware_command_has_no_resize_and_limits_pacing():
    command = media.hevc_command(Path("source.mp4"), Path("result.mp4"), {"color": {}})
    assert command[command.index("-c:v") + 1] == "hevc_qsv"
    assert command[command.index("-readrate") + 1] == "0.5"
    assert "-s" not in command and "-vf" not in command
    assert command[command.index("-fps_mode") + 1] == "passthrough"


def test_expired_media_can_ack_receipt_but_superseded_attempt_cannot(client, tmp_path):
    source = tmp_path / "workspace" / "sample.png"
    source.write_bytes(b"data")
    headers = {"X-NAS-Download-Token": "private-test-key"}
    identifier = client.post(
        "/internal/intake",
        headers=headers,
        json={
            "platform": "xhs",
            "source": str(source),
            "target": str(tmp_path / "final.png"),
        },
    ).json()["id"]
    job = server.store.claim("assets", "worker")
    with server.store.connect() as db:
        db.execute(
            "UPDATE assets SET lease=? WHERE id=?", (time.time() - 1, identifier)
        )
    server.store.claim("assets", "second")
    assert server.store.update_execution(
        "assets", identifier, "worker", job["attempt"], state="complete"
    )


def test_logs_preview_and_full_export(client):
    for number in range(135):
        server.store.log("x", str(number))
    assert len(client.get("/api/logs").json()["items"]) == 30
    assert len(client.get("/api/logs/export/all").text.splitlines()) == 135
    assert client.get("/internal/workspace/status").status_code == 401


def test_invalid_preference_types_return_validation_errors(client):
    for payload in (
        {"workspace": []},
        {"schedule": {"x": 3}},
        {"log_preview_lines": "oops"},
    ):
        assert client.patch("/api/settings", json=payload).status_code == 422
    assert client.post("/api/tasks", json={"platform": "telegram"}).status_code == 422


def test_retry_file_set_is_independent_of_previous_failed_asset(client, tmp_path):
    headers = {"X-NAS-Download-Token": "private-test-key"}
    sources = [tmp_path / "workspace" / name for name in ["old.mp4", "new.mp4"]]
    for source in sources:
        source.write_bytes(b"synthetic")
    ids = []
    for source in sources:
        ids.append(
            client.post(
                "/internal/intake",
                headers=headers,
                json={
                    "platform": "xhs",
                    "source": str(source),
                    "target": str(tmp_path / source.name),
                    "details": {"source_id": "same-note"},
                },
            ).json()["id"]
        )
    job = server.store.claim("assets", "media")
    assert job["id"] == ids[0]
    assert (
        client.post(
            "/internal/execution/assets/" + ids[0],
            headers=headers,
            json={
                "owner": "media",
                "attempt": job["attempt"],
                "state": "failed",
                "reason": "bad original",
            },
        ).status_code
        == 200
    )
    # Failure can arrive before the downloader sends its catalog record.
    payload = {
        "platform": "xhs",
        "source_id": "same-note",
        "state": "processing",
        "files": [str(sources[0])],
    }
    client.post("/internal/records", headers=headers, json=payload)
    assert (
        client.get("/internal/record/xhs/same-note", headers=headers).json()["state"]
        == "failed"
    )
    payload["files"] = [str(sources[1])]
    client.post("/internal/records", headers=headers, json=payload)
    job = server.store.claim("assets", "media")
    assert job["id"] == ids[1]
    client.post(
        "/internal/execution/assets/" + ids[1],
        headers=headers,
        json={
            "owner": "media",
            "attempt": job["attempt"],
            "state": "complete",
            "target": str(tmp_path / "new.mp4"),
        },
    )
    assert (
        client.get("/internal/record/xhs/same-note", headers=headers).json()["state"]
        == "complete"
    )
    client.post("/api/assets/" + ids[0] + "/delete", json={})
    assert (
        client.get("/internal/record/xhs/same-note", headers=headers).json()["state"]
        == "complete"
    )


def test_telegram_replays_only_completed_workspace_handoffs(tmp_path, monkeypatch):
    from services.telegram.app.history import DownloadHistory, DownloadRecord
    from workers import telegram_delivery as delivery

    root = tmp_path / "workspace"
    root.mkdir()
    source = root / "new.png"
    source.write_bytes(b"completed")
    archived = tmp_path / "archive" / "new.png"
    history = DownloadHistory(tmp_path / "history.json")
    history.add(
        DownloadRecord(
            "new",
            1,
            1,
            source.name,
            str(source),
            status="verifying",
            total_bytes=9,
            archive_path=str(archived),
        )
    )
    history.add(
        DownloadRecord(
            "old", 2, 1, "old.png", str(tmp_path / "old.png"), status="complete"
        )
    )
    assert history.recover_incomplete()["recovered"] == 1
    calls = []
    monkeypatch.setattr(
        delivery.Client,
        "request",
        lambda *a, **k: {"settings": {"workspace_root": str(root)}},
    )
    monkeypatch.setattr(
        delivery,
        "submit",
        lambda *a, **k: calls.append(("submit", a[1])) or "asset-new",
    )
    monkeypatch.setattr(
        delivery, "record", lambda *a, **k: calls.append(("record", a[1]))
    )
    delivery.recover_handoffs(history)
    assert history.find("new")["workspace_asset_id"] == "asset-new"
    assert history.find("new")["status"] == "processing"
    assert history.find("old")["status"] == "complete"
    assert source.exists() and len(calls) == 2
    delivery.recover_handoffs(history)
    assert len(calls) == 2


@pytest.mark.parametrize("kind,destination,custom", [
    ("links", "batch", ""), ("links", "single", ""),
    ("links", "single", "/custom"), ("retry", "single", ""),
])
def test_xhs_handoff_precedes_upstream_download_marker(tmp_path, monkeypatch, kind, destination, custom):
    import asyncio, sys, types
    from workers import xhs_job

    root = tmp_path / "workspace"
    root.mkdir()
    config = tmp_path / "config.json"
    write_json(config, {"single_work_path": str(tmp_path / "custom") if custom else "", "request_delay_seconds": 0})
    monkeypatch.setitem(xhs_job.CONFIG_PATHS, "xhs", config)
    settings = tmp_path / "settings.json"
    write_json(settings, {"work_path": str(tmp_path / "archive")})
    monkeypatch.setenv("XHS_SETTINGS_PATH", str(settings))
    monkeypatch.setattr(xhs_job, "prepare", lambda *a: (root / "incoming", True))
    events = []

    async def add(identifier, *a, **kw):
        events.append("upstream-marker")

    class XHS:
        def __init__(self, **kw):
            self.id_recorder = types.SimpleNamespace(add=add)

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            pass

        async def extract(self, url, **kw):
            assert url == "https://www.xiaohongshu.com/explore/note"
            assert kw["check_record"] == (kind != "retry" and destination != "single")
            (root / "new.png").write_bytes(b"image")
            await self.id_recorder.add("note")
            (root / "note.json").write_text("{}")
            kw["result_callback"]({"success": 1})
            return [{"作品ID": "note", "作品标题": "one"}]

    for name in ["source", "source.application", "source.application.app"]:
        monkeypatch.setitem(sys.modules, name, types.ModuleType(name))
    sys.modules["source.application.app"].XHS = XHS
    def submit(*args, **kwargs):
        final = tmp_path / "archive"
        if destination == "single":
            final = tmp_path / "custom" if custom else final / "single"
        assert args[2] == final / args[1].name
        assert args[3]["metadata"]["destination"] == destination
        events.append("intake:" + args[1].name)
        return "asset"

    monkeypatch.setattr(xhs_job, "submit", submit)
    monkeypatch.setattr(xhs_job, "record", lambda *a, **kw: events.append("record"))
    monkeypatch.setattr(xhs_job.Client, "request", lambda *a, **kw: {"metadata": {"destination": destination}})
    stats = asyncio.run(
        xhs_job.run(
            {
                "id": "task",
                "kind": kind,
                "payload": {"urls": ["https://www.xiaohongshu.com/explore/note"],
                            **({"destination": destination} if kind != "retry" else {})},
            }
        )
    )
    assert (
        events.index("intake:new.png")
        < events.index("record")
        < events.index("upstream-marker")
    )
    assert "intake:note.json" in events and stats["downloaded"] == 1


def test_xhs_file_queue_establishes_baseline_then_only_new_urls(tmp_path, monkeypatch):
    from workers import xhs_job

    path = tmp_path / "links.txt"
    old = "https://www.xiaohongshu.com/explore/old"
    new = "https://www.xiaohongshu.com/explore/new"
    path.write_text(old + "\n")
    heads = {}

    def request(self, key, payload=None):
        if payload:
            heads[key] = payload["head"]
        return {"head": heads.get(key, "")}

    monkeypatch.setattr(xhs_job.Client, "request", request)
    assert xhs_job.queue_urls({"queue_files": [str(path)]})[0] == []
    path.write_text(new + "\n" + old + "\n")
    assert xhs_job.queue_urls({"queue_files": [str(path)]})[0] == [new]


def test_xhs_auto_retry_excludes_imported_history(client):
    with server.store.connect() as db:
        for identifier, metadata in [
            (
                "old",
                {"url": "https://www.xiaohongshu.com/explore/old", "imported": True},
            ),
            ("new", {"url": "https://www.xiaohongshu.com/explore/new", "attempts": 1}),
        ]:
            db.execute(
                "INSERT INTO records VALUES(?,?,?,?,?,?)",
                (
                    "xhs",
                    identifier,
                    "failed",
                    "[]",
                    json.dumps(metadata),
                    time.time() - 400,
                ),
            )
    server.schedule_xhs_retries(time.time())
    tasks = client.get("/api/tasks").json()["items"]
    assert len(tasks) == 1 and tasks[0]["payload"]["urls"] == [
        "https://www.xiaohongshu.com/explore/new"
    ]


def test_upstream_date_versions_ignore_zero_padding(monkeypatch):
    from core import updates

    monkeypatch.setattr(
        updates,
        "github",
        lambda path: {
            "tag_name": "2026.08.19",
            "html_url": "https://github.com/yt-dlp/yt-dlp/releases/tag/2026.08.19",
        },
    )
    assert (
        updates.check_one("yt-dlp", {**updates.SOURCES["yt-dlp"], "version": "2026.8.19"}, {})["status"]
        == "current"
    )


def test_xhs_browser_destination_is_durable_and_backward_compatible(client):
    url = "https://www.xiaohongshu.com/explore/1234567890abcdef12345678?xsec_token=test"
    # Even when web auth_enabled is False, browser media intake requires X-NAS-Submit-Token.
    assert client.post('/api/xhs/links', json={'urls': [url]}).status_code == 401
    token = client.get('/api/browser-push/token').json()['token']
    headers = {'X-NAS-Submit-Token': token, 'Origin': 'https://www.xiaohongshu.com'}
    first = "1234567890abcdef12345678"
    other = "aaaaaaaaaaaaaaaaaaaaaaaa"
    second = f"https://www.xiaohongshu.com/explore/{other}?xsec_token=test"
    assert client.post('/api/xhs/reconcile', json={'ids': [first]}).status_code == 401
    assert client.post('/api/xhs/reconcile', headers=headers, json={'ids': [first]}).json()['states'] == {first: 'missing'}
    batch = client.post('/api/xhs/links', headers=headers, json={'urls': [url]}).json()
    again = client.post('/api/xhs/links', headers=headers, json={'urls': [url + '&changed=1'], 'category': 'saved'}).json()
    assert again['accepted'] == 0 and again['skipped'] == 1
    scope = client.post('/api/xhs/reconcile', headers=headers, json={'ids': [first, other]}).json()['states']
    assert scope == {first: 'pending', other: 'missing'}
    single = client.post('/api/xhs/links', headers=headers, json={'urls': [second], 'destination': 'single'}).json()
    assert batch['ok'] and single['ok'] and batch['task_id'] != single['task_id']
    for reply, destination, expected_url in [(batch, 'batch', url), (single, 'single', second)]:
        detail = client.get('/api/detail/tasks/' + reply['task_id']).json()
        assert detail['payload']['destination'] == destination
        assert detail['payload']['urls'] == [expected_url]
    duplicate = client.post('/api/xhs/links', headers=headers, json={'urls': [url], 'destination': 'single'}).json()
    assert duplicate['skipped'] == 1 and duplicate['accepted'] == 0
    for data in [
        {'urls': [url], 'destination': '../escape'},
        {'urls': [url, url + '&other=1'], 'destination': 'single'},
        {'urls': ['https://example.com/file'], 'destination': 'single'},
    ]:
        assert client.post('/api/xhs/links', headers=headers, json=data).status_code == 422


def test_xhs_archive_paths():
    from workers.xhs_job import archive_root, resolve_archive_target
    assert archive_root({'work_path': '/xhs'}, {}) == Path('/xhs')
    assert archive_root({'work_path': '/xhs'}, {}, 'single') == Path('/xhs/single')
    assert archive_root({'work_path': '/xhs'}, {'single_work_path': '/mounted/singles'}, 'single') == Path('/mounted/singles')
    assert archive_root({'work_path': '/xhs'}, {}, 'batch', 'liked') == Path('/xhs/点赞')
    assert archive_root({'work_path': '/xhs'}, {}, 'batch', 'saved') == Path('/xhs/收藏')
    assert archive_root({'work_path': '/xhs'}, {'liked_work_path': '/mounted/liked'}, 'batch', 'liked') == Path('/mounted/liked')
    assert archive_root({'work_path': '/xhs'}, {'saved_work_path': '/mounted/saved'}, 'batch', 'saved') == Path('/mounted/saved')
    staging = Path('/xhs/.incoming/job1')
    src = staging / 'Download' / '2026_note' / '1.jpg'
    assert resolve_archive_target(staging, src, Path('/xhs/点赞'), 'Download', 'liked') == Path('/xhs/点赞/2026_note/1.jpg')
    assert resolve_archive_target(staging, src, Path('/xhs/收藏'), 'Download', 'saved') == Path('/xhs/收藏/2026_note/1.jpg')
    assert resolve_archive_target(staging, src, Path('/xhs'), 'Download', '') == Path('/xhs/Download/2026_note/1.jpg')
    with pytest.raises(ValueError):
        archive_root({}, {'single_work_path': '../relative'}, 'single')
    with pytest.raises(ValueError):
        archive_root({}, {'liked_work_path': '../relative'}, 'batch', 'liked')
    with pytest.raises(ValueError):
        archive_root({}, {'saved_work_path': '../relative'}, 'batch', 'saved')


def test_xhs_single_and_category_directories_can_be_configured_and_routed(client, monkeypatch, tmp_path):
    from core.config import CONFIG_PATHS
    monkeypatch.setitem(CONFIG_PATHS, 'xhs', tmp_path / 'xhs.json')
    monkeypatch.setenv('XHS_SETTINGS_PATH', str(tmp_path / 'settings.json'))
    for key in ('single_work_path', 'liked_work_path', 'saved_work_path'):
        for value in ['../relative', 3]:
            assert client.patch('/api/platforms/xhs/settings', json={'fields': {key: value}}).status_code == 422
    response = client.patch('/api/platforms/xhs/settings', json={'fields': {
        'single_work_path': '/xhs/manual',
        'liked_work_path': '/xhs/custom-liked',
        'saved_work_path': '/xhs/custom-saved',
    }})
    assert response.status_code == 200
    assert response.json()['fields']['single_work_path'] == '/xhs/manual'
    assert response.json()['fields']['liked_work_path'] == '/xhs/custom-liked'
    assert response.json()['fields']['saved_work_path'] == '/xhs/custom-saved'

    token = client.get('/api/browser-push/token').json()['token']
    headers = {'X-NAS-Submit-Token': token, 'Origin': 'https://www.xiaohongshu.com'}
    url = 'https://www.xiaohongshu.com/explore/abcdef0123456789abcdef01?xsec_token=t'
    liked_resp = client.post('/api/xhs/links', headers=headers, json={'urls': [url], 'category': 'liked', 'account': 'u1:liked'}).json()
    repeated = client.post('/api/xhs/links', headers=headers, json={'urls': [url], 'account': 'u1:saved'}).json()
    assert repeated['accepted'] == 0 and repeated['skipped'] == 1
    saved_url = url.replace('abcdef0123456789abcdef01', 'abcdef0123456789abcdef02')
    saved_resp = client.post('/api/xhs/links', headers=headers, json={'urls': [saved_url], 'account': 'u1:saved'}).json()
    assert liked_resp['accepted'] == 1 and saved_resp['accepted'] == 1
    assert client.get('/api/detail/tasks/' + liked_resp['task_id']).json()['payload']['category'] == 'liked'
    assert client.get('/api/detail/tasks/' + saved_resp['task_id']).json()['payload']['category'] == 'saved'
    assert client.post('/api/xhs/links', headers=headers, json={'urls': [url], 'category': 'invalid'}).status_code == 422


def test_xhs_cross_category_download_routes_into_separate_folders(tmp_path, monkeypatch):
    import asyncio, sys, types
    from workers import xhs_job

    root = tmp_path / 'workspace'
    root.mkdir()
    config = tmp_path / 'config.json'
    write_json(config, {'request_delay_seconds': 0})
    monkeypatch.setitem(xhs_job.CONFIG_PATHS, 'xhs', config)
    settings = tmp_path / 'settings.json'
    write_json(settings, {'work_path': str(tmp_path / 'xhs'), 'folder_name': 'Download'})
    monkeypatch.setenv('XHS_SETTINGS_PATH', str(settings))
    monkeypatch.setattr(xhs_job, 'prepare', lambda _p, _d, jid: (root / jid / 'incoming', True))

    check_flags = []
    submitted_targets = []
    recorded = {}

    async def add(identifier, *a, **kw):
        return None

    class XHS:
        def __init__(self, **kw):
            self.work_path = Path(kw['work_path'])
            self.id_recorder = types.SimpleNamespace(add=add)

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            pass

        async def extract(self, url, **kw):
            check_flags.append(kw['check_record'])
            dl_dir = self.work_path / 'Download' / '2026_test'
            dl_dir.mkdir(parents=True, exist_ok=True)
            (dl_dir / 'photo.jpg').write_bytes(b'img')
            (dl_dir / 'ExploreData.db').write_bytes(b'sqlite')
            await self.id_recorder.add('note1')
            kw['result_callback']({'success': 1})
            return [{'作品ID': 'note1', '作品标题': 'test'}]

    for name in ['source', 'source.application', 'source.application.app']:
        monkeypatch.setitem(sys.modules, name, types.ModuleType(name))
    sys.modules['source.application.app'].XHS = XHS
    monkeypatch.setattr(xhs_job, 'submit', lambda _p, _s, tgt, meta: submitted_targets.append((str(tgt), meta['metadata'])) or 'a1')
    monkeypatch.setattr(xhs_job, 'record', lambda _p, sid, _st, _f, meta: recorded.update({sid: meta}))
    monkeypatch.setattr(xhs_job.Client, 'request', lambda _self, path: {'metadata': recorded.get('note1', {})} if '/record/' in path else {})

    asyncio.run(xhs_job.run({'id': 'job-liked', 'kind': 'links', 'payload': {'urls': ['https://www.xiaohongshu.com/explore/note1'], 'destination': 'batch', 'category': 'liked'}}))
    assert check_flags[-1] is False
    assert Path(submitted_targets[-1][0]) == tmp_path / 'xhs' / '点赞' / '2026_test' / 'photo.jpg'

    # Second run for the same note under 'saved' must not skip because 'saved' was not archived yet!
    asyncio.run(xhs_job.run({'id': 'job-saved', 'kind': 'links', 'payload': {'urls': ['https://www.xiaohongshu.com/explore/note1'], 'destination': 'batch', 'category': 'saved'}}))
    assert check_flags[-1] is False
    assert Path(submitted_targets[-1][0]) == tmp_path / 'xhs' / '收藏' / '2026_test' / 'photo.jpg'
    assert recorded['note1']['categories'] == ['liked', 'saved']

    # Repeating 'saved' now sees 'saved' in categories -> check_record becomes True
    asyncio.run(xhs_job.run({'id': 'job-saved-2', 'kind': 'links', 'payload': {'urls': ['https://www.xiaohongshu.com/explore/note1'], 'destination': 'batch', 'category': 'saved'}}))
    assert check_flags[-1] is True


def test_intake_allows_custom_platform_work_paths(client, monkeypatch, tmp_path):
    from core.config import CONFIG_PATHS
    custom_saved = tmp_path / "custom_star"
    custom_saved.mkdir()
    config_file = tmp_path / "xhs_config.json"
    write_json(config_file, {"saved_work_path": str(custom_saved)})
    monkeypatch.setitem(CONFIG_PATHS, "xhs", config_file)

    workspace = tmp_path / "custom_workspace"
    workspace.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr("core.app.settings", lambda: {"workspace_root": str(workspace)})

    source = workspace / "test_file.png"
    source.write_bytes(b"image-data")
    target = custom_saved / "folder" / "test_file.png"

    headers = {"X-NAS-Download-Token": "private-test-key"}
    response = client.post(
        "/internal/intake",
        headers=headers,
        json={
            "platform": "xhs",
            "source": str(source),
            "target": str(target),
            "details": {"category": "saved"},
        },
    )
    assert response.status_code == 200
    assert response.json().get("id")


def test_upstream_baseline_tracking_works_without_fork(monkeypatch):
    from core import updates

    spec = updates.SOURCES["f2"]
    assert "fork" not in spec
    seen_paths = []

    def fake_github(path):
        seen_paths.append(path)
        if path.endswith("/releases/latest"):
            return {"tag_name": "0.0.1.7", "html_url": f"https://github.com/{spec['repo']}"}
        return [{"sha": spec["baseline"]}]

    monkeypatch.setattr(updates, "github", fake_github)
    current = updates.check_one("f2", spec, {})
    assert current["status"] == "current"
    assert current["upstream_commit"] == spec["baseline"][:7]
    assert current["note"] == "已与上游分支同步"
    assert f"sha={spec['branch']}" in seen_paths[-1]

    monkeypatch.setattr(
        updates,
        "github",
        lambda path: (
            {"tag_name": "0.0.1.7", "html_url": f"https://github.com/{spec['repo']}"}
            if path.endswith("/releases/latest")
            else [{"sha": "0" * 40}]
        ),
    )
    changed = updates.check_one("f2", spec, {})
    assert changed["status"] == "review"
    assert changed["note"] == "上游分支有变化"


def test_xhs_upstream_baseline_tracking_works_without_fork(monkeypatch):
    from core import updates

    spec = updates.SOURCES["xhs"]
    assert "fork" not in spec
    monkeypatch.setattr(
        updates,
        "github",
        lambda path: (
            {"tag_name": "2.8", "html_url": f"https://github.com/{spec['repo']}"}
            if path.endswith("/releases/latest")
            else [{"sha": spec["baseline"]}]
        ),
    )
    current = updates.check_one("xhs", spec, {})
    assert current["status"] == "current"
    assert current["upstream_commit"] == spec["baseline"][:7]
    assert current["note"] == "已与上游分支同步"

    monkeypatch.setattr(
        updates,
        "github",
        lambda path: (
            {"tag_name": "2.8", "html_url": f"https://github.com/{spec['repo']}"}
            if path.endswith("/releases/latest")
            else [{"sha": "0" * 40}]
        ),
    )
    changed = updates.check_one("xhs", spec, {})
    assert changed["status"] == "review"
    assert changed["note"] == "上游分支有变化"


def test_ytdlp_and_gallery_dl_versions_match_pinned_updates(monkeypatch):
    from core import updates

    root = Path(__file__).resolve().parents[1]
    requirements = (root / "_integrated" / "requirements.txt").read_text(encoding="utf-8")
    engines_dockerfile = (root / "containers" / "engines.Dockerfile").read_text(
        encoding="utf-8"
    )
    for key, tag in (("yt-dlp", "2026.11.23"), ("gallery-dl", "v1.32.21")):
        spec = updates.SOURCES[key]
        pinned = f"{key}=={spec['version']}"
        assert pinned in requirements
        assert pinned in engines_dockerfile
        monkeypatch.setattr(
            updates,
            "github",
            lambda path, tag=tag, spec=spec: {
                "tag_name": tag,
                "html_url": f"https://github.com/{spec['repo']}/releases/tag/{tag}",
            },
        )
        assert updates.check_one(key, spec, {})["status"] == "current"


