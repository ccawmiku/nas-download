from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import os
import secrets
import time
from contextlib import asynccontextmanager
from pathlib import Path, PurePosixPath
from urllib.parse import quote

import httpx
from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask
from pydantic import BaseModel, Field

from .archive import ASSET_ID, receipt_path
from .config import (
    CONFIG_PATHS,
    DEFAULTS,
    THRESHOLDS,
    apply_fields,
    public_config,
    read_json,
    sanitize,
    write_json,
)
from .store import PLATFORMS, Store, XHS_ID, X_TWEET_ID
from .updates import check_updates
from .x_direct import normalize_direct_payload
from .x_errors import MAX_ATTEMPTS as X_MAX_ATTEMPTS
from .xhs_direct import normalize_xhs_direct_payload

DEFAULT_XHS_AUTO_RETRY_CAP = 5
SCRIPT_PUSH_ORIGINS = {
    "/api/xhs/links": {"https://www.xiaohongshu.com", "https://xiaohongshu.com"},
    "/api/xhs/reconcile": {"https://www.xiaohongshu.com", "https://xiaohongshu.com"},
    "/api/xhs/direct": {"https://www.xiaohongshu.com", "https://xiaohongshu.com"},
    "/api/x/direct": {"https://x.com", "https://twitter.com"},
    "/api/x/reconcile": {"https://x.com", "https://twitter.com"},
    "/api/x/baseline": {"https://x.com", "https://twitter.com"},
    "/api/browser-push/errors/dismiss": {
        "https://www.xiaohongshu.com",
        "https://xiaohongshu.com",
        "https://x.com",
        "https://twitter.com",
    },
    "/api/browser-push/report": {
        "https://www.xiaohongshu.com",
        "https://xiaohongshu.com",
        "https://x.com",
        "https://twitter.com",
    },
}

DATA = Path(os.getenv("NAS_CORE_DATA", ".runtime/core"))
store = Store(DATA / "state.sqlite3")
TOKEN = os.getenv("INTERNAL_API_TOKEN", "")
STATIC = Path(os.getenv("NAS_FRONTEND_DIST", "frontend/dist"))
VERSION = os.getenv("APP_VERSION", "v4.0.12")


def settings():
    saved = store.get("preferences", {})
    value = {**DEFAULTS, **saved}
    for key in ("workspace", "max_minutes", "schedule"):
        value[key] = {name: saved.get(key, {}).get(name, default) for name, default in DEFAULTS[key].items()}
    return value


def console_auth_required():
    return os.getenv("NAS_CONSOLE_AUTH_REQUIRED", "true").strip().lower() != "false"


def console_auth_enabled():
    return console_auth_required() or settings()["auth_enabled"]


def hash_password(password):
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 260000).hex()
    return {"salt": salt.hex(), "digest": digest}


def initialize_console_password():
    password = os.getenv("NAS_CONSOLE_INITIAL_PASSWORD")
    if not password or store.get("password"):
        return
    if not 12 <= len(password) <= 1024:
        raise ValueError("NAS_CONSOLE_INITIAL_PASSWORD 须为 12–1024 个字符")
    credential = hash_password(password)
    with store.connect() as db:
        db.execute(
            "INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO NOTHING",
            ("password", json.dumps(credential)),
        )


def retire_instagram():
    # Retire access to the account; keep historical records and downloaded files.
    store.set("preferences", settings())
    with store.connect() as db:
        db.execute("UPDATE tasks SET state='cancelled',error='Instagram integration removed by user',updated=? "
                   "WHERE platform='instagram' AND state IN ('queued','running','interrupted')", (time.time(),))
        db.execute("UPDATE assets SET state='interrupted',reason='Instagram integration removed by user',updated=? "
                   "WHERE platform='instagram' AND state='queued'", (time.time(),))


def session_secret():
    secret = store.get("session_secret")
    if not secret:
        secret = secrets.token_hex(32)
        store.set("session_secret", secret)
    return secret.encode()


def valid_session(token):
    try:
        stamp, signature = token.split(".")
        expected = hmac.new(
            session_secret(), stamp.encode(), hashlib.sha256
        ).hexdigest()
        return 0 <= time.time() - int(stamp) < 7 * 86400 and hmac.compare_digest(
            signature, expected
        )
    except (ValueError, TypeError, AttributeError):
        return False


async def scheduler():
    last_update = 0
    while True:
        try:
            now = time.time()
            if now - last_update > 21600:
                await asyncio.to_thread(check_updates, store)
                last_update = now
            for platform, schedule in settings()["schedule"].items():
                if not schedule["enabled"]:
                    continue
                due = store.get("due:" + platform, now)
                if due <= now:
                    store.enqueue(platform)
                    store.set("due:" + platform, now + schedule["hours"] * 3600)
            schedule_xhs_retries(now)
        except Exception as error:
            store.log("system", sanitize(str(error)), "error")
        await asyncio.sleep(10)


async def notification_monitor():
    from .notifications import tick

    while True:
        try:
            await asyncio.to_thread(tick, store, DATA / "bark.json", settings())
        except Exception:
            # Transport exceptions may contain the private Bark address.
            store.log("system", "异常通知检查未完成，将在下次检查重试", "warning")
        await asyncio.sleep(300)


def schedule_xhs_retries(now):
    config = read_json(CONFIG_PATHS["xhs"])
    if not config.get("retry_failed", True):
        return
    with store.connect() as db:
        if db.execute(
            "SELECT 1 FROM tasks WHERE platform='xhs' AND state IN ('queued','running')"
        ).fetchone():
            return
        rows = db.execute(
            "SELECT * FROM records WHERE platform='xhs' AND state='failed'"
        ).fetchall()
    configured_max = int(config.get("max_download_attempts", 0) or 0)
    maximum = configured_max if configured_max > 0 else DEFAULT_XHS_AUTO_RETRY_CAP
    base_delay = max(10, float(config.get("network_retry_delay_seconds", 300)))
    urls = []
    for row in rows:
        meta = json.loads(row["metadata"])
        if (
            meta.get("imported")
            or not meta.get("url")
            or meta.get("retry_exhausted")
            or meta.get("retry_paused")
            or meta.get("needs_fresh_token")
        ):
            continue
        attempts = int(meta.get("attempts", 0))
        if attempts >= maximum:
            continue
        backoff = min(base_delay * (2 ** min(max(attempts - 1, 0), 4)), 21600.0)
        due = max(
            row["updated"] + backoff,
            float(meta.get("cooldown_until", 0) or 0),
        )
        if due > now:
            continue
        urls.append(meta["url"])
    if urls:
        store.enqueue(
            "xhs", "retry", {"urls": list(dict.fromkeys(urls))[:500], "automatic": True}
        )


@asynccontextmanager
async def lifespan(app):
    await asyncio.to_thread(initialize_console_password)
    retire_instagram()
    if os.getenv("NAS_INITIALIZE_CONFIGS", "true") == "true":
        from .config import initialize_configs

        initialize_configs()
    if os.getenv("NAS_IMPORT_LEGACY", "false") == "true":
        from .migrate import import_legacy

        await asyncio.to_thread(import_legacy, store)
    from .x_errors import migrate_attempts

    await asyncio.to_thread(migrate_attempts, store, read_json(CONFIG_PATHS['x']))
    task = (
        asyncio.create_task(scheduler())
        if os.getenv("NAS_SCHEDULER", "true") == "true"
        else None
    )
    notifications = (
        asyncio.create_task(notification_monitor())
        if task and os.getenv("NAS_PREVIEW", "false").lower() not in {"true", "1", "yes"}
        else None
    )
    yield
    if notifications:
        notifications.cancel()
        await asyncio.gather(notifications, return_exceptions=True)
    if task:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass


app = FastAPI(title="NAS自动下载", lifespan=lifespan)


@app.middleware("http")
async def guard(request: Request, call_next):
    path = request.url.path
    origin = request.headers.get("origin")
    if not path.startswith("/internal/") and request.method in {
        "POST",
        "PATCH",
        "DELETE",
        "PUT",
    }:
        script_origin = origin in SCRIPT_PUSH_ORIGINS.get(path, set())
        if (
            origin
            and not script_origin
            and origin.rstrip("/") != str(request.base_url).rstrip("/")
        ):
            return Response("来源不匹配", status_code=403)
    if path.startswith("/internal/"):
        if not TOKEN or not hmac.compare_digest(
            request.headers.get("X-NAS-Download-Token", ""), TOKEN
        ):
            return Response(status_code=401)
    elif path in SCRIPT_PUSH_ORIGINS and request.method == "POST":
        submit_token = store.get("browser_submit_token", "")
        provided = request.headers.get("X-NAS-Submit-Token", "")
        if not submit_token or not hmac.compare_digest(provided, submit_token):
            inferred_platform = (
                "x"
                if path in {"/api/x/direct", "/api/x/reconcile", "/api/x/baseline"}
                or origin in {"https://x.com", "https://twitter.com"}
                else "xhs"
            )
            if store.can_record_auth_error(inferred_platform):
                store.record_browser_push(
                    inferred_platform,
                    "unknown",
                    "auth_error",
                    message="浏览器推送授权 Token 未配置或校验失败 (401)",
                    client_ip=request.client.host if request.client else "",
                )
            return Response(status_code=401)
    elif (
        path.startswith("/api/browser-push/runs/") or path == "/api/browser-push/errors"
    ) and request.method == "GET":
        submit_token = store.get("browser_submit_token", "")
        provided = request.headers.get("X-NAS-Submit-Token", "")
        token_ok = bool(submit_token and provided and hmac.compare_digest(provided, submit_token))
        admin_ok = bool(console_auth_enabled() and valid_session(request.cookies.get("nas_session")))
        if not token_ok and not admin_ok:
            return Response(status_code=401)
    elif path.startswith(("/api/", "/media/")) and path not in {
        "/api/auth/status",
        "/api/auth/login",
    }:
        if console_auth_enabled() and not valid_session(
            request.cookies.get("nas_session")
        ):
            return Response(status_code=401)
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "same-origin"
    return response


@app.get("/healthz")
def health():
    return {"ok": True, "version": VERSION}


@app.get("/api/auth/status")
def auth_status(request: Request):
    enabled = console_auth_enabled()
    return {
        "enabled": enabled,
        "authenticated": not enabled or valid_session(request.cookies.get("nas_session")),
        "bootstrap_required": enabled and not bool(store.get("password")),
    }


class Login(BaseModel):
    password: str = Field(max_length=1024)


@app.post("/api/auth/login")
def login(payload: Login, request: Request, response: Response):
    address = request.client.host if request.client else "unknown"
    key = "login:" + address
    attempts = [t for t in store.get(key, []) if time.time() - t < 300]
    if len(attempts) >= 10:
        raise HTTPException(429, "请稍后再试")
    credential = store.get("password", {})
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        payload.password.encode(),
        bytes.fromhex(credential.get("salt", "")),
        260000,
    ).hex()
    if not credential or not hmac.compare_digest(digest, credential.get("digest", "")):
        store.set(key, attempts + [time.time()])
        raise HTTPException(401, "密码不正确")
    store.set(key, [])
    stamp = str(int(time.time()))
    signature = hmac.new(session_secret(), stamp.encode(), hashlib.sha256).hexdigest()
    response.set_cookie(
        "nas_session",
        stamp + "." + signature,
        httponly=True,
        samesite="strict",
        secure=request.url.scheme == "https",
        max_age=604800,
    )
    return {"ok": True}


@app.post("/api/auth/logout")
def logout(response: Response):
    response.delete_cookie("nas_session")
    return {"ok": True}


@app.get("/api/settings")
def get_settings():
    current = settings()
    required = console_auth_required()
    return {
        **current,
        "auth_enabled": required or current["auth_enabled"],
        "auth_required": required,
        "password_set": bool(store.get("password")),
    }


@app.patch("/api/settings")
def save_settings(payload: dict):
    current = settings()
    required = console_auth_required()
    password = payload.get("password")
    if password is not None and (not isinstance(password, str) or len(password) > 1024):
        raise HTTPException(422, "密码须为 1024 个字符以内的文本")
    if required and "auth_enabled" in payload and payload["auth_enabled"] is not True:
        raise HTTPException(422, "部署配置要求密码登录")
    for key in DEFAULTS:
        if key in payload and (key != "auth_enabled" or not required):
            if key in {"workspace", "max_minutes", "schedule"}:
                if not isinstance(payload[key], dict):
                    raise HTTPException(422, "设置格式无效")
                current[key] = {**current[key], **payload[key]}
            else:
                current[key] = payload[key]
    if (
        not isinstance(current["auth_enabled"], bool)
        or current["auth_enabled"]
        and not (store.get("password") or password)
    ):
        raise HTTPException(422, "启用登录前请设置密码")
    if set(current["workspace"]) != set(PLATFORMS) or any(
        type(v) is not bool for v in current["workspace"].values()
    ):
        raise HTTPException(422, "工作区开关无效")
    if set(current["max_minutes"]) != set(DEFAULTS["max_minutes"]) or set(
        current["schedule"]
    ) != set(DEFAULTS["schedule"]):
        raise HTTPException(422, "平台设置无效")
    if any(
        not isinstance(v, (int, float)) or not 1 <= v <= 1440
        for v in current["max_minutes"].values()
    ):
        raise HTTPException(422, "最大时长须为 1–1440 分钟")
    if (
        type(current["log_preview_lines"]) is not int
        or not 5 <= current["log_preview_lines"] <= 100
        or current["conversion_retries"] != 1
    ):
        raise HTTPException(422, "日志预览须为 5–100 行，转换重试固定一次")
    for value in current["schedule"].values():
        if (
            not isinstance(value, dict)
            or type(value.get("enabled")) is not bool
            or type(value.get("hours")) not in {int, float}
            or not 0.1 <= value["hours"] <= 720
        ):
            raise HTTPException(422, "同步周期无效")
    if str(current["workspace_root"]) != str(settings()["workspace_root"]):
        raise HTTPException(422, "工作区目录由部署配置指定，迁移目录须先完成队列")
    if password:
        store.set("password", hash_password(password))
        store.set("session_secret", secrets.token_hex(32))
    store.set("preferences", current)
    return get_settings()


@app.get("/api/notifications")
def notification_settings():
    from .notifications import public_settings

    return public_settings(store, DATA / "bark.json")


@app.patch("/api/notifications")
def save_notification_settings(payload: dict):
    from .notifications import save_settings as save_notifications

    try:
        save_notifications(DATA / "bark.json", payload)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    return notification_settings()


@app.get("/api/overview")
def overview():
    with store.connect() as db:
        workers = [store.decode(row) for row in db.execute("SELECT * FROM workers")]
        counts = {
            **{
                table: dict(
                    db.execute(
                        f"SELECT state,count(*) FROM {table} WHERE platform IN (" + ",".join("?" for _ in PLATFORMS) + ") GROUP BY state",
                        list(PLATFORMS),
                    ).fetchall()
                )
                for table in ("tasks", "assets")
            },
            "errors": store.active_error_count(),
        }
        latest = {
            key: store.decode(row)
            if (
                row := db.execute(
                    "SELECT * FROM tasks WHERE platform=? ORDER BY created DESC LIMIT 1",
                    (key,),
                ).fetchone()
            )
            else None
            for key in PLATFORMS
        }
        last_sync = dict(db.execute(
            "SELECT platform,MAX(updated) FROM tasks WHERE state='complete' AND kind='sync' GROUP BY platform"
        ).fetchall())
        last_download = dict(db.execute(
            "SELECT platform,MAX(updated) FROM records WHERE state='complete' GROUP BY platform"
        ).fetchall())
    return {
        "version": VERSION,
        "counts": counts,
        "workers": workers,
        "platforms": [
            {
                "key": key,
                "name": name,
                "configured": public_config(key)["configured"],
                "workspace": settings()["workspace"][key],
                "latest": latest[key],
                "last_success": (
                    max(last_download.get(key, 0), store.get("telegram_last_success", 0))
                    if key == "telegram" else last_download.get(key) if key == "xhs" else last_sync.get(key)
                ),
                "next_run": store.get("due:" + key),
                "max_minutes": settings()["max_minutes"].get(key),
            }
            for key, name in PLATFORMS.items()
        ],
        "updates": store.get("upstreams", {}),
        "recent": store.page("tasks", limit=5)["items"],
        "browser_push": store.browser_push_summary(),
        "schedule": settings()["schedule"],
    }


@app.get("/api/platforms/{platform}/settings")
def platform_config(platform: str):
    if platform not in PLATFORMS:
        raise HTTPException(404)
    return public_config(platform)


@app.patch("/api/platforms/{platform}/settings")
async def save_platform_config(platform: str, payload: dict):
    if platform not in PLATFORMS:
        raise HTTPException(404)
    config = read_json(CONFIG_PATHS[platform])
    fields = payload.get("fields", {})
    if not isinstance(fields, dict) or len(fields) > 200:
        raise HTTPException(422, "设置格式无效")
    # Hash-only credentials are never accepted as arbitrary input.
    if any(k.split(".")[-1] == "admin_password_hash" for k in fields):
        raise HTTPException(422)
    if platform in THRESHOLDS:
        key = THRESHOLDS[platform][0]
        if key in fields and (
            type(fields[key]) is not int or not 1 <= fields[key] <= 1000
        ):
            raise HTTPException(422, "连续已下载停止数须为 1–1000 的整数")
    if platform == "telegram":
        async with httpx.AsyncClient(timeout=90) as client:
            try:
                response = await client.post(
                    os.getenv("TELEGRAM_URL", "http://telegram-worker:8000")
                    + "/api/settings",
                    json=fields,
                    headers={"X-NAS-Download-Token": TOKEN},
                )
                if response.is_error:
                    raise HTTPException(response.status_code, sanitize(response.text))
            except httpx.HTTPError:
                raise HTTPException(503, "Telegram 服务不可用，设置未保存")
        return public_config(platform)
    if platform == "xhs":
        for path_key, path_label in (
            ("single_work_path", "单个作品保存目录"),
            ("liked_work_path", "点赞保存目录"),
            ("saved_work_path", "收藏保存目录"),
        ):
            if path_key not in fields:
                continue
            raw_path = fields.get(path_key, "")
            if not isinstance(raw_path, str) or (
                raw_path.strip()
                and not (
                    Path(raw_path.strip()).is_absolute()
                    or PurePosixPath(raw_path.strip()).is_absolute()
                )
            ):
                raise HTTPException(422, f"{path_label}必须是容器绝对路径")
            fields[path_key] = raw_path.strip()
        upstream_path = Path(
            os.getenv("XHS_SETTINGS_PATH", "/xhs-volume/settings.json")
        )
        value = read_json(upstream_path)
        apply_fields(
            value,
            {
                k.removeprefix("upstream."): v
                for k, v in fields.items()
                if k.startswith("upstream.")
            },
        )
        write_json(upstream_path, value)
        fields = {k: v for k, v in fields.items() if not k.startswith("upstream.")}
    apply_fields(config, fields)
    write_json(CONFIG_PATHS[platform], config)
    credential = payload.get("credential", "")
    if credential:
        if platform == "xhs":
            upstream = Path(os.getenv("XHS_SETTINGS_PATH", "/xhs-volume/settings.json"))
            value = read_json(upstream)
            value["cookie"] = str(credential)
            write_json(upstream, value)
        elif platform in {"x", "douyin", "pixiv"}:
            key = "refresh_token_file" if platform == "pixiv" else "cookie_file"
            target = Path(config.get(key) or f"/config/{platform}/{key}.txt")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(str(credential), encoding="utf-8")
            os.chmod(target, 0o600)
    store.log(platform, "平台设置已更新")
    return public_config(platform)


@app.get("/api/{table}")
def list_rows(
    table: str,
    page: int = Query(1, ge=1),
    limit: int = Query(30, ge=1, le=100),
    platform: str = "",
    state: str = "",
    q: str = "",
):
    if table == "workspace":
        return workspace_status()
    if table == "errors":
        if platform and platform not in PLATFORMS:
            raise HTTPException(422, "未知平台")
        data = store.page("records", page, limit, platform=platform, query=q, errors=True)
        for row in data['items']:
            row['metadata']['error'] = sanitize(row['metadata'].get('error', ''))
        return data
    if table not in {"tasks", "assets", "records", "logs"}:
        raise HTTPException(404)
    return store.page(table, page, limit, platform, state, q)


@app.delete("/api/errors/x/{identifier}")
def dismiss_x_error(identifier: str):
    return dismiss_error("x", identifier)


@app.delete("/api/errors/{platform}/{identifier}")
def dismiss_error(platform: str, identifier: str):
    if platform not in PLATFORMS:
        raise HTTPException(404)
    if not store.dismiss_browser_error(platform, identifier):
        raise HTTPException(404, "错误记录不存在或已删除")
    return {"ok": True}


@app.get("/api/logs/export/all")
def export_logs(platform: str = "", q: str = ""):
    clauses, params = ["id <= ?"], []
    with store.connect() as db:
        upper = db.execute("SELECT COALESCE(MAX(id),0) FROM logs").fetchone()[0]
    params.append(upper)
    if platform:
        clauses.append("platform = ?")
        params.append(platform)
    if q:
        clauses.append("message LIKE ?")
        params.append("%" + q + "%")

    def stream():
        cursor = upper + 1
        while True:
            with store.connect() as db:
                rows = db.execute(
                    "SELECT * FROM logs WHERE "
                    + " AND ".join(clauses)
                    + " AND id < ? ORDER BY id DESC LIMIT 100",
                    [*params, cursor],
                ).fetchall()
            for row in rows:
                yield f"{time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(row['created']))} [{row['platform']}] {row['level']} {row['message']}\n"
            if not rows:
                break
            cursor = rows[-1]["id"]

    return StreamingResponse(
        stream(),
        media_type="text/plain",
        headers={"Content-Disposition": 'attachment; filename="nas-download.log"'},
    )


@app.get("/api/detail/{table}/{identifier}")
def row_detail(table: str, identifier: str):
    if table not in {"tasks", "assets"}:
        raise HTTPException(404)
    with store.connect() as db:
        value = db.execute(
            f"SELECT * FROM {table} WHERE id=?", (identifier,)
        ).fetchone()
    if not value:
        raise HTTPException(404)
    return store.decode(value)


@app.post("/api/tasks")
def add_task(payload: dict):
    platform = payload.get("platform")
    kind = payload.get("kind", "sync")
    if (
        platform not in {"x", "pixiv", "douyin", "xhs"}
        or kind not in {"sync", "links", "retry", "test", "oauth-start", "oauth-finish"}
        or kind.startswith("oauth-")
        and platform != "pixiv"
        or kind == "test"
        and platform == "xhs"
    ):
        raise HTTPException(422, "任务无效")
    task_payload = payload.get("payload", {})
    if not isinstance(task_payload, dict):
        raise HTTPException(422, "任务参数无效")
    if payload.get("kind") == "links":
        urls = task_payload.get("urls", [])
        from urllib.parse import urlparse

        domains = {
            "x": {"x.com", "twitter.com"},
            "pixiv": {"www.pixiv.net", "pixiv.net"},
            "douyin": {"www.douyin.com", "v.douyin.com", "douyin.com"},
            "xhs": {"www.xiaohongshu.com", "xiaohongshu.com", "xhslink.com"},
        }
        if (
            not isinstance(urls, list)
            or not 1 <= len(urls) <= 500
            or any(
                not isinstance(u, str)
                or urlparse(u).hostname not in domains.get(platform, set())
                for u in urls
            )
        ):
            raise HTTPException(422, "请提交所选平台的有效链接，最多 500 条")
        task_payload["urls"] = list(dict.fromkeys(urls))
    if platform == "xhs" and kind == "links":
        destination = task_payload.get("destination", "batch")
        if destination not in {"batch", "single"}:
            raise HTTPException(422, "保存类型无效")
        if destination == "single" and len(task_payload["urls"]) != 1:
            raise HTTPException(422, "单个作品发送只能包含一条链接")
        task_payload["destination"] = destination
        category = task_payload.get("category", "")
        if category is None:
            category = ""
        if not isinstance(category, str) or category.strip().lower() not in {"", "liked", "saved"}:
            raise HTTPException(422, "保存分类无效")
        clean_category = category.strip().lower()
        if clean_category:
            task_payload["category"] = clean_category
        else:
            task_payload.pop("category", None)
    if platform == "xhs" and kind == "links":
        identifier, accepted = store.enqueue_xhs_links(task_payload)
        return {"id": identifier, "created": bool(accepted), "accepted": accepted}
    identifier, created = store.enqueue(
        platform, payload.get("kind", "sync"), task_payload
    )
    return {"id": identifier, "created": created}


@app.get("/api/browser-push/token")
def browser_push_token():
    value = store.get("browser_submit_token")
    if not value:
        value = secrets.token_urlsafe(32)
        store.set("browser_submit_token", value)
    return {"token": value}


@app.post("/api/browser-push/token/rotate")
def rotate_browser_push_token():
    value = secrets.token_urlsafe(32)
    store.set("browser_submit_token", value)
    store.log("system", "浏览器推送授权 Token 已重新生成")
    return {"token": value}


def _normalize_xhs_category(raw_category="", account="") -> str:
    val = str(raw_category or "").strip().lower()
    if val in {"liked", "saved"}:
        return val
    acct = str(account or "").strip().lower()
    if acct.endswith(":liked") or acct == "liked":
        return "liked"
    if acct.endswith(":saved") or acct == "saved":
        return "saved"
    return ""


@app.get("/api/browser-push/runs/{run_id}")
def browser_push_run_status(run_id: str):
    data = store.get_bg_run(run_id)
    if not data:
        return {"found": False, "run": None}
    return {"found": True, "run": data}


@app.get("/api/browser-push/errors")
def browser_push_errors(
    platform: str = "",
    limit: int = Query(200, ge=1, le=500),
):
    if platform not in {"x", "xhs"}:
        raise HTTPException(422, "平台筛选仅支持 x 或 xhs")
    items = store.list_browser_errors(platform, limit=limit)
    for item in items:
        item["error"] = sanitize(item.get("error", ""))
    return {"ok": True, "platform": platform, "items": items, "total": len(items)}


@app.post("/api/browser-push/errors/dismiss")
def browser_push_dismiss_error(payload: dict):
    if not isinstance(payload, dict):
        raise HTTPException(422, "请求格式无效")
    platform = str(payload.get("platform") or "").strip().lower()
    source_id = str(payload.get("source_id") or "").strip()
    if platform not in {"x", "xhs"} or not source_id or len(source_id) > 120:
        raise HTTPException(422, "平台或条目 ID 无效")
    if not store.dismiss_browser_error(platform, source_id):
        raise HTTPException(404, "错误记录不存在或已隐藏")
    return {"ok": True}


@app.get("/api/browser-push/status")
def browser_push_status(
    platform: str = "",
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=100),
):
    if platform and platform not in {"x", "xhs"}:
        raise HTTPException(422, "平台筛选仅支持 x 或 xhs")
    return {
        "summary": store.browser_push_summary(),
        "history": store.list_browser_pushes(page, limit, platform),
        "token_configured": bool(store.get("browser_submit_token")),
        "x_baseline_count": store.x_baseline_count(),
    }


@app.post("/api/browser-push/report")
def browser_push_report(payload: dict, request: Request):
    if not isinstance(payload, dict):
        raise HTTPException(422, "上报格式无效")
    platform = str(payload.get("platform") or "").strip().lower()
    platform = {"xiaohongshu": "xhs", "redbook": "xhs", "twitter": "x"}.get(platform, platform)
    source_mode = str(payload.get("source_mode") or "bg").strip().lower()
    status = str(payload.get("status") or "").strip().lower()
    if platform not in {"x", "xhs"} or status not in {"empty", "error", "ok"}:
        raise HTTPException(422, "平台上报参数无效")
    if source_mode not in {"bg", "workbench", "single", "unknown"}:
        source_mode = "bg"
    account = sanitize(str(payload.get("account") or ""))[:100]
    message = sanitize(str(payload.get("message") or ""))[:500]
    discovered = max(0, int(payload.get("discovered") or 0))
    batch_id = str(payload.get("batch_id") or "").strip()[:80]
    run_id = str(payload.get("run_id") or "").strip()[:100]
    store.record_browser_push(
        platform,
        source_mode,
        status,
        batch_id=batch_id,
        account=account,
        discovered=discovered,
        message=message,
        client_ip=request.client.host if request.client else "",
    )
    if run_id:
        bg_status = "failed" if status == "error" else "ok"
        bg_reason = (
            "no_new_items"
            if status == "empty"
            else (message or "报告失败")
            if status == "error"
            else "ok"
        )
        accepted_count = max(0, int(payload.get("accepted") or 0))
        submitted_count = max(0, int(payload.get("submitted") or 0))
        skipped_count = max(0, int(payload.get("skipped") or 0))
        raw_item_count = payload.get("item_count")
        item_count = (
            max(0, int(raw_item_count))
            if raw_item_count is not None
            else accepted_count
            if payload.get("accepted") is not None
            else submitted_count
        )
        run_payload = {
            "reason": bg_reason,
            "itemCount": item_count,
            "submitted": submitted_count,
            "skipped": skipped_count,
            "discovered": discovered,
            "anchorUpdated": False,
            "message": message,
            "finishedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }
        if platform == "xhs":
            category = _normalize_xhs_category(payload.get("category", ""), account)
            if category:
                run_payload["category"] = category
                run_payload["mode"] = category
        task_id = str(payload.get("task_id") or "").strip()[:64]
        if task_id:
            run_payload["taskId"] = task_id
        store.save_bg_run(
            run_id,
            platform,
            bg_status,
            run_payload,
        )
    if status == "error":
        store.log(platform, f"浏览器脚本报告异常：{message or '未知原因'}", "warning")
    return {"ok": True}


def _existing_x_done_ids(identifiers: list[str]) -> set[str]:
    if not identifiers:
        return set()
    config = read_json(CONFIG_PATHS["x"])
    redownload_missing = bool(config.get("redownload_missing_files"))
    done: set[str] = set()
    wanted = {str(i) for i in identifiers}
    slots = ",".join("?" for _ in identifiers)
    with store.connect() as db:
        done.update(
            str(row[0])
            for row in db.execute(
                f"SELECT source_id FROM x_download_baseline WHERE source_id IN ({slots})",
                identifiers,
            ).fetchall()
        )
        rows = db.execute(
            f"SELECT source_id,state,files FROM records WHERE platform='x' AND source_id IN ({slots})",
            identifiers,
        ).fetchall()
        active_tasks = db.execute(
            "SELECT payload FROM tasks WHERE platform='x' AND kind='direct' AND state IN ('queued','running')"
        ).fetchall()
    for row in rows:
        if row["state"] == "processing":
            done.add(str(row["source_id"]))
        elif row["state"] == "complete":
            if not redownload_missing:
                done.add(str(row["source_id"]))
            else:
                files = json.loads(row["files"] or "[]")
                if files and all(Path(p).is_file() for p in files):
                    done.add(str(row["source_id"]))
    for task_row in active_tasks:
        for entry in json.loads(task_row[0] or "{}").get("items") or []:
            tid = str(entry.get("tweet_id") or "")
            if tid in wanted:
                done.add(tid)
    return done


@app.post("/api/x/direct")
def browser_x_direct(payload: dict, request: Request):
    try:
        normalized = normalize_direct_payload(payload)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None

    batch_id = str(payload.get("batch_id") or "").strip()[:80]
    run_id = str(payload.get("run_id") or "").strip()[:100]
    source_mode = str(payload.get("source_mode") or "workbench").strip().lower()
    if source_mode not in {"bg", "workbench", "single", "error_retry"}:
        source_mode = "workbench"
    force = bool(payload.get("force")) or source_mode == "error_retry"
    destination = str(payload.get("destination") or "batch").strip().lower()
    if destination not in {"batch", "single"}:
        raise HTTPException(422, "保存类型无效")
    account = sanitize(str(payload.get("account") or ""))[:100]
    discovered = max(len(normalized), int(payload.get("discovered") or len(normalized)))

    payload_hash = hashlib.sha256(
        json.dumps(
            {"items": normalized, "destination": destination, "force": force},
            sort_keys=True,
            ensure_ascii=False,
        ).encode()
    ).hexdigest()
    if batch_id:
        cached = store.get_push_batch("x", batch_id)
        if cached:
            if cached["payload_hash"] != payload_hash:
                raise HTTPException(409, "批次 ID 与提交清单不一致")
            return {**cached["response"], "idempotent_replay": True}

    already_done = _existing_x_done_ids([item["tweet_id"] for item in normalized])
    to_queue = []
    unresolvable = []
    skipped_count = 0

    for item in normalized:
        if item["tweet_id"] in already_done:
            skipped_count += 1
            continue
        if not item["media"] and item["unresolvable_reason"]:
            unresolvable.append(item)
            continue
        to_queue.append(item)

    if unresolvable:
        for item in unresolvable:
            record(
                {
                    "platform": "x",
                    "source_id": item["tweet_id"],
                    "state": "failed",
                    "files": [],
                    "metadata": {
                        "url": item["url"],
                        "author": item["author"],
                        "title": item["title"],
                        "source_mode": "direct",
                        "quoted_from": item["quoted_from"],
                        "direct_unresolvable": True,
                        "retry_exhausted": True,
                        "attempts": X_MAX_ATTEMPTS,
                        "error": f"未解析到可下载直链 ({item['unresolvable_reason']})",
                    },
                }
            )

    task_id = ""
    created = False
    if to_queue:
        task_id, created = store.enqueue(
            "x",
            "direct",
            {
                "items": to_queue,
                "destination": destination,
                "source_mode": source_mode,
                **({"force": True} if force else {}),
            },
        )

    accepted = len(to_queue) if created else 0
    if to_queue and not created:
        skipped_count += len(to_queue)

    response = {
        "ok": True,
        "submitted": len(normalized),
        "valid": len(normalized),
        "accepted": accepted,
        "skipped": skipped_count,
        "unresolvable": len(unresolvable),
        "invalid": [],
        "queue_file": "持久任务队列",
        "triggered": {"ok": True},
        "task_id": task_id,
        "batch_id": batch_id,
        "mode": "direct",
    }

    push_status = (
        "queued"
        if accepted > 0
        else "duplicate"
        if to_queue or skipped_count > 0
        else "empty"
    )
    store.record_browser_push(
        "x",
        source_mode,
        push_status,
        batch_id=batch_id,
        account=account,
        submitted=len(normalized),
        accepted=accepted,
        skipped=skipped_count,
        unresolvable=len(unresolvable),
        discovered=discovered,
        task_id=task_id,
        message=f"直链推送：新增 {accepted}，跳过 {skipped_count}"
        + (f"，异常直链 {len(unresolvable)}" if unresolvable else ""),
        client_ip=request.client.host if request.client else "",
    )
    if batch_id:
        store.save_push_batch("x", batch_id, payload_hash, response)
    if run_id:
        store.save_bg_run(
            run_id,
            "x",
            "ok",
            {
                "reason": "pushed",
                "itemCount": accepted,
                "submitted": len(normalized),
                "skipped": skipped_count,
                "unresolvable": len(unresolvable),
                "taskId": task_id,
                "anchorUpdated": True,
                "finishedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            },
        )
    return response


@app.post("/api/x/reconcile")
@app.post("/internal/x/reconcile")
def browser_x_reconcile(payload: dict):
    ids = payload.get("ids") if isinstance(payload, dict) else None
    if (
        not isinstance(ids, list)
        or not 1 <= len(ids) <= 500
        or any(
            not isinstance(tid, (str, int))
            or isinstance(tid, bool)
            or not X_TWEET_ID.fullmatch(str(tid).strip())
            for tid in ids
        )
    ):
        raise HTTPException(422, "每批需要 1 至 500 个推文 ID")
    clean_ids = [str(tid).strip() for tid in ids]
    redownload_missing = bool(read_json(CONFIG_PATHS["x"]).get("redownload_missing_files"))
    return {
        "states": store.x_download_states(clean_ids, redownload_missing=redownload_missing)
    }


@app.post("/api/x/baseline")
def browser_x_baseline(payload: dict, request: Request):
    ids = payload.get("ids") if isinstance(payload, dict) else None
    if (
        not isinstance(ids, list)
        or not 1 <= len(ids) <= 500
        or any(
            not isinstance(tid, (str, int))
            or isinstance(tid, bool)
            or not X_TWEET_ID.fullmatch(str(tid).strip())
            for tid in ids
        )
    ):
        raise HTTPException(422, "每批需要 1 至 500 个推文 ID")
    clean_ids = [str(tid).strip() for tid in ids]
    added, unique_count = store.add_x_baseline(clean_ids)
    total = store.x_baseline_count()
    account = sanitize(str(payload.get("account") or ""))[:100]
    source_mode = str(payload.get("source_mode") or "workbench").strip().lower()
    if source_mode not in {"bg", "workbench", "single"}:
        source_mode = "workbench"
    if added > 0:
        store.log("x", f"X 基线导入：提交 {unique_count} 条，新增 {added} 条（累计 {total}）")
    store.record_browser_push(
        "x",
        source_mode,
        "ok",
        account=account,
        submitted=len(clean_ids),
        accepted=added,
        skipped=unique_count - added,
        discovered=unique_count,
        message=f"基线导入：提交 {unique_count} 条，新增 {added} 条，已存在 {unique_count - added} 条",
        client_ip=request.client.host if request.client else "",
    )
    return {
        "ok": True,
        "submitted": len(clean_ids),
        "unique": unique_count,
        "added": added,
        "existing": unique_count - added,
        "baseline_total": total,
    }


@app.post("/api/xhs/reconcile")
@app.post("/internal/xhs/reconcile")
def browser_xhs_reconcile(payload: dict):
    ids = payload.get("ids")
    if not isinstance(ids, list) or not 1 <= len(ids) <= 500 or any(
        not isinstance(note, str) or not XHS_ID.fullmatch(note) for note in ids
    ):
        raise HTTPException(422, "每批需要 1 至 500 个作品 ID")
    return {"states": store.xhs_download_states([note.lower() for note in ids])}


@app.post("/api/xhs/links")
def browser_links(payload: dict, request: Request):
    if not isinstance(payload, dict):
        raise HTTPException(422, "提交格式无效")
    urls = payload.get("urls", [])
    destination = payload.get("destination", "batch")
    batch_id = str(payload.get("batch_id") or "").strip()[:80]
    run_id = str(payload.get("run_id") or "").strip()[:100]
    source_mode = str(
        payload.get("source_mode")
        or ("single" if destination == "single" else "workbench")
    ).strip().lower()
    if source_mode not in {"bg", "workbench", "single", "error_retry"}:
        source_mode = "workbench"
    force_retry = bool(payload.get("force_retry")) or source_mode == "error_retry"
    account = sanitize(str(payload.get("account") or ""))[:100]
    raw_category = payload.get("category", "")
    if raw_category is not None and str(raw_category).strip():
        val_cat = str(raw_category).strip().lower()
        if val_cat not in {"liked", "saved"}:
            raise HTTPException(422, "保存分类无效")
    category = _normalize_xhs_category(raw_category, account)
    discovered = (
        max(len(urls), int(payload.get("discovered") or 0))
        if isinstance(urls, list)
        else 0
    )

    if batch_id and isinstance(urls, list) and all(isinstance(u, str) for u in urls):
        canonical_urls = list(dict.fromkeys(urls))
        hash_obj = {"urls": canonical_urls, "destination": destination}
        if category:
            hash_obj["category"] = category
        if force_retry:
            hash_obj["force_retry"] = True
        payload_hash = hashlib.sha256(
            json.dumps(hash_obj, sort_keys=True, ensure_ascii=False).encode()
        ).hexdigest()
        cached = store.get_push_batch("xhs", batch_id)
        if cached:
            if cached["payload_hash"] != payload_hash:
                raise HTTPException(409, "批次 ID 与提交内容不一致")
            return {**cached["response"], "idempotent_replay": True}
    else:
        payload_hash = ""

    task_payload = {"urls": urls, "destination": destination}
    if category:
        task_payload["category"] = category
    if force_retry:
        task_payload["force_retry"] = True
    result = add_task({
        "platform": "xhs",
        "kind": "links",
        "payload": task_payload,
    })
    unique_count = len(set(urls))
    accepted = result["accepted"]
    skipped = unique_count - accepted
    response = {
        "ok": True,
        "submitted": len(urls),
        "valid": unique_count,
        "accepted": accepted,
        "skipped": skipped,
        "invalid": [],
        "queue_file": "持久任务队列",
        "triggered": {"ok": True},
        "task_id": result["id"],
        "batch_id": batch_id,
    }
    store.record_browser_push(
        "xhs",
        source_mode,
        "queued" if result["created"] else "duplicate",
        batch_id=batch_id,
        account=account,
        submitted=len(urls),
        accepted=accepted,
        skipped=skipped,
        discovered=discovered,
        task_id=result["id"],
        message=f"链接推送：新增 {accepted}，重复跳过 {skipped}",
        client_ip=request.client.host if request.client else "",
    )
    if batch_id and payload_hash:
        store.save_push_batch("xhs", batch_id, payload_hash, response)
    if run_id:
        store.save_bg_run(
            run_id,
            "xhs",
            "ok",
            {
                "reason": "pushed",
                "mode": category or "liked",
                "category": category,
                "itemCount": len(urls),
                "accepted": accepted,
                "skipped": skipped,
                "taskId": result["id"],
                "finishedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            },
        )
    return response


@app.post("/api/xhs/direct")
def browser_xhs_direct(payload: dict, request: Request):
    try:
        normalized = normalize_xhs_direct_payload(payload)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None

    batch_id = str(payload.get("batch_id") or "").strip()[:80]
    run_id = str(payload.get("run_id") or "").strip()[:100]
    source_mode = str(payload.get("source_mode") or "error_retry").strip().lower()
    if source_mode not in {"bg", "workbench", "single", "error_retry"}:
        source_mode = "error_retry"
    destination = str(payload.get("destination") or "batch").strip().lower()
    if destination not in {"batch", "single"}:
        raise HTTPException(422, "保存类型无效")
    account = sanitize(str(payload.get("account") or ""))[:100]
    raw_category = payload.get("category", "")
    if raw_category is not None and str(raw_category).strip():
        if str(raw_category).strip().lower() not in {"liked", "saved"}:
            raise HTTPException(422, "保存分类无效")
    category = _normalize_xhs_category(raw_category, account)
    discovered = max(len(normalized), int(payload.get("discovered") or len(normalized)))

    payload_hash = hashlib.sha256(
        json.dumps(
            {"items": normalized, "destination": destination, "category": category},
            sort_keys=True,
            ensure_ascii=False,
        ).encode()
    ).hexdigest()
    if batch_id:
        cached = store.get_push_batch("xhs_direct", batch_id)
        if cached:
            if cached["payload_hash"] != payload_hash:
                raise HTTPException(409, "批次 ID 与提交清单不一致")
            return {**cached["response"], "idempotent_replay": True}

    states = store.xhs_download_states([item["note_id"] for item in normalized])
    to_queue = []
    skipped_count = 0
    for item in normalized:
        if states.get(item["note_id"]) in {"archived", "pending"}:
            skipped_count += 1
            continue
        to_queue.append(item)

    task_id = ""
    created = False
    if to_queue:
        task_payload = {
            "items": to_queue,
            "destination": destination,
            "source_mode": source_mode,
            "force": True,
        }
        if category:
            task_payload["category"] = category
        task_id, created = store.enqueue("xhs", "direct", task_payload)

    accepted = len(to_queue) if created else 0
    if to_queue and not created:
        skipped_count += len(to_queue)

    response = {
        "ok": True,
        "submitted": len(normalized),
        "valid": len(normalized),
        "accepted": accepted,
        "skipped": skipped_count,
        "invalid": [],
        "queue_file": "持久任务队列",
        "triggered": {"ok": True},
        "task_id": task_id,
        "batch_id": batch_id,
        "mode": "direct",
    }
    push_status = (
        "queued"
        if accepted > 0
        else "duplicate"
        if to_queue or skipped_count > 0
        else "empty"
    )
    store.record_browser_push(
        "xhs",
        source_mode,
        push_status,
        batch_id=batch_id,
        account=account,
        submitted=len(normalized),
        accepted=accepted,
        skipped=skipped_count,
        discovered=discovered,
        task_id=task_id,
        message=f"小红书浏览器直推：新增 {accepted}，跳过 {skipped_count}",
        client_ip=request.client.host if request.client else "",
    )
    if batch_id:
        store.save_push_batch("xhs_direct", batch_id, payload_hash, response)
    if run_id:
        store.save_bg_run(
            run_id,
            "xhs",
            "ok",
            {
                "reason": "pushed",
                "mode": category or "liked",
                "category": category,
                "itemCount": accepted,
                "submitted": len(normalized),
                "skipped": skipped_count,
                "taskId": task_id,
                "finishedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            },
        )
    return response


@app.post("/api/tasks/{identifier}/{action}")
def task_action(identifier: str, action: str):
    with store.connect() as db:
        row = db.execute("SELECT * FROM tasks WHERE id=?", (identifier,)).fetchone()
        if not row:
            raise HTTPException(404)
        if action == "retry" and row["platform"] not in PLATFORMS:
            raise HTTPException(409, "该平台已移除，无法重试")
        if action == "retry" and row["state"] in {
            "failed",
            "interrupted",
            "limited",
            "cancelled",
        }:
            # Interrupted execution must have an expired lease before being restarted.
            if row["lease"] and row["lease"] > time.time():
                raise HTTPException(409, "执行仍在结束中")
            db.execute(
                "UPDATE tasks SET state='queued',owner=NULL,error='',updated=? WHERE id=?",
                (time.time(), identifier),
            )
        elif action == "cancel" and row["state"] in {"queued", "running"}:
            db.execute(
                "UPDATE tasks SET state='cancelled',updated=? WHERE id=?",
                (time.time(), identifier),
            )
        else:
            raise HTTPException(409, "当前任务不能执行该操作")
    return {"ok": True}


@app.post("/api/updates/check")
async def updates():
    return await asyncio.to_thread(check_updates, store, True)


@app.post("/internal/claim/{table}")
def claim(table: str, payload: dict):
    owner = str(payload["owner"])
    with store.connect() as db:
        db.execute(
            "INSERT INTO workers VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,details=excluded.details",
            (
                owner,
                json.dumps(payload.get("platforms", [])),
                time.time(),
                json.dumps(payload.get("details", {})),
            ),
        )
    return {
        "job": store.claim(
            table, owner, payload.get("platforms") if table == "tasks" else None
        ),
        "settings": settings(),
    }


@app.post("/internal/heartbeat")
def worker_heartbeat(payload: dict):
    with store.connect() as db:
        db.execute(
            "INSERT INTO workers VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,details=excluded.details",
            (
                str(payload["owner"]),
                json.dumps(payload.get("platforms", [])),
                time.time(),
                json.dumps(payload.get("details", {})),
            ),
        )
    return {"settings": settings()}


@app.post("/internal/telegram/history")
def telegram_history(payload: dict):
    from .telegram import apply_history

    try:
        apply_history(store, payload.get("items"))
    except ValueError:
        raise HTTPException(422, "Telegram 历史格式无效") from None
    return {"ok": True}


@app.post("/internal/bypass/claim")
def bypass_claim(payload: dict):
    job = (
        store.claim("assets", str(payload["owner"]))
        if not workspace_status()["available"]
        else None
    )
    return {"job": job, "settings": settings()}


@app.get("/internal/archive/{identifier}")
def archive_plan(identifier: str):
    if not ASSET_ID.fullmatch(identifier):
        raise HTTPException(404)
    with store.connect() as db:
        row = db.execute("SELECT * FROM assets WHERE id=?", (identifier,)).fetchone()
    if not row:
        raise HTTPException(404)
    if row["state"] not in {"publishing", "interrupted", "complete"}:
        raise HTTPException(409, "入库任务不在可恢复状态")
    root = Path(settings()["workspace_root"]).resolve()
    keys = ("source", "original_target", "target") if row["state"] == "complete" else (
        "source", "original_target"
    )
    try:
        canonical = all(allowed_path(row[key]) == Path(row[key]) for key in keys)
    except (OSError, RuntimeError):
        canonical = False
    if not canonical:
        raise HTTPException(422, "入库任务路径已变更")
    source, target = Path(row["source"]), Path(row["original_target"])
    if root not in source.parents or target.is_relative_to(root):
        raise HTTPException(422, "入库任务的工作区或归档目录无效")
    return {"job": store.decode(row), "workspace_root": str(root)}


@app.post("/internal/archive/{identifier}")
def authorize_archive(identifier: str, payload: dict):
    if not ASSET_ID.fullmatch(identifier):
        raise HTTPException(404)
    owner, attempt = payload.get("owner"), payload.get("attempt")
    if not isinstance(owner, str) or not owner or type(attempt) is not int or attempt < 1:
        raise HTTPException(422, "无效的入库任务身份")
    with store.connect() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT state FROM assets WHERE id=? AND owner=? AND attempt=?",
            (identifier, owner, attempt),
        ).fetchone()
        if (
            not row
            or row["state"] not in {"publishing", "interrupted", "complete"}
            or not receipt_path(store.path.parent, identifier, attempt).is_file()
        ):
            raise HTTPException(409, "入库任务或收据已过期")
        if row["state"] != "complete":
            now = time.time()
            if db.execute(
                "SELECT 1 FROM assets WHERE id<>? AND state IN ('processing','publishing') AND lease>=?",
                (identifier, now),
            ).fetchone():
                raise HTTPException(409, "另一个入库任务正在运行")
            db.execute(
                "UPDATE assets SET state='publishing',lease=?,updated=? WHERE id=?",
                (now + 90, now, identifier),
            )
        return {"state": row["state"]}


@app.get("/internal/failed/{platform}")
def failed_records(platform: str, page: int = 1):
    return store.page("records", page, 100, platform, "failed")


@app.post("/internal/execution/{table}/{identifier}")
def report(table: str, identifier: str, payload: dict):
    owner, attempt = payload.pop("owner"), payload.pop("attempt")
    payload["lease"] = (
        time.time()
        if payload.get("state") in {"complete", "failed", "limited", "cancelled"}
        else time.time() + 90
    )
    if not store.update_execution(table, identifier, owner, attempt, **payload):
        raise HTTPException(409, "执行已取消或过期")
    if table == "assets" and payload.get("state") in {"complete", "failed"}:
        reconcile_asset(identifier)
    return {"ok": True}


def reconcile_asset(identifier):
    with store.connect() as db:
        asset = db.execute("SELECT * FROM assets WHERE id=?", (identifier,)).fetchone()
        details = json.loads(asset["details"])
        source_id = str(details.get("source_id", identifier))
        record = db.execute(
            "SELECT * FROM records WHERE platform=? AND source_id=?",
            (asset["platform"], source_id),
        ).fetchone()
        files = json.loads(record["files"]) if record else [asset["source"]]
        if asset["state"] == "complete":
            files = [
                asset["target"] if item == asset["source"] else item for item in files
            ]
        siblings = db.execute(
            "SELECT source,target,state,reason FROM assets WHERE platform=? AND json_extract(details,'$.source_id')=?",
            (asset["platform"], source_id),
        ).fetchall()
        relevant = [
            row for row in siblings if row["source"] in files or row["target"] in files
        ]
        pending = any(row["state"] not in {"complete", "deleted"} for row in relevant)
        failed = next((row for row in relevant if row["state"] == "failed"), None)
        deleted = any(row["state"] == "deleted" for row in relevant)
        metadata = (
            json.loads(record["metadata"]) if record else details.get("metadata", {})
        )
        if failed:
            metadata["error"] = sanitize(failed["reason"] or "处理失败")
        state = (
            "deleted"
            if deleted
            else "failed"
            if failed or metadata.get("download_incomplete")
            else "processing"
            if pending
            else "complete"
        )
        db.execute(
            "INSERT INTO records VALUES(?,?,?,?,?,?) ON CONFLICT(platform,source_id) DO UPDATE SET state=excluded.state,files=excluded.files,metadata=excluded.metadata,updated=excluded.updated",
            (
                asset["platform"],
                source_id,
                state,
                json.dumps(files),
                json.dumps(metadata, ensure_ascii=False),
                time.time(),
            ),
        )


@app.get("/internal/workspace/status")
def workspace_status():
    with store.connect() as db:
        rows = db.execute(
            "SELECT * FROM workers WHERE updated>?", (time.time() - 45,)
        ).fetchall()
        saved = db.execute(
            "SELECT COALESCE(SUM(MAX(source_bytes-output_bytes,0)),0) FROM assets "
            "WHERE state='complete' AND output_bytes>0"
        ).fetchone()[0]
    worker_ready = any(
        "media" in json.loads(row["roles"]) and json.loads(row["details"]).get("ready")
        for row in rows
    )
    root = Path(settings()["workspace_root"])
    available = worker_ready and root.is_dir() and os.access(root, os.W_OK)
    return {
        "settings": settings(),
        "available": available,
        "saved_bytes_total": saved,
        "reason": "" if available else "工作区或硬件处理服务不可用，原件直接入库",
    }


@app.get("/internal/task/{identifier}")
def execution_state(identifier: str):
    with store.connect() as db:
        row = db.execute("SELECT state FROM tasks WHERE id=?", (identifier,)).fetchone()
    return {"state": row[0] if row else "missing"}


@app.post("/internal/logs")
def log(payload: dict):
    store.log(
        payload.get("platform", "system"),
        sanitize(payload.get("message", "")),
        payload.get("level", "info"),
        payload.get("task_id", ""),
        payload.get("event_id", ""),
    )
    return {"ok": True}


@app.api_route("/internal/checkpoint/{platform}/{source}", methods=["GET", "POST"])
async def checkpoint(platform: str, source: str, request: Request):
    with store.connect() as db:
        if request.method == "POST":
            payload = await request.json()
            db.execute(
                "INSERT INTO checkpoints VALUES(?,?,?,?) ON CONFLICT(platform,source) DO UPDATE SET head=excluded.head,updated=excluded.updated",
                (platform, source, str(payload["head"]), time.time()),
            )
        row = db.execute(
            "SELECT head FROM checkpoints WHERE platform=? AND source=?",
            (platform, source),
        ).fetchone()
    return {"head": row[0] if row else ""}


@app.post("/internal/records")
def record(payload: dict):
    with store.connect() as db:
        metadata = payload.get("metadata", {})
        old = db.execute("SELECT state,metadata FROM records WHERE platform=? AND source_id=?", (payload['platform'], str(payload['source_id']))).fetchone()
        if old:
            previous_metadata = json.loads(old['metadata'])
            if previous_metadata.get('error_dismissed') and (
                payload['platform'] == 'x' or old['state'] in {'failed', 'interrupted'} and payload['state'] in {'failed', 'interrupted'}
            ):
                metadata['error_dismissed'] = True
            payload['metadata'] = metadata
        previous = metadata.get("replaces_source_id")
        if previous and str(previous).startswith("url-"):
            db.execute(
                "DELETE FROM records WHERE platform=? AND source_id=? AND state='failed' AND json_extract(metadata,'$.url')=?",
                (payload["platform"], str(previous), metadata.get("url", "")),
            )
        db.execute(
            "INSERT INTO records VALUES(?,?,?,?,?,?) ON CONFLICT(platform,source_id) DO UPDATE SET state=excluded.state,files=excluded.files,metadata=excluded.metadata,updated=excluded.updated",
            (
                payload["platform"],
                str(payload["source_id"]),
                payload["state"],
                json.dumps(payload.get("files", [])),
                json.dumps(payload.get("metadata", {}), ensure_ascii=False),
                time.time(),
            ),
        )
        ids = [
            row[0]
            for row in db.execute(
                "SELECT id FROM assets WHERE platform=? AND state IN ('complete','failed','deleted') AND json_extract(details,'$.source_id')=?",
                (payload["platform"], str(payload["source_id"])),
            )
        ]
    for identifier in ids:
        reconcile_asset(identifier)
    return {"ok": True}


@app.get("/internal/record/{platform}/{identifier}")
def get_record(platform: str, identifier: str):
    with store.connect() as db:
        row = db.execute(
            "SELECT * FROM records WHERE platform=? AND source_id=?",
            (platform, identifier),
        ).fetchone()
    if not row:
        raise HTTPException(404)
    return store.decode(row)


@app.post("/internal/records/lookup")
def lookup_records(payload: dict):
    platform, identifiers = payload.get("platform"), payload.get("source_ids")
    if (
        platform not in PLATFORMS
        or not isinstance(identifiers, list)
        or len(identifiers) > 100
        or any(not isinstance(i, str) or len(i) > 200 for i in identifiers)
    ):
        raise HTTPException(422, "记录查询无效")
    if not identifiers:
        return {"records": {}}
    with store.connect() as db:
        rows = db.execute(
            "SELECT * FROM records WHERE platform=? AND source_id IN ("
            + ",".join("?" for _ in identifiers)
            + ")",
            [platform, *identifiers],
        ).fetchall()
    return {"records": {row["source_id"]: store.decode(row) for row in rows}}


IMAGE_TYPES = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".bmp": "image/bmp",
    ".avif": "image/avif",
    ".heic": "image/heic",
    ".heif": "image/heif",
}
INLINE_MEDIA_TYPES = {
    **IMAGE_TYPES,
    ".mp4": "video/mp4",
    ".mkv": "video/x-matroska",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
    ".m4v": "video/mp4",
}
MEDIA_RESPONSE_HEADERS = {
    "Cache-Control": "private, no-store",
    "Content-Security-Policy": "sandbox; default-src 'none'",
}


def original_file_response(path: Path):
    media_type = INLINE_MEDIA_TYPES.get(path.suffix.lower())
    return FileResponse(
        path,
        media_type=media_type or "application/octet-stream",
        filename=None if media_type else path.name,
        headers=MEDIA_RESPONSE_HEADERS,
    )


@app.get("/api/records/{platform}/{identifier}/file")
def record_file(platform: str, identifier: str, index: int = Query(0, ge=0)):
    value = get_record(platform, identifier)
    if index >= len(value["files"]):
        raise HTTPException(404)
    path = allowed_path(value["files"][index])
    if not path.is_file():
        raise HTTPException(404, "文件已被移动或删除")
    return original_file_response(path)


@app.get("/api/records/{platform}/{identifier}/thumb")
def record_thumb(
    platform: str,
    identifier: str,
    index: int = Query(0, ge=0),
    w: int = Query(480, ge=120, le=1200),
):
    value = get_record(platform, identifier)
    if index >= len(value["files"]):
        raise HTTPException(404)
    path = allowed_path(value["files"][index])
    if not path.is_file():
        raise HTTPException(404, "文件已被移动或删除")
    if path.suffix.lower() not in IMAGE_TYPES:
        raise HTTPException(404, "仅支持图片缩略图")

    stat = path.stat()
    cache_key = hashlib.sha256(
        f"{path}|{stat.st_mtime_ns}|{stat.st_size}|{w}".encode()
    ).hexdigest()[:24]
    thumb_dir = DATA / "thumbs"
    thumb_path = thumb_dir / f"{cache_key}.webp"
    if thumb_path.is_file() and thumb_path.stat().st_size > 0:
        return FileResponse(
            thumb_path,
            media_type="image/webp",
            headers=MEDIA_RESPONSE_HEADERS,
        )

    tmp_thumb = thumb_dir / f"{cache_key}.{os.getpid()}.tmp.webp"
    try:
        from PIL import Image, ImageOps

        thumb_dir.mkdir(parents=True, exist_ok=True)
        with Image.open(path) as img:
            img = ImageOps.exif_transpose(img)
            if img.mode not in {"RGB", "RGBA"}:
                img = img.convert("RGBA" if "transparency" in img.info else "RGB")
            img.thumbnail((w, w * 3), Image.Resampling.LANCZOS)
            img.save(tmp_thumb, "WEBP", quality=82, method=4)
        tmp_thumb.replace(thumb_path)
        return FileResponse(
            thumb_path,
            media_type="image/webp",
            headers=MEDIA_RESPONSE_HEADERS,
        )
    except Exception:
        return original_file_response(path)
    finally:
        tmp_thumb.unlink(missing_ok=True)


def allowed_roots():
    roots = [
        Path(p).resolve()
        for p in os.getenv("NAS_MEDIA_ROOTS", "/media,/downloads,/xhs,/douyin").split(",")
        if p.strip()
    ]
    try:
        from core.config import CONFIG_PATHS, read_json
        xhs_path = CONFIG_PATHS.get("xhs")
        if xhs_path and Path(xhs_path).exists():
            xhs_cfg = read_json(xhs_path, {})
            for key in ("work_path", "single_work_path", "liked_work_path", "saved_work_path"):
                val = str(xhs_cfg.get(key) or "").strip()
                if val:
                    roots.append(Path(val).resolve())
        xhs_settings_path = os.getenv("XHS_SETTINGS_PATH", "/app/Volume/settings.json")
        if xhs_settings_path and Path(xhs_settings_path).exists():
            xhs_settings = read_json(xhs_settings_path, {})
            if xhs_settings.get("work_path"):
                roots.append(Path(xhs_settings["work_path"]).resolve())
    except Exception:
        pass
    return roots


def allowed_path(value):
    path = Path(value).resolve()
    roots = allowed_roots()
    if not any(path.is_relative_to(root) for root in roots):
        raise HTTPException(422, "文件路径不在媒体目录中")
    return path


@app.post("/internal/intake")
def intake(payload: dict):
    platform = payload["platform"]
    if platform not in PLATFORMS:
        raise HTTPException(422)
    source, target = allowed_path(payload["source"]), allowed_path(payload["target"])
    if not source.is_file() or source.stat().st_size <= 0:
        raise HTTPException(422, "下载文件不存在或为空")
    # The source must be new staged output, never an existing archive file.
    if not source.is_relative_to(Path(settings()["workspace_root"]).resolve()):
        raise HTTPException(422, "只能处理工作区中新下载的文件")
    now = time.time()
    with store.connect() as db:
        identifier = hashlib.sha256(
            (platform + "\0" + str(source)).encode()
        ).hexdigest()[:24]
        db.execute(
            "INSERT OR IGNORE INTO assets(id,platform,source,target,original_target,state,created,updated,source_bytes,details) VALUES(?,?,?,?,?,'queued',?,?,?,?)",
            (
                identifier,
                platform,
                str(source),
                str(target),
                str(target),
                now,
                now,
                source.stat().st_size,
                json.dumps(payload.get("details", {}), ensure_ascii=False),
            ),
        )
        row = db.execute(
            "SELECT id FROM assets WHERE platform=? AND source=?",
            (platform, str(source)),
        ).fetchone()
    return {"id": row[0]}


@app.get("/api/assets/{identifier}/file")
def asset_file(identifier: str):
    with store.connect() as db:
        row = db.execute("SELECT * FROM assets WHERE id=?", (identifier,)).fetchone()
    if not row:
        raise HTTPException(404)
    path = allowed_path(row["target"] if row["state"] == "complete" else row["source"])
    if not path.is_file():
        raise HTTPException(404)
    return original_file_response(path)


@app.post("/api/assets/{identifier}/{action}")
def asset_action(identifier: str, action: str):
    if not ASSET_ID.fullmatch(identifier):
        raise HTTPException(404)
    with store.connect() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT * FROM assets WHERE id=?", (identifier,)).fetchone()
        if not row:
            raise HTTPException(404)
        source = allowed_path(row["source"])
        if (
            receipt_path(store.path.parent, identifier, row["attempt"]).is_file()
            or source.with_name(".archive-" + identifier + ".json").is_file()
        ):
            raise HTTPException(409, "文件正在恢复入库记录，请先恢复处理服务")
        if action == "retry" and row["platform"] not in PLATFORMS:
            raise HTTPException(409, "该平台已移除，无法重试")
        if action == "retry" and row["state"] in {"failed", "interrupted"}:
            if row["lease"] and row["lease"] > time.time():
                raise HTTPException(409, "执行仍在结束中")
            db.execute(
                "UPDATE assets SET state='queued',reason='',updated=? WHERE id=?",
                (time.time(), identifier),
            )
        elif action == "delete" and row["state"] not in {
            "processing",
            "publishing",
            "complete",
        }:
            allowed_path(row["source"]).unlink(missing_ok=True)
            for candidate in source.parent.glob("." + source.stem + ".converted.*"):
                candidate.unlink(missing_ok=True)
            db.execute(
                "UPDATE assets SET state='deleted',updated=? WHERE id=?",
                (time.time(), identifier),
            )
            source_id = json.loads(row["details"]).get("source_id")
            if source_id:
                db.execute(
                    "UPDATE records SET state='deleted',metadata=json_set(metadata,'$.error','工作区文件已删除'),updated=? WHERE platform=? AND source_id=? AND EXISTS (SELECT 1 FROM json_each(records.files) WHERE value=?)",
                    (time.time(), row["platform"], str(source_id), row["source"]),
                )
        else:
            raise HTTPException(409, "处理中的文件不可删除；已入库文件请在归档目录管理")
    return {"ok": True}


@app.api_route("/api/telegram/{path:path}", methods=["GET", "POST", "HEAD"])
async def telegram_proxy(path: str, request: Request):
    # JSON and media only. Legacy HTML is deliberately absent from the new UI.
    if not path.startswith(("api/", "files/", "previews/")) or any(
        segment in {".", ".."} for segment in path.split("/")
    ):
        raise HTTPException(404)
    upstream = os.getenv("TELEGRAM_URL", "http://telegram-worker:8000")
    url = upstream.rstrip("/") + "/" + quote(path, safe="/")
    headers = {"X-NAS-Download-Token": TOKEN}
    if request.headers.get("content-type"):
        headers["Content-Type"] = request.headers["content-type"]
    if request.headers.get("range"):
        headers["Range"] = request.headers["range"]
    client = httpx.AsyncClient(timeout=30)
    try:
        result = await client.send(
            client.build_request(
                request.method,
                url,
                params=request.query_params,
                content=await request.body(),
                headers=headers,
            ),
            stream=True,
        )
    except httpx.HTTPError:
        await client.aclose()
        raise HTTPException(503, "Telegram 服务尚未连接")

    async def close():
        await result.aclose()
        await client.aclose()

    response_headers = {
        k.lower(): v for k, v in result.headers.items()
        if k.lower() in {"content-type", "content-range", "accept-ranges", "content-length"}
    }
    response_headers.update(MEDIA_RESPONSE_HEADERS)
    if path.startswith("files/") and result.status_code in {200, 206}:
        media_type = INLINE_MEDIA_TYPES.get(PurePosixPath(path).suffix.lower())
        response_headers["content-type"] = media_type or "application/octet-stream"
        if not media_type:
            disposition = result.headers.get("content-disposition", "")
            response_headers["content-disposition"] = (
                disposition
                if disposition.partition(";")[0].strip().lower() == "attachment"
                else "attachment"
            )
    return StreamingResponse(
        result.aiter_raw(),
        status_code=result.status_code,
        headers=response_headers,
        background=BackgroundTask(close),
    )


if STATIC.is_dir():
    app.mount("/assets", StaticFiles(directory=STATIC / "assets"), name="assets")


@app.get("/logo.svg")
@app.get("/favicon.png")
@app.get("/apple-touch-icon.png")
def branding_asset(request: Request):
    path = STATIC / request.url.path.lstrip("/")
    if not path.is_file():
        raise HTTPException(404)
    return FileResponse(path)


@app.get("/{path:path}")
def frontend(path: str):
    if path.startswith(("api/", "internal/")) or not (STATIC / "index.html").is_file():
        raise HTTPException(404)
    return FileResponse(STATIC / "index.html")
