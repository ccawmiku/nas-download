"""Private publication state and filesystem boundaries shared by archive workers."""

import os
import re
import sqlite3
import stat
import sys
from contextlib import contextmanager
from pathlib import Path

ASSET_ID = re.compile(r"[0-9a-f]{24}")


def receipt_path(state: Path, identifier: str, attempt: int) -> Path:
    if not ASSET_ID.fullmatch(identifier):
        raise ValueError("无效的入库任务 ID")
    return state / "archive" / f".archive-{identifier}-{attempt}.json"


@contextmanager
def publication_lock(directory: Path, identifier: str, *, wait=False):
    try:
        directory.mkdir(mode=0o700, parents=True)
    except FileExistsError:
        pass
    else:
        sync_directory(directory.parent)
    # A separate, bounded set of locks keeps file copies out of the main SQLite
    # writer transaction. Closing the connection releases the lock after a crash.
    lock = sqlite3.connect(directory / f".lock-{identifier[:2]}.sqlite3", timeout=10 if wait else 0)
    try:
        try:
            lock.execute("BEGIN IMMEDIATE")
        except sqlite3.OperationalError as error:
            if error.sqlite_errorcode != sqlite3.SQLITE_BUSY:
                raise
            yield False
        else:
            yield True
    finally:
        lock.close()


@contextmanager
def pinned_directory(path: Path, *, create=False):
    """Walk canonical Linux paths without following links, then pin the directory."""
    if not path.is_absolute() or ".." in path.parts:
        raise ValueError("无效的入库目录")
    if sys.platform != "linux":
        if path.resolve() != path:
            raise OSError("入库目录不可用")
        if create:
            path.mkdir(parents=True, exist_ok=True)
        if path.resolve(strict=True) != path or not path.is_dir():
            raise NotADirectoryError(path)
        yield path
        return
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    descriptor = os.open(path.anchor, flags)
    try:
        for name in path.parts[1:]:
            if create:
                try:
                    os.mkdir(name, dir_fd=descriptor)
                except FileExistsError:
                    pass
                else:
                    os.fsync(descriptor)
            child = os.open(name, flags, dir_fd=descriptor)
            os.close(descriptor)
            descriptor = child
        yield Path("/proc/self/fd") / str(descriptor)
    finally:
        os.close(descriptor)


def open_regular(path: Path, *, single_link=False):
    if path.is_symlink():
        raise ValueError("入库文件不能是符号链接")
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0)
    flags |= getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    descriptor = os.open(path, flags)
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or single_link and info.st_nlink != 1:
            raise ValueError("入库文件必须是常规文件")
        return os.fdopen(descriptor, "rb")
    except BaseException:
        os.close(descriptor)
        raise


def sync_directory(directory: Path):
    if os.name != "nt":
        descriptor = os.open(directory, os.O_RDONLY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
