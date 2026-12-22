"""Local inference service for one deployment (DEPLOY-005, DEPLOY-010, DEPLOY-012).

Started by the backend's deployment manager:
    python -I -u serve.py <request.json>
It binds to 127.0.0.1 only; clients reach it through the authenticated backend
proxy, never directly (DEPLOY-011, SEC-032).

GET  /health   -> {"status": "ok", ...}
POST /predict  -> {"inputs": ["text", ...]} or {"inputs": {"tensor": [...]}}
"""
import io
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import ThreadingMixIn

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))


class Server(ThreadingMixIn, HTTPServer):
    daemon_threads = True


def build(req):
    import numpy as np
    storage = req["storage_root"]
    path = os.path.join(storage, req["rel_path"])
    fmt = req["format"]
    if fmt == "mars-sklearn":
        from mars_worker.modelio import load_mars_model
        b = load_mars_model(path, req.get("sha256"))
        model, meta = b["model"], b["meta"]

        def predict(inputs):
            if meta.get("task") == "text_classification":
                x = [str(t) for t in inputs]
            else:
                x = np.asarray(inputs, dtype=float)
            labels = model.predict(x)
            out = {"labels": [str(l) if meta.get("task") != "regression" else float(l) for l in labels]}
            if hasattr(model, "predict_proba"):
                try:
                    p = model.predict_proba(x)
                    out["probabilities"] = p.tolist()
                    out["classes"] = [str(c) for c in model.classes_]
                except Exception:  # noqa: BLE001
                    pass
            return out
        return predict, {"format": fmt, "task": meta.get("task"), "classes": meta.get("classes")}

    from mars_worker.onnx_tasks import NP_TYPES, make_session
    sess = make_session(path, req.get("device", "cpu"), threads=req.get("threads"))
    ins = sess.get_inputs()

    def predict(inputs):
        if isinstance(inputs, list):
            if len(ins) != 1:
                raise ValueError("This model has %d inputs; send an object keyed by input name" % len(ins))
            dt = NP_TYPES.get(ins[0].type, "float32")
            arr = np.array(inputs, dtype=object if dt == "str" else dt)
            if dt == "str" and arr.ndim == 1:
                arr = arr.reshape(-1, 1)
            feeds = {ins[0].name: arr}
        else:
            feeds = {}
            for i in ins:
                dt = NP_TYPES.get(i.type, "float32")
                feeds[i.name] = np.array(inputs[i.name], dtype=object if dt == "str" else dt)
        outs = sess.run(None, feeds)
        return {o.name: (v.tolist() if hasattr(v, "tolist") else v) for o, v in zip(sess.get_outputs(), outs)}
    return predict, {"format": fmt, "providers": sess.get_providers(),
                     "inputs": [{"name": i.name, "type": i.type, "shape": i.shape} for i in ins]}


def main():
    with open(sys.argv[1], encoding="utf-8") as f:
        req = json.load(f)
    predict, info = build(req)
    import collections
    from mars_worker import lang as mlang
    stats = {"requests": 0, "errors": 0, "latencies": [], "labels": collections.Counter(), "languages": collections.Counter()}
    lock = threading.Lock()
    started = time.time()

    class Handler(BaseHTTPRequestHandler):
        def _send(self, code, obj):
            body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):  # keep stdout clean
            pass

        def do_GET(self):
            if self.path == "/health":
                with lock:
                    snap = dict(requests=stats["requests"], errors=stats["errors"])
                self._send(200, dict(status="ok", uptime_s=time.time() - started, model=info, **snap))
            elif self.path == "/stats":
                with lock:
                    lat = list(stats["latencies"])
                    out = dict(requests=stats["requests"], errors=stats["errors"], latencies_ms=lat,
                               labels=dict(stats["labels"]), languages=dict(stats["languages"]))
                    stats["latencies"] = []
                    stats["requests"] = 0
                    stats["errors"] = 0
                    stats["labels"] = collections.Counter()
                    stats["languages"] = collections.Counter()
                self._send(200, out)
            else:
                self._send(404, {"error": "not found"})

        def do_POST(self):
            if self.path != "/predict":
                return self._send(404, {"error": "not found"})
            t0 = time.perf_counter()
            try:
                n = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(n).decode("utf-8"))
                out = predict(body["inputs"])
                ms = (time.perf_counter() - t0) * 1000
                with lock:
                    stats["requests"] += 1
                    stats["latencies"].append(ms)
                    for l in out.get("labels", []) if isinstance(out.get("labels"), list) else []:
                        stats["labels"][str(l)] += 1
                    if isinstance(body["inputs"], list):
                        for t in body["inputs"]:
                            if isinstance(t, str):
                                stats["languages"][mlang.detect(t)[0]] += 1
                out["latency_ms"] = ms
                self._send(200, out)
            except Exception as e:  # noqa: BLE001
                with lock:
                    stats["requests"] += 1
                    stats["errors"] += 1
                self._send(400, {"error": "%s: %s" % (type(e).__name__, e)})

    srv = Server(("127.0.0.1", int(req["port"])), Handler)
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", line_buffering=True)
    sys.stdout.write(json.dumps({"event": "ready", "port": req["port"], "model": info}) + "\n")
    sys.stdout.flush()
    srv.serve_forever()


if __name__ == "__main__":
    main()
