"""Ties a helper program to Trace: when Trace ends, for whatever reason, Windows ends the helper too."""

from __future__ import annotations

import contextlib
import ctypes
import subprocess
import sys
from functools import cache
from typing import Any

KILL_WHEN_CLOSED = 0x2000
EXTENDED_LIMITS = 9


class _Limits(ctypes.Structure):
    """JOBOBJECT_EXTENDED_LIMIT_INFORMATION; only the flags are set."""

    _fields_ = [("times", ctypes.c_int64 * 2), ("flags", ctypes.c_uint32), ("working_set", ctypes.c_size_t * 2),
                ("processes", ctypes.c_uint32), ("affinity", ctypes.c_size_t), ("classes", ctypes.c_uint32 * 2),
                ("io", ctypes.c_uint64 * 6), ("memory", ctypes.c_size_t * 4)]


@cache
def _group() -> tuple[Any, int]:
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateJobObjectW.restype = ctypes.c_void_p
    k.CreateJobObjectW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p]
    k.SetInformationJobObject.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32]
    k.AssignProcessToJobObject.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    # never closed by hand: Windows closes it when Trace ends, and that ends everything in it
    group = k.CreateJobObjectW(None, None)
    limits = _Limits(flags=KILL_WHEN_CLOSED)
    if not group or not k.SetInformationJobObject(group, EXTENDED_LIMITS, ctypes.byref(limits), ctypes.sizeof(limits)):
        raise OSError(ctypes.get_last_error(), "No job object")
    return k, group


def hold(p: subprocess.Popen[Any]) -> bool:
    if sys.platform != "win32":
        return False
    with contextlib.suppress(OSError):
        k, group = _group()
        return bool(k.AssignProcessToJobObject(group, int(p._handle)))  # type: ignore[attr-defined]
    return False
