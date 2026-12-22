import json
import math
import os
import platform
import sys
import time


def _clean(o):
    """Make values JSON-safe: numpy scalars/arrays, NaN and infinity."""
    try:
        import numpy as np
    except ImportError:  # pragma: no cover
        np = None
    if isinstance(o, dict):
        return {str(k): _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    if np is not None:
        if isinstance(o, np.ndarray):
            return _clean(o.tolist())
        if isinstance(o, np.generic):
            return _clean(o.item())
    if isinstance(o, float) and (math.isnan(o) or math.isinf(o)):
        return None
    if isinstance(o, bytes):
        return o.decode("utf-8", "replace")
    return o


class Context(object):
    class TaskError(Exception):
        """An expected failure with a message meant for the user."""

    def __init__(self, request, out):
        self.request = request
        self.job_id = request["job_id"]
        self.device = request.get("device", "cpu")
        self.storage_root = os.path.abspath(request["storage_root"])
        self.work_dir = request["work_dir"]
        self._out = out
        self._last_progress = 0.0

    # ---- protocol
    def _send(self, obj):
        self._out.write(json.dumps(_clean(obj), ensure_ascii=False) + "\n")
        self._out.flush()

    def progress(self, value, message=""):
        now = time.time()
        if value < 1 and now - self._last_progress < 0.25:
            return
        self._last_progress = now
        self._send({"event": "progress", "progress": float(value), "message": message})

    def metric(self, **kw):
        d = {"event": "metric"}
        d.update(kw)
        self._send(d)

    def log(self, message):
        self._send({"event": "log", "message": str(message)})

    def result(self, data):
        self._send({"event": "result", "data": data})

    def error(self, message, tb=None):
        self._send({"event": "error", "message": message, "traceback": tb})

    def fail(self, message):
        raise Context.TaskError(message)

    # ---- storage
    def abs(self, rel):
        p = os.path.abspath(os.path.join(self.storage_root, rel))
        if not (p == self.storage_root or p.startswith(self.storage_root + os.sep)):
            raise Context.TaskError("Path escapes storage root: %s" % rel)
        return p

    def rel(self, abs_path):
        return os.path.relpath(abs_path, self.storage_root).replace(os.sep, "/")

    def out_path(self, rel_dir, name):
        """A new file path under storage; never an existing file (originals are never overwritten)."""
        d = self.abs(rel_dir)
        if not os.path.isdir(d):
            os.makedirs(d)
        p = os.path.join(d, name)
        if os.path.exists(p):
            stem, ext = os.path.splitext(name)
            p = os.path.join(d, "%s-%d%s" % (stem, int(time.time() * 1000), ext))
        return p

    def environment(self):
        """Framework and hardware versions recorded with every run (section 24, EXP-005, EXP-006)."""
        env = {"python": sys.version.split()[0], "platform": platform.platform(), "device": self.device,
               "processor": platform.processor(), "cpu_count": os.cpu_count()}
        for mod in ("numpy", "pandas", "sklearn", "onnx", "onnxruntime", "skl2onnx", "torch"):
            try:
                m = __import__(mod)
                env[mod] = getattr(m, "__version__", "?")
            except Exception:  # noqa: BLE001
                pass
        return env
