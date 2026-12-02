"""Recover publication only from a matching, authorized asset attempt."""

from __future__ import annotations

import hashlib
import json
import os
import re
from itertools import chain
from pathlib import Path
from urllib.error import HTTPError, URLError

from core.archive import (
    open_regular,
    pinned_directory,
    publication_lock,
    receipt_path,
    sync_directory,
)
from core.config import sanitize, write_json
from core.media import VIDEO_EXTENSIONS, publish
from .client import ExecutionLease


def archive_state():
    return Path(os.getenv("NAS_CORE_DATA", "/state/core"))


def read_receipt(path):
    with pinned_directory(path.parent) as directory:
        with open_regular(directory / path.name, single_link=True) as stream:
            data = stream.read(1024 * 1024 + 1)
    if len(data) > 1024 * 1024:
        raise ValueError("入库收据过大")
    receipt = json.loads(data)
    if not isinstance(receipt, dict):
        raise ValueError("无效的入库收据")
    return receipt


def archive_name_matches(path: Path, base: Path):
    return path.parent == base.parent and (
        path.name == base.name
        or re.fullmatch(
            re.escape(base.stem) + r" \([1-9][0-9]*\)" + re.escape(base.suffix),
            path.name,
        )
        is not None
    )


def validate_receipt(receipt, job):
    source = Path(job["source"])
    target = Path(job["original_target"])
    report = receipt.get("report")
    if (
        receipt.get("id") != job["id"]
        or receipt.get("source") != str(source)
        or receipt.get("archive_target") != str(target)
        or not isinstance(report, dict)
        or not isinstance(job["owner"], str)
        or report.get("owner") != job["owner"]
        or type(report.get("attempt")) is not int
        or report["attempt"] != job["attempt"]
        or report.get("state") != "complete"
        or not isinstance(receipt.get("chosen"), str)
    ):
        raise ValueError("入库收据与任务不匹配")
    chosen = Path(receipt["chosen"])
    extensions = {".mp4", ".mkv"} if source.suffix.lower() in VIDEO_EXTENSIONS else (
        {".jpg"} if source.suffix.lower() == ".png" else set()
    )
    if chosen != source:
        if (
            job["owner"].startswith("bypass-")
            or chosen.suffix not in extensions
            or chosen != source.with_name(f".{source.stem}.converted{chosen.suffix}")
        ):
            raise ValueError("入库成品路径与任务不匹配")
        target = target.with_suffix(chosen.suffix)
    if receipt.get("destination") and (
        not isinstance(receipt["destination"], str)
        or not archive_name_matches(Path(receipt["destination"]), target)
    ):
        raise ValueError("入库目的地与任务不匹配")
    return source, chosen, target


def verify_legacy_checkpoint(receipt, chosen):
    # The shared workspace is not authoritative for an already-copied file.
    # Only reuse a legacy checkpoint when the staged bytes match its digest.
    if not receipt.get("destination"):
        return
    with pinned_directory(chosen.parent) as directory:
        with open_regular(directory / chosen.name, single_link=True) as stream:
            if (
                os.fstat(stream.fileno()).st_size != receipt.get("bytes")
                or hashlib.file_digest(stream, "sha256").hexdigest() != receipt.get("sha256")
            ):
                raise ValueError("旧入库收据与成品内容不匹配")


def cleanup_staged(directory, source, chosen, legacy):
    (directory / source.name).unlink(missing_ok=True)
    if chosen != source:
        (directory / chosen.name).unlink(missing_ok=True)
    (directory / legacy.name).unlink(missing_ok=True)
    sync_directory(directory)


def finish_receipt(client, path, receipt=None):
    match = re.fullmatch(r"\.archive-([a-f0-9]{24})(?:-([1-9][0-9]{0,17}))?\.json", path.name)
    if not match:
        raise ValueError("无效的入库收据名称")
    identifier, attempt = match.groups()
    endpoint = "/internal/archive/" + identifier
    state_dir = archive_state()
    with publication_lock(state_dir / "archive", identifier, wait=receipt is not None) as acquired:
        if not acquired:
            return False
        if (
            receipt is not None and attempt
            and path == receipt_path(state_dir, identifier, int(attempt))
            and not path.exists()
        ):
            # Persist a new, worker-generated receipt even if core is briefly down.
            write_json(path, receipt)

        plan = client.request(endpoint)
        job = plan["job"]
        workspace = Path(plan["workspace_root"])
        legacy = Path(job["source"]).with_name(f".archive-{identifier}.json")
        journal = receipt_path(state_dir, identifier, job["attempt"])
        if path not in (journal, legacy):
            raise ValueError("入库收据目录或尝试次数与任务不匹配")
        is_legacy = path == legacy
        if is_legacy and journal.exists():
            return False
        receipt = read_receipt(path)
        source, chosen, target = validate_receipt(receipt, job)
        if is_legacy:
            receipt.pop("temporary", None)
            if job["state"] != "complete":
                verify_legacy_checkpoint(receipt, chosen)
            write_json(journal, receipt)

        identity = {"owner": job["owner"], "attempt": job["attempt"]}
        state = client.request(endpoint, identity)["state"]
        complete_endpoint = "/internal/execution/assets/" + identifier
        if state == "complete":
            if job["state"] != "complete":
                job = client.request(endpoint)["job"]
            destination = Path(job["target"])
            if not archive_name_matches(destination, target):
                raise ValueError("已归档文件与任务不匹配")
            with pinned_directory(destination.parent) as directory:
                with open_regular(directory / destination.name) as stream:
                    if os.fstat(stream.fileno()).st_size != job["output_bytes"]:
                        raise ValueError("已归档文件大小不匹配")
            # Reconcile even if the previous response was lost after committing.
            client.request(complete_endpoint, {**identity, "state": "complete"})
            try:
                with pinned_directory(source.parent) as staged:
                    cleanup_staged(staged, source, chosen, legacy)
            except FileNotFoundError:
                pass
        else:
            report = receipt["report"]
            details = dict(job["details"])
            media_info = report.get("details", {})
            if isinstance(media_info, dict) and isinstance(media_info.get("media"), dict):
                details["media"] = media_info["media"]
            with (
                ExecutionLease("assets", identifier, identity, client=client),
                pinned_directory(source.parent) as staged,
            ):
                with open_regular(staged / source.name, single_link=True) as original:
                    if os.fstat(original.fileno()).st_size != job["source_bytes"]:
                        raise ValueError("入库原件大小不匹配")
                with (
                    open_regular(staged / chosen.name, single_link=True) as incoming,
                    pinned_directory(target.parent, create=True) as directory,
                ):
                    if os.fstat(incoming.fileno()).st_size <= 0:
                        raise ValueError("入库成品为空")
                    destination = publish(
                        source, chosen, Path(job["original_target"]), journal,
                        directory=directory, incoming=incoming,
                    )
                    with open_regular(directory / destination.name) as output:
                        output_bytes = os.fstat(output.fileno()).st_size
                client.request(complete_endpoint, {
                    **identity, "state": "complete", "target": str(destination),
                    "reason": sanitize(report.get("reason", job["reason"]))[:300],
                    "details": details, "output_bytes": output_bytes,
                })
                cleanup_staged(staged, source, chosen, legacy)
        journal.unlink(missing_ok=True)
        sync_directory(journal.parent)
        for parent in source.parents:
            if parent == workspace:
                break
            try:
                with pinned_directory(parent.parent) as directory:
                    (directory / parent.name).rmdir()
            except OSError:
                break
        return True


def recover_receipts(client, workspace):
    journals = (archive_state() / "archive").glob(".archive-*.json")
    for path in chain(journals, workspace.rglob(".archive-*.json")):
        try:
            finish_receipt(client, path)
        except HTTPError as error:
            if error.code not in {404, 409, 422}:
                raise
        except URLError:
            raise
        except (OSError, ValueError):
            # An invalid or missing receipt never prevents other jobs from recovering.
            continue
