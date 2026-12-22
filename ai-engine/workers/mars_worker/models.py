"""Model inspection (MODEL-003, ONNX-002 to ONNX-010, ONNX-014, ONNX-015, ONNX-020).

Imported files are untrusted (SEC-011). Pickle-based formats (.pt, .pth,
.pkl, .joblib) are never unpickled here: only their archive listing is read.
"""
import collections
import json
import os
import struct
import zipfile

ONNX_TYPES = {
    1: "float32", 2: "uint8", 3: "int8", 4: "uint16", 5: "int16", 6: "int32", 7: "int64", 8: "string",
    9: "bool", 10: "float16", 11: "float64", 12: "uint32", 13: "uint64", 14: "complex64", 15: "complex128", 16: "bfloat16",
}


def _dims(type_proto):
    t = type_proto.tensor_type
    if not t.HasField("shape"):
        return None
    out = []
    for d in t.shape.dim:
        if d.HasField("dim_value"):
            out.append(d.dim_value)
        elif d.HasField("dim_param"):
            out.append(d.dim_param)
        else:
            out.append(None)
    return out


def _value_info(vi):
    tp = vi.type
    if tp.HasField("tensor_type"):
        return {"name": vi.name, "kind": "tensor", "dtype": ONNX_TYPES.get(tp.tensor_type.elem_type, str(tp.tensor_type.elem_type)), "shape": _dims(tp)}
    if tp.HasField("sequence_type"):
        return {"name": vi.name, "kind": "sequence"}
    if tp.HasField("map_type"):
        return {"name": vi.name, "kind": "map"}
    return {"name": vi.name, "kind": "unknown"}


def inspect_onnx(ctx, path, max_nodes=2000):
    import numpy as np
    import onnx
    from onnx import numpy_helper

    validation = {"checker": None, "runtime": None, "warnings": []}
    model = onnx.load(path, load_external_data=False)
    try:
        onnx.checker.check_model(path, full_check=False)
        validation["checker"] = {"ok": True}
    except Exception as e:  # noqa: BLE001
        validation["checker"] = {"ok": False, "error": str(e)[:4000]}
    ctx.progress(0.3, "checked structure")

    g = model.graph
    init_names = set(i.name for i in g.initializer)
    ops = collections.Counter(n.op_type for n in g.node)
    external = []
    params = 0
    for init in g.initializer:
        n = 1
        for d in init.dims:
            n *= d
        params += n
        if init.data_location == onnx.TensorProto.EXTERNAL:
            loc = {e.key: e.value for e in init.external_data}
            external.append({"tensor": init.name, "location": loc.get("location"), "length": loc.get("length")})
    ext_files = sorted(set(e["location"] for e in external if e["location"]))
    missing_ext = [f for f in ext_files if not os.path.exists(os.path.join(os.path.dirname(path), f))]
    if missing_ext:
        validation["warnings"].append("External data files missing: %s" % ", ".join(missing_ext))

    nodes = []
    for i, n in enumerate(g.node[:max_nodes]):
        nodes.append({"i": i, "name": n.name, "op": n.op_type, "domain": n.domain or "ai.onnx",
                      "inputs": list(n.input), "outputs": list(n.output)})

    inputs = [_value_info(v) for v in g.input if v.name not in init_names]
    outputs = [_value_info(v) for v in g.output]
    training_ops = {"Gradient", "SoftmaxCrossEntropyLoss", "NegativeLogLikelihoodLoss"}
    has_training_graph = any(o in training_ops for o in ops) or any(o.domain == "ai.onnx.preview.training" for o in model.opset_import)

    meta = {
        "ir_version": model.ir_version,
        "producer": "%s %s" % (model.producer_name, model.producer_version),
        "domain": model.domain,
        "model_version": model.model_version,
        "doc_string": model.doc_string[:2000],
        "opsets": {(o.domain or "ai.onnx"): o.version for o in model.opset_import},
        "graph_name": g.name,
        "node_count": len(g.node),
        "operators": dict(ops.most_common()),
        "initializer_count": len(g.initializer),
        "parameter_count": int(params),
        "metadata_props": {p.key: p.value for p in model.metadata_props},
        "external_data": {"tensors": len(external), "files": ext_files},
        "nodes": nodes,
        "nodes_truncated": len(g.node) > max_nodes,
    }
    ctx.progress(0.6, "parsed graph")

    # ONNX-014 / ONNX-020: does ONNX Runtime accept the graph on this machine?
    try:
        import onnxruntime as ort
        so = ort.SessionOptions()
        so.log_severity_level = 3
        providers = ["CPUExecutionProvider"]
        sess = ort.InferenceSession(path, so, providers=providers)
        validation["runtime"] = {"ok": True, "onnxruntime": ort.__version__, "providers": sess.get_providers(),
                                 "available_providers": ort.get_available_providers()}
    except Exception as e:  # noqa: BLE001
        msg = str(e)
        unsupported = None
        if "NOT_IMPLEMENTED" in msg or "Could not find an implementation" in msg:
            unsupported = msg[msg.find("for ") + 4:].split("(")[0].strip() if "for " in msg else None
        validation["runtime"] = {"ok": False, "error": msg[:4000], "unsupported_operator": unsupported}
    ctx.progress(0.9, "checked runtime")

    capability = "onnx-training-graph" if has_training_graph else "inference-only"
    return {
        "format": "onnx",
        "framework": "onnx",
        "framework_version": "opset %s" % meta["opsets"].get("ai.onnx", "?"),
        "architecture": meta["graph_name"] or None,
        "inputs": inputs,
        "outputs": outputs,
        "metadata": meta,
        "validation": validation,
        "inference_ready": bool(validation["runtime"] and validation["runtime"]["ok"]),
        "trainable": False,
        "training_capability": capability,
        "valid": bool(validation["checker"]["ok"]),
    }


def inspect_safetensors(path):
    with open(path, "rb") as f:
        head = f.read(8)
        if len(head) < 8:
            raise ValueError("File too short for safetensors")
        (n,) = struct.unpack("<Q", head)
        if n > 100 * 1024 * 1024:
            raise ValueError("Header length %d is implausible" % n)
        header = json.loads(f.read(n).decode("utf-8"))
    meta = header.pop("__metadata__", {}) or {}
    params = 0
    dtypes = collections.Counter()
    for t in header.values():
        c = 1
        for d in t.get("shape", []):
            c *= d
        params += c
        dtypes[t.get("dtype")] += 1
    return {
        "format": "safetensors", "framework": meta.get("format", "unknown"), "framework_version": None,
        "architecture": meta.get("architecture"),
        "inputs": None, "outputs": None,
        "metadata": {"tensor_count": len(header), "parameter_count": params, "dtypes": dict(dtypes), "metadata": meta,
                     "tensors": [{"name": k, "dtype": v.get("dtype"), "shape": v.get("shape")} for k, v in list(header.items())[:500]]},
        "validation": {"checker": {"ok": True}, "warnings": ["Weights only: training needs the matching architecture code."]},
        "inference_ready": False, "trainable": False, "training_capability": "weights-only", "valid": True,
    }


def inspect_zip_listing(path, fmt):
    """PyTorch zip checkpoints and TF SavedModel archives: list contents, never load them."""
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
    warnings = []
    if any(n.endswith(".pkl") for n in names):
        warnings.append("Contains Python pickle data. MARS will not unpickle it in the main application (SEC-011). "
                        "Convert it to ONNX or safetensors in an isolated environment.")
    framework = "pytorch" if fmt in ("pytorch",) else "tensorflow"
    capability = "original-artifact"
    if fmt == "savedmodel" and not any(n.endswith("saved_model.pb") for n in names):
        return {"format": fmt, "valid": False, "validation": {"checker": {"ok": False, "error": "saved_model.pb not found in archive"}},
                "inference_ready": False, "trainable": False, "training_capability": "unknown", "metadata": {"files": names[:200]}}
    return {
        "format": fmt, "framework": framework, "framework_version": None, "architecture": None, "inputs": None, "outputs": None,
        "metadata": {"files": names[:300], "file_count": len(names)},
        "validation": {"checker": {"ok": True}, "warnings": warnings},
        "inference_ready": False, "trainable": False, "training_capability": capability, "valid": True,
    }


def inspect_tflite(path):
    with open(path, "rb") as f:
        head = f.read(8)
    ok = head[4:8] == b"TFL3"
    return {
        "format": "tflite", "framework": "tensorflow-lite", "framework_version": None, "architecture": None, "inputs": None, "outputs": None,
        "metadata": {"identifier": head[4:8].decode("latin-1")},
        "validation": {"checker": {"ok": ok, "error": None if ok else "Missing TFL3 file identifier"},
                       "warnings": ["TensorFlow Lite runtime is not installed in mars-core; inspect only."]},
        "inference_ready": False, "trainable": False, "training_capability": "inference-only", "valid": ok,
    }


def task_inspect(ctx, params):
    path = ctx.abs(params["rel_path"])
    fmt = params["format"]
    ctx.progress(0.05, "inspecting %s" % fmt)
    if fmt == "onnx":
        return inspect_onnx(ctx, path)
    if fmt == "safetensors":
        return inspect_safetensors(path)
    if fmt in ("pytorch", "savedmodel"):
        if zipfile.is_zipfile(path):
            return inspect_zip_listing(path, fmt)
        return {"format": fmt, "valid": True, "inference_ready": False, "trainable": False, "training_capability": "original-artifact",
                "metadata": {}, "validation": {"checker": {"ok": True}, "warnings": [
                    "Legacy pickle checkpoint. Not loaded for safety (SEC-011); convert in an isolated environment."]}}
    if fmt == "tflite":
        return inspect_tflite(path)
    if fmt == "mars-sklearn":
        # Produced by MARS training; the backend only sends this format for registry entries it created.
        from .modelio import load_mars_model
        bundle = load_mars_model(path)
        return {"format": fmt, "framework": "scikit-learn", "framework_version": bundle["meta"].get("sklearn"),
                "architecture": bundle["meta"].get("algorithm"), "inputs": bundle["meta"].get("inputs"),
                "outputs": bundle["meta"].get("outputs"), "metadata": bundle["meta"],
                "validation": {"checker": {"ok": True}, "warnings": []}, "inference_ready": True, "trainable": True,
                "training_capability": "mars-trainable", "valid": True}
    if fmt == "sklearn-pickle":
        return {"format": fmt, "valid": True, "inference_ready": False, "trainable": False, "training_capability": "untrusted-pickle",
                "metadata": {}, "validation": {"checker": {"ok": True}, "warnings": [
                    "External scikit-learn pickle. Not loaded (SEC-011). Retrain it in MARS or convert it to ONNX."]}}
    ctx.fail("Unsupported format: %s" % fmt)
