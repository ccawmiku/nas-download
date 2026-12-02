"""Publish waiting originals when the dedicated workspace service is unavailable."""

import socket
from pathlib import Path
from core.archive import receipt_path
from core.media import VIDEO_EXTENSIONS, probe, validate_video
from .archive import archive_state, finish_receipt, recover_receipts
from .client import Client, ExecutionLease


def drain_one():
    client = Client()
    owner = "bypass-" + socket.gethostname()
    status = client.request("/internal/workspace/status")
    root = Path(status["settings"]["workspace_root"])
    recover_receipts(client, root)
    result = client.request("/internal/bypass/claim", {"owner": owner})
    job = result["job"]
    if not job:
        return
    identity = {"owner": owner, "attempt": job["attempt"]}
    source = Path(job["source"])
    journal = receipt_path(archive_state(), job["id"], job["attempt"])
    lease = ExecutionLease("assets", job["id"], identity)
    lease.__enter__()
    try:
        if source.suffix.lower() in VIDEO_EXTENSIONS:
            validate_video(source, probe(source))
        client.request(
            "/internal/execution/assets/" + job["id"],
            {**identity, "state": "publishing"},
        )
        receipt = {
            "id": job["id"],
            "source": str(source),
            "chosen": str(source),
            "archive_target": job["original_target"],
            "report": {
                **identity,
                "state": "complete",
                "reason": "工作区不可用，原件直接入库",
                "details": job["details"],
            },
        }
        if not finish_receipt(client, journal, receipt):
            raise RuntimeError("入库恢复锁正忙")
    except Exception as error:
        if not journal.exists():
            client.request(
                "/internal/execution/assets/" + job["id"],
                {**identity, "state": "failed", "reason": str(error)},
            )
        else:
            raise
    finally:
        lease.__exit__()
