"""MARS worker entry point.

The backend starts one process per job: `python -I -u run.py`, writes the job
request as JSON on stdin, and reads JSON lines from stdout:

    {"event": "progress", "progress": 0.0-1.0, "message": "..."}
    {"event": "metric", ...}
    {"event": "log", "message": "..."}
    {"event": "result", "data": {...}}       # exactly once, on success
    {"event": "error", "message": "...", "traceback": "..."}

Anything printed by third-party code goes to stderr so stdout stays parseable.
"""
import io
import json
import os
import sys
import traceback

# -I (isolated mode) leaves the script folder off sys.path, so add it explicitly.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))


def main():
    # -I also ignores PYTHONIOENCODING, so force UTF-8 on the protocol stream and on stderr.
    real_stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", newline="\n", line_buffering=True)
    sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding="utf-8", errors="replace", line_buffering=True)
    sys.stdin = io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8")
    # Libraries that print would corrupt the protocol; send their output to stderr.
    sys.stdout = sys.stderr
    from mars_worker.context import Context
    from mars_worker.tasks import TASKS

    request = json.loads(sys.stdin.read())
    ctx = Context(request, real_stdout)
    task = TASKS.get(request["type"])
    if task is None:
        ctx.error("Unknown job type: %s" % request["type"])
        return 2
    try:
        result = task(ctx, request.get("params") or {})
        ctx.result(result if result is not None else {})
        return 0
    except ctx.TaskError as e:
        ctx.error(str(e))
        return 1
    except Exception as e:  # noqa: BLE001 - report every failure to the orchestrator
        ctx.error("%s: %s" % (type(e).__name__, e), traceback.format_exc())
        return 1


if __name__ == "__main__":
    sys.exit(main())
