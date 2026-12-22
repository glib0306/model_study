"""Evaluation (EVAL-001 to EVAL-012, MLR-007, MLR-014, MLR-015, LEARN-013)."""
import time

from . import lang
from .data import load_table


class Predictor(object):
    """Uniform predict/predict_proba over MARS bundles and ONNX models."""

    def __init__(self, ctx, model_ref):
        self.kind = model_ref["format"]
        path = ctx.abs(model_ref["rel_path"])
        self.meta = {}
        if self.kind == "mars-sklearn":
            from .modelio import load_mars_model
            b = load_mars_model(path, model_ref.get("sha256"))
            self.model = b["model"]
            self.meta = b["meta"]
        elif self.kind == "onnx":
            from .onnx_tasks import make_session
            self.sess = make_session(path, ctx.device)
            self.input = self.sess.get_inputs()[0]
            self.meta = {"task": model_ref.get("task")}
        else:
            ctx.fail("Evaluation supports MARS bundles and ONNX models, not %s" % self.kind)

    @property
    def task(self):
        return self.meta.get("task", "text_classification")

    def _x(self, df):
        if self.kind == "mars-sklearn":
            if self.task == "text_classification":
                return df[self.meta["text_column"]].fillna("").astype(str).tolist()
            return df[self.meta["feature_columns"]].apply(lambda s: s.astype(float)).values
        return df

    def predict(self, df, text_column=None, feature_columns=None):
        import numpy as np
        if self.kind == "mars-sklearn":
            return np.asarray(self.model.predict(self._x(df))), self._proba(df)
        if "string" in self.input.type:
            col = text_column or self.meta.get("text_column") or "text"
            x = np.array(df[col].fillna("").astype(str).tolist(), dtype=object).reshape(-1, 1)
        else:
            x = df[feature_columns].astype("float32").values
        outs = self.sess.run(None, {self.input.name: x})
        labels = np.asarray(outs[0]).reshape(-1)
        proba = np.asarray(outs[1]) if len(outs) > 1 and np.asarray(outs[1]).ndim == 2 else None
        return labels, proba

    def _proba(self, df):
        if hasattr(self.model, "predict_proba"):
            try:
                return self.model.predict_proba(self._x(df))
            except Exception:  # noqa: BLE001 - e.g. hinge-loss SGD has no probabilities
                return None
        return None

    def classes(self):
        if self.kind == "mars-sklearn" and hasattr(self.model, "classes_"):
            return [str(c) for c in self.model.classes_]
        return None


def classification_metrics(y_true, y_pred, proba=None, classes=None):
    import numpy as np
    from sklearn import metrics as M
    y_true = np.asarray([str(v) for v in y_true])
    y_pred = np.asarray([str(v) for v in y_pred])
    labels = sorted(set(y_true) | set(y_pred))
    out = {
        "support": int(len(y_true)),
        "accuracy": float(M.accuracy_score(y_true, y_pred)),
        "precision_macro": float(M.precision_score(y_true, y_pred, average="macro", zero_division=0)),
        "recall_macro": float(M.recall_score(y_true, y_pred, average="macro", zero_division=0)),
        "f1_macro": float(M.f1_score(y_true, y_pred, average="macro", zero_division=0)),
        "f1_weighted": float(M.f1_score(y_true, y_pred, average="weighted", zero_division=0)),
    }
    out["confusion_matrix"] = {"labels": labels, "matrix": M.confusion_matrix(y_true, y_pred, labels=labels).tolist()}
    per = M.precision_recall_fscore_support(y_true, y_pred, labels=labels, zero_division=0)
    out["per_class"] = {l: {"precision": float(per[0][i]), "recall": float(per[1][i]), "f1": float(per[2][i]), "support": int(per[3][i])}
                        for i, l in enumerate(labels)}
    if proba is not None and classes and len(set(y_true)) > 1:
        try:
            if len(classes) == 2:
                out["roc_auc"] = float(M.roc_auc_score((y_true == classes[1]).astype(int), proba[:, 1]))
            else:
                known = np.isin(y_true, classes)
                if known.all():
                    out["roc_auc"] = float(M.roc_auc_score(y_true, proba, multi_class="ovr", labels=classes))
        except Exception:  # noqa: BLE001
            pass
    return out


def regression_metrics(y_true, y_pred):
    import numpy as np
    from sklearn import metrics as M
    y_true = np.asarray(y_true, dtype=float)
    y_pred = np.asarray(y_pred, dtype=float)
    mse = float(M.mean_squared_error(y_true, y_pred))
    return {"support": int(len(y_true)), "mae": float(M.mean_absolute_error(y_true, y_pred)), "mse": mse,
            "rmse": mse ** 0.5, "r2": float(M.r2_score(y_true, y_pred)) if len(y_true) > 1 else None}


PRIMARY = {"classification": "f1_macro", "regression": "rmse"}


def evaluate_df(pred, df, cfg):
    """Overall and per-language metrics for one model on one dataframe."""
    import numpy as np
    task = cfg.get("task") or pred.task
    label_col = cfg.get("label_column") or pred.meta.get("label_column") or pred.meta.get("target_column")
    text_col = cfg.get("text_column") or pred.meta.get("text_column")
    t0 = time.perf_counter()
    y_pred, proba = pred.predict(df, text_col, cfg.get("feature_columns") or pred.meta.get("feature_columns"))
    latency_ms = (time.perf_counter() - t0) * 1000.0 / max(1, len(df))
    y_true = df[label_col].values
    is_reg = task == "regression"
    overall = regression_metrics(y_true, y_pred) if is_reg else classification_metrics(y_true, y_pred, proba, pred.classes())
    overall["latency_ms_per_item"] = latency_ms
    per_lang = {}
    if text_col and text_col in df.columns:
        lang_col = cfg.get("language_column")
        codes = df[lang_col].astype(str).values if lang_col and lang_col in df.columns else \
            np.array([lang.detect(t)[0] for t in df[text_col].fillna("").astype(str)])
        for code in sorted(set(codes)):
            m = codes == code
            if m.sum() == 0:
                continue
            if is_reg:
                per_lang[code] = regression_metrics(y_true[m], np.asarray(y_pred)[m])
            else:
                r = classification_metrics(y_true[m], np.asarray(y_pred)[m])
                r.pop("per_class", None)
                per_lang[code] = r
    errors = []
    if not is_reg:
        wrong = np.where(np.asarray([str(v) for v in y_true]) != np.asarray([str(v) for v in y_pred]))[0][:20]
        for i in wrong:
            errors.append({"index": int(i), "text": str(df[text_col].iloc[i])[:300] if text_col else None,
                           "expected": str(y_true[i]), "predicted": str(y_pred[i])})
    return {"task": "regression" if is_reg else "classification", "overall": overall, "per_language": per_lang, "sample_errors": errors}


def compare(candidate, baseline, threshold):
    """Deltas against a baseline and regression flags, overall and per language (EVAL-011, MLR-015)."""
    kind = candidate["task"]
    key = PRIMARY[kind]
    higher_better = kind != "regression"
    flags = []

    def delta(a, b):
        if a is None or b is None:
            return None
        return a - b

    d_overall = delta(candidate["overall"].get(key), baseline["overall"].get(key))
    if d_overall is not None and ((higher_better and d_overall < -threshold) or (not higher_better and d_overall > threshold)):
        flags.append({"scope": "overall", "metric": key, "delta": d_overall})
    per = {}
    for code, m in baseline["per_language"].items():
        c = candidate["per_language"].get(code)
        if not c:
            continue
        d = delta(c.get(key), m.get(key))
        per[code] = d
        if d is not None and ((higher_better and d < -threshold) or (not higher_better and d > threshold)):
            flags.append({"scope": "language:%s" % code, "metric": key, "delta": d})
    return {"metric": key, "threshold": threshold, "overall_delta": d_overall, "per_language_delta": per,
            "regressions": flags, "passed": not flags}


def task_evaluate(ctx, params):
    df = load_table(ctx.abs(params["data"]["rel_path"]), params["data"]["format"])
    if params.get("max_rows"):
        df = df.head(int(params["max_rows"]))
    cfg = params.get("config") or {}
    ctx.progress(0.1, "loading model")
    cand = evaluate_df(Predictor(ctx, params["model"]), df, cfg)
    ctx.progress(0.6 if params.get("baseline") else 0.9, "evaluated candidate")
    out = {"candidate": cand, "rows": int(len(df))}
    if params.get("baseline"):
        base = evaluate_df(Predictor(ctx, params["baseline"]), df, cfg)
        out["baseline"] = base
        out["comparison"] = compare(cand, base, float(cfg.get("regression_threshold", 0.01)))
    return out
