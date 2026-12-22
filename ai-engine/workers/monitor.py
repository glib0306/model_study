"""Hardware sampler (HRS-007 to HRS-010, MON-001 to MON-005).

Prints one JSON line per interval. GPU figures come from nvidia-smi when the
NVIDIA driver is installed; otherwise they are null and MARS runs CPU-only.
CPU temperature is not exposed by Windows to psutil, so it is reported as null.

    python -I -u monitor.py <storage_root> <interval_seconds>
"""
import json
import os
import shutil
import subprocess
import sys
import time

import psutil


def find_smi():
    p = shutil.which("nvidia-smi")
    if p:
        return p
    cand = os.path.join(os.environ.get("ProgramFiles", r"C:\Program Files"), "NVIDIA Corporation", "NVSMI", "nvidia-smi.exe")
    return cand if os.path.exists(cand) else None


def gpu_sample(smi):
    if not smi:
        return None
    try:
        out = subprocess.check_output(
            [smi, "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,driver_version",
             "--format=csv,noheader,nounits"], timeout=10, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        name, util, used, total, temp, driver = [x.strip() for x in out.decode("utf-8").splitlines()[0].split(",")]
        num = lambda v: float(v) if v not in ("[N/A]", "N/A", "") else None  # noqa: E731
        return {"name": name, "util_percent": num(util), "vram_used_mb": num(used), "vram_total_mb": num(total),
                "temp_c": num(temp), "driver": driver}
    except Exception as e:  # noqa: BLE001
        return {"error": str(e)[:200]}


def main():
    root = sys.argv[1]
    interval = float(sys.argv[2]) if len(sys.argv) > 2 else 15
    smi = find_smi()
    psutil.cpu_percent(percpu=True)
    last_io = psutil.disk_io_counters()
    last_t = time.time()
    while True:
        time.sleep(interval)
        now = time.time()
        io = psutil.disk_io_counters()
        dt = max(0.001, now - last_t)
        vm = psutil.virtual_memory()
        try:
            du = psutil.disk_usage(root)
        except Exception:  # noqa: BLE001
            du = None
        per = psutil.cpu_percent(percpu=True)
        sample = {
            "time": now,
            "cpu_percent": sum(per) / max(1, len(per)), "cpu_per_core": per,
            "cpu_freq_mhz": getattr(psutil.cpu_freq(), "current", None), "cpu_temp_c": None,
            "ram_used_mb": (vm.total - vm.available) / 1048576.0, "ram_total_mb": vm.total / 1048576.0,
            "disk_free_gb": du.free / 1073741824.0 if du else None, "disk_total_gb": du.total / 1073741824.0 if du else None,
            "disk_read_mb_s": ((io.read_bytes - last_io.read_bytes) / 1048576.0 / dt) if io and last_io else None,
            "disk_write_mb_s": ((io.write_bytes - last_io.write_bytes) / 1048576.0 / dt) if io and last_io else None,
            "gpu": gpu_sample(smi),
        }
        last_io, last_t = io, now
        sys.stdout.write(json.dumps(sample) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
