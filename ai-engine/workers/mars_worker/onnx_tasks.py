"""ONNX Studio tasks: inference, benchmark, optimisation, quantisation.

OPT notes for the Quadro P1000 (Pascal, compute 6.1): FP16 arithmetic on this
GPU is slow, so FP16 is never assumed faster (section 31). Every optimised
or quantised model is benchmarked against its original and compared on outputs.
"""
import os
import time

NP_TYPES = {
    "tensor(float)": "float32", "tensor(double)": "float64", "tensor(float16)": "float16",
    "tensor(int64)": "int64", "tensor(int32)": "int32", "tensor(int16)": "int16", "tensor(int8)": "int8",
    "tensor(uint8)": "uint8", "tensor(bool)": "bool", "tensor(string)": "str",
}


def providers_for(device):
    import onnxruntime as ort
    avail = ort.get_available_providers()
    if device == "cuda" and "CUDAExecutionProvider" in avail:
        return ["CUDAExecutionProvider", "CPUExecutionProvider"]
    return ["CPUExecutionProvider"]


def make_session(path, device="cpu", opt_level=None, optimized_out=None, threads=None):
    import onnxruntime as ort
    so = ort.SessionOptions()
    so.log_severity_level = 3
    if threads:
        so.intra_op_num_threads = int(threads)
    if opt_level is not None:
        so.graph_optimization_level = opt_level
    if optimized_out:
        so.optimized_model_filepath = optimized_out
    return ort.InferenceSession(path, so, providers=providers_for(device))


def random_inputs(sess, batch=1, seed=0, overrides=None):
    import numpy as np
    rng = np.random.RandomState(seed)
    feeds = {}
    for i in sess.get_inputs():
        if overrides and i.name in overrides:
            feeds[i.name] = overrides[i.name]
            continue
        shape = []
        for k, d in enumerate(i.shape):
            if isinstance(d, int) and d > 0:
                shape.append(d)
            else:
                shape.append(batch if k == 0 else 1)
        dt = NP_TYPES.get(i.type, "float32")
        if dt == "str":
            feeds[i.name] = np.array(["sample text"] * int(np.prod(shape)), dtype=object).reshape(shape)
        elif dt == "bool":
            feeds[i.name] = rng.rand(*shape) > 0.5
        elif dt.startswith("int") or dt.startswith("uint"):
            feeds[i.name] = rng.randint(0, 10, size=shape).astype(dt)
        else:
            feeds[i.name] = rng.randn(*shape).astype(dt)
    return feeds


def feeds_from_json(sess, data):
    import numpy as np
    feeds = {}
    for i in sess.get_inputs():
        if i.name not in data:
            continue
        dt = NP_TYPES.get(i.type, "float32")
        arr = np.array(data[i.name], dtype=object if dt == "str" else dt)
        feeds[i.name] = arr
    return feeds


def _summarise(v, limit):
    import numpy as np
    if isinstance(v, np.ndarray):
        flat = v.reshape(-1)
        return {"dtype": str(v.dtype), "shape": list(v.shape), "values": flat[:limit].tolist(), "truncated": flat.size > limit}
    if isinstance(v, list):
        return {"type": "list", "length": len(v), "values": v[:limit], "truncated": len(v) > limit}
    return {"value": v}


def task_infer(ctx, params):
    path = ctx.abs(params["rel_path"])
    sess = make_session(path, ctx.device)
    if params.get("inputs"):
        feeds = feeds_from_json(sess, params["inputs"])
        missing = [i.name for i in sess.get_inputs() if i.name not in feeds]
        if missing:
            ctx.fail("Missing inputs: %s" % ", ".join(missing))
    else:
        feeds = random_inputs(sess, int(params.get("batch", 1)), int(params.get("seed", 0)))
    t0 = time.perf_counter()
    outs = sess.run(None, feeds)
    ms = (time.perf_counter() - t0) * 1000
    limit = int(params.get("limit", 50))
    return {
        "provider": sess.get_providers()[0],
        "latency_ms": ms,
        "inputs": {k: _summarise(v, 10) for k, v in feeds.items()},
        "outputs": {o.name: _summarise(v, limit) for o, v in zip(sess.get_outputs(), outs)},
    }


def bench(ctx, path, device, batch, iterations, warmup, threads=None, label="", p0=0.0, p1=1.0):
    import numpy as np
    import psutil
    proc = psutil.Process()
    rss0 = proc.memory_info().rss
    sess = make_session(path, device, threads=threads)
    feeds = random_inputs(sess, batch)
    for _ in range(warmup):
        sess.run(None, feeds)
    times = []
    peak = proc.memory_info().rss
    for k in range(iterations):
        t0 = time.perf_counter()
        sess.run(None, feeds)
        times.append((time.perf_counter() - t0) * 1000)
        if k % 10 == 0:
            peak = max(peak, proc.memory_info().rss)
            ctx.progress(p0 + (p1 - p0) * (k + 1) / float(iterations), "%s %d/%d" % (label, k + 1, iterations))
    t = np.array(times)
    return {
        "provider": sess.get_providers()[0], "batch_size": batch, "iterations": iterations,
        "latency_p50_ms": float(np.percentile(t, 50)), "latency_p95_ms": float(np.percentile(t, 95)),
        "latency_mean_ms": float(t.mean()), "throughput_per_s": float(batch * 1000.0 / t.mean()),
        "peak_rss_mb": peak / 1048576.0, "model_rss_mb": (peak - rss0) / 1048576.0,
        "size_mb": os.path.getsize(path) / 1048576.0,
    }


def task_benchmark(ctx, params):
    path = ctx.abs(params["rel_path"])
    res = bench(ctx, path, ctx.device, int(params.get("batch", 1)), int(params.get("iterations", 50)),
                int(params.get("warmup", 5)), params.get("threads"), "benchmark")
    res["device_requested"] = ctx.device
    return res


def _compare_outputs(orig, new, batch=1):
    """Max absolute difference between two models' outputs on the same random input (OPT-008)."""
    import numpy as np
    s1 = make_session(orig)
    s2 = make_session(new)
    feeds = random_inputs(s1, batch, seed=123)
    o1 = s1.run(None, feeds)
    o2 = s2.run(None, feeds)
    diffs = []
    for a, b in zip(o1, o2):
        a = np.asarray(a)
        b = np.asarray(b)
        if a.dtype.kind in "fc" and a.shape == b.shape:
            diffs.append(float(np.max(np.abs(a.astype("float64") - b.astype("float64")))) if a.size else 0.0)
        else:
            diffs.append(0.0 if np.array_equal(a, b) else None)
    agree = None
    if o1 and np.asarray(o1[0]).ndim == 2 and np.asarray(o1[0]).dtype.kind == "f":
        agree = float(np.mean(np.argmax(o1[0], 1) == np.argmax(o2[0], 1)))
    return {"max_abs_diff": diffs, "argmax_agreement": agree}


def _node_count(path):
    import onnx
    return len(onnx.load(path, load_external_data=False).graph.node)


def task_optimize(ctx, params):
    import onnxruntime as ort
    src = ctx.abs(params["rel_path"])
    level = {"basic": ort.GraphOptimizationLevel.ORT_ENABLE_BASIC, "extended": ort.GraphOptimizationLevel.ORT_ENABLE_EXTENDED,
             "all": ort.GraphOptimizationLevel.ORT_ENABLE_ALL}[params.get("level", "extended")]
    out = ctx.out_path("models/optimized", "%s-opt-%s.onnx" % (os.path.splitext(os.path.basename(src))[0], params.get("level", "extended")))
    # The optimised graph is written for the CPU provider; "all" may add provider-specific fused nodes.
    make_session(src, "cpu", opt_level=level, optimized_out=out)
    ctx.progress(0.3, "optimised graph written")
    before = bench(ctx, src, "cpu", 1, int(params.get("iterations", 30)), 3, label="original", p0=0.3, p1=0.6)
    after = bench(ctx, out, "cpu", 1, int(params.get("iterations", 30)), 3, label="optimised", p0=0.6, p1=0.9)
    cmp = _compare_outputs(src, out)
    return {"output_rel_path": ctx.rel(out), "level": params.get("level", "extended"),
            "nodes_before": _node_count(src), "nodes_after": _node_count(out),
            "benchmark_before": before, "benchmark_after": after, "comparison": cmp}


def task_quantize(ctx, params):
    from onnxruntime.quantization import QuantType, quantize_dynamic
    src = ctx.abs(params["rel_path"])
    mode = params.get("mode", "dynamic")
    if mode != "dynamic":
        ctx.fail("Static quantisation needs a calibration dataset reader; only dynamic INT8 is available in this release.")
    wtype = QuantType.QUInt8 if params.get("weight_type", "uint8") == "uint8" else QuantType.QInt8
    out = ctx.out_path("models/optimized", "%s-int8-dynamic.onnx" % os.path.splitext(os.path.basename(src))[0])
    ctx.progress(0.1, "quantising")
    quantize_dynamic(src, out, weight_type=wtype)
    ctx.progress(0.3, "quantised model written")
    before = bench(ctx, src, "cpu", 1, int(params.get("iterations", 30)), 3, label="original", p0=0.3, p1=0.6)
    after = bench(ctx, out, "cpu", 1, int(params.get("iterations", 30)), 3, label="int8", p0=0.6, p1=0.9)
    cmp = _compare_outputs(src, out)
    return {"output_rel_path": ctx.rel(out), "mode": mode, "weight_type": params.get("weight_type", "uint8"),
            "size_before_mb": os.path.getsize(src) / 1048576.0, "size_after_mb": os.path.getsize(out) / 1048576.0,
            "benchmark_before": before, "benchmark_after": after, "comparison": cmp}
