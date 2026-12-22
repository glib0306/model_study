"""Training, retraining and fine-tuning (TRAIN-*, RETRAIN-*).

Algorithms come from scikit-learn, which runs on the Xeon's CPU cores. SGD and
multinomial Naive Bayes train epoch by epoch, so they report per-epoch
metrics, write checkpoints, can be paused (cancel + resume from checkpoint) and
support incremental fine-tuning with a frozen vocabulary. GPU deep-learning
training belongs to the PyTorch environment (see docs/dependency-matrix.md).
"""
import os
import random

from .data import load_table
from .evaluate import Predictor, evaluate_df
from .modelio import load_mars_model, save_mars_model

ITERATIVE = ("sgd", "naive_bayes")


def _vectorizer(fcfg):
    from sklearn.feature_extraction.text import TfidfVectorizer
    return TfidfVectorizer(analyzer=fcfg.get("analyzer", "char"), ngram_range=(int(fcfg.get("ngram_min", 1)), int(fcfg.get("ngram_max", 3))),
                           max_features=int(fcfg.get("max_features", 50000)) or None, lowercase=True, sublinear_tf=bool(fcfg.get("sublinear_tf", False)))  # sublinear_tf blocks ONNX export


def _estimator(task, algo, hp, seed):
    from sklearn import ensemble, linear_model, naive_bayes, svm
    if task == "regression":
        if algo == "ridge":
            return linear_model.Ridge(alpha=float(hp.get("alpha", 1.0)), random_state=seed)
        if algo == "random_forest":
            return ensemble.RandomForestRegressor(n_estimators=int(hp.get("n_estimators", 200)), max_depth=hp.get("max_depth") or None, random_state=seed, n_jobs=2)
        if algo == "gradient_boosting":
            return ensemble.GradientBoostingRegressor(n_estimators=int(hp.get("n_estimators", 200)), learning_rate=float(hp.get("learning_rate", 0.1)), random_state=seed)
        raise ValueError("Unknown regression algorithm: %s" % algo)
    if algo == "logreg":
        return linear_model.LogisticRegression(C=float(hp.get("C", 1.0)), max_iter=int(hp.get("max_iter", 1000)), random_state=seed)
    if algo == "linear_svm":
        return svm.LinearSVC(C=float(hp.get("C", 1.0)), max_iter=int(hp.get("max_iter", 2000)), random_state=seed)
    if algo == "sgd":
        return linear_model.SGDClassifier(loss=hp.get("loss", "log_loss" if _sk_ge("1.1") else "log"), alpha=float(hp.get("alpha", 1e-5)),
                                          random_state=seed, learning_rate=hp.get("learning_rate", "optimal"), eta0=float(hp.get("eta0", 0.01)))
    if algo == "naive_bayes":
        return naive_bayes.MultinomialNB(alpha=float(hp.get("alpha", 0.1)))
    if algo == "random_forest":
        return ensemble.RandomForestClassifier(n_estimators=int(hp.get("n_estimators", 200)), max_depth=hp.get("max_depth") or None, random_state=seed, n_jobs=2)
    if algo == "gradient_boosting":
        return ensemble.GradientBoostingClassifier(n_estimators=int(hp.get("n_estimators", 100)), learning_rate=float(hp.get("learning_rate", 0.1)), random_state=seed)
    raise ValueError("Unknown algorithm: %s" % algo)


def _sk_ge(v):
    import sklearn
    return tuple(int(x) for x in sklearn.__version__.split(".")[:2]) >= tuple(int(x) for x in v.split("."))


def _xy(df, cfg):
    task = cfg["task"]
    if task == "text_classification":
        x = df[cfg["text_column"]].fillna("").astype(str).tolist()
        y = df[cfg["label_column"]].astype(str).values
    else:
        x = df[cfg["feature_columns"]].apply(lambda s: s.astype(float)).values
        tgt = cfg["label_column"] if task != "regression" else cfg.get("target_column") or cfg["label_column"]
        y = df[tgt].astype(float).values if task == "regression" else df[tgt].astype(str).values
    return x, y


def _export_onnx(ctx, pipeline, cfg, run_id, sample_x=None):
    """Export to ONNX when skl2onnx supports the pipeline, then check it predicts what sklearn predicts.

    skl2onnx's tokenizer differs from sklearn's for analyzer='word' on non-English
    text, so an export that disagrees on more than 1% of sample rows is rejected.
    """
    try:
        from skl2onnx import convert_sklearn
        from skl2onnx.common.data_types import FloatTensorType, StringTensorType
        if cfg["task"] == "text_classification":
            init = [("text", StringTensorType([None, 1]))]
        else:
            init = [("features", FloatTensorType([None, len(cfg["feature_columns"])]))]
        opts = {id(pipeline.steps[-1][1]): {"zipmap": False}} if cfg["task"] != "regression" and hasattr(pipeline.steps[-1][1], "predict_proba") else None
        onx = convert_sklearn(pipeline, initial_types=init, options=opts, target_opset=15)
        path = ctx.out_path("models/onnx", "run-%s.onnx" % run_id)
        with open(path, "wb") as f:
            f.write(onx.SerializeToString())
        agreement = None
        if sample_x is not None and len(sample_x):
            import numpy as np
            from .onnx_tasks import make_session
            sess = make_session(path)
            if cfg["task"] == "text_classification":
                feed = np.array([str(t) for t in sample_x], dtype=object).reshape(-1, 1)
            else:
                feed = np.asarray(sample_x, dtype="float32")
            onnx_pred = np.asarray(sess.run(None, {sess.get_inputs()[0].name: feed})[0]).reshape(-1)
            sk_pred = np.asarray(pipeline.predict(sample_x)).reshape(-1)
            if cfg["task"] == "regression":
                agreement = float(np.mean(np.abs(onnx_pred.astype(float) - sk_pred.astype(float)) < 1e-3))
            else:
                agreement = float(np.mean(onnx_pred.astype(str) == sk_pred.astype(str)))
        if agreement is not None and agreement < 0.99:
            os.chmod(path, 0o666)
            os.remove(path)
            return {"ok": False, "agreement": agreement,
                    "error": "Exported ONNX graph agrees with scikit-learn on only %.1f%% of sample rows; not registered. "
                             "Use analyzer='char' for multilingual text." % (100 * agreement)}
        return {"rel_path": ctx.rel(path), "ok": True, "agreement": agreement}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": "%s: %s" % (type(e).__name__, str(e)[:500])}


def task_train(ctx, params):
    import numpy as np
    from sklearn.pipeline import Pipeline

    cfg = params["config"]
    run_id = params["run_id"]
    seed = int(params.get("seed", 42))
    random.seed(seed)
    np.random.seed(seed)
    mode = params.get("mode", "train")
    task = cfg["task"]
    algo = cfg.get("algorithm", "logreg")
    hp = cfg.get("hyperparams") or {}

    ctx.progress(0.02, "loading data")
    train_df = load_table(ctx.abs(params["train"]["rel_path"]), params["train"]["format"])
    val_df = load_table(ctx.abs(params["validation"]["rel_path"]), params["validation"]["format"]) if params.get("validation") else None
    test_df = load_table(ctx.abs(params["test"]["rel_path"]), params["test"]["format"]) if params.get("test") else None
    if cfg.get("max_train_rows"):
        train_df = train_df.head(int(cfg["max_train_rows"]))
    x_tr, y_tr = _xy(train_df, cfg)
    if len(y_tr) == 0:
        ctx.fail("Training split is empty")
    ctx.log("train rows=%d validation rows=%s" % (len(y_tr), len(val_df) if val_df is not None else 0))

    start_epoch = 0
    pipeline = None
    if params.get("resume_checkpoint"):
        ck = params["resume_checkpoint"]
        b = load_mars_model(ctx.abs(ck["rel_path"]), ck.get("sha256"))
        pipeline = b["model"]
        start_epoch = int(b["meta"].get("epoch", 0))
        ctx.log("resumed from checkpoint at epoch %d" % start_epoch)
    elif mode == "fine_tune":
        base = params["base_model"]
        b = load_mars_model(ctx.abs(base["rel_path"]), base.get("sha256"))
        pipeline = b["model"]
        clf = pipeline.steps[-1][1]
        if not hasattr(clf, "partial_fit"):
            ctx.fail("Fine-tuning needs an incrementally trainable base model (sgd or naive_bayes); use full retraining instead.")
        unseen = sorted(set(map(str, y_tr)) - set(map(str, clf.classes_)))
        if unseen:
            ctx.fail("Fine-tuning cannot add new labels %s; use full retraining." % unseen)
        algo = b["meta"].get("algorithm", algo)
    elif mode == "retrain_full" and params.get("base_model"):
        # Same architecture and feature settings as the base, fitted from scratch on the new data.
        b = load_mars_model(ctx.abs(params["base_model"]["rel_path"]), params["base_model"].get("sha256"))
        base_cfg = b["meta"].get("config") or {}
        cfg = dict(base_cfg, **{k: v for k, v in cfg.items() if v not in (None, "", {})})
        algo = cfg.get("algorithm", algo)
        hp = cfg.get("hyperparams") or hp

    epochs = int(hp.get("epochs", 10)) if algo in ITERATIVE else 1
    ck_every = int(cfg.get("checkpoint_every", 0) or 0)
    history = []

    def epoch_metrics(epoch):
        row = {"epoch": epoch}
        tr_acc = float(np.mean(pipeline.predict(x_tr[:5000] if isinstance(x_tr, list) else x_tr[:5000]) == y_tr[:5000])) if task != "regression" else None
        if tr_acc is not None:
            ctx.metric(step=epoch, name="accuracy", split="train", value=tr_acc)
            row["train_accuracy"] = tr_acc
        clf = pipeline.steps[-1][1]
        if hasattr(clf, "predict_proba") and task != "regression":
            try:
                from sklearn.metrics import log_loss
                n = min(5000, len(y_tr))
                p = pipeline.predict_proba(x_tr[:n])
                loss = float(log_loss(y_tr[:n], p, labels=clf.classes_))
                ctx.metric(step=epoch, name="loss", split="train", value=loss)
                row["train_loss"] = loss
            except Exception:  # noqa: BLE001
                pass
        if val_df is not None and len(val_df):
            xv, yv = _xy(val_df, cfg)
            if task == "regression":
                from sklearn.metrics import mean_squared_error
                v = float(mean_squared_error(yv, pipeline.predict(xv)) ** 0.5)
                ctx.metric(step=epoch, name="rmse", split="validation", value=v)
                row["val_rmse"] = v
            else:
                v = float(np.mean(pipeline.predict(xv) == yv))
                ctx.metric(step=epoch, name="accuracy", split="validation", value=v)
                row["val_accuracy"] = v
        history.append(row)

    def meta(epoch):
        return {"task": task, "algorithm": algo, "config": cfg, "epoch": epoch, "text_column": cfg.get("text_column"),
                "label_column": cfg.get("label_column"), "target_column": cfg.get("target_column"),
                "feature_columns": cfg.get("feature_columns"), "classes": [str(c) for c in getattr(pipeline.steps[-1][1], "classes_", [])],
                "inputs": [{"name": "text" if task == "text_classification" else "features"}], "outputs": [{"name": "label"}, {"name": "probabilities"}],
                "sklearn": __import__("sklearn").__version__, "seed": seed, "mode": mode, "run_id": run_id}

    if algo in ITERATIVE:
        if pipeline is None:
            steps = [("features", _vectorizer(cfg.get("features") or {}))] if task == "text_classification" else []
            steps.append(("model", _estimator(task, algo, hp, seed)))
            pipeline = Pipeline(steps)
            if task == "text_classification":
                pipeline.steps[0][1].fit(x_tr)  # vocabulary learned once, then frozen
        feats = pipeline.steps[0][1] if task == "text_classification" else None
        X = feats.transform(x_tr) if feats is not None else x_tr
        clf = pipeline.steps[-1][1]
        classes = np.unique(np.concatenate([y_tr, np.asarray(getattr(clf, "classes_", []), dtype=y_tr.dtype)])) if task != "regression" else None
        batch = int(hp.get("batch_size", 256))
        rng = np.random.RandomState(seed + start_epoch)
        for epoch in range(start_epoch + 1, epochs + 1):
            order = rng.permutation(X.shape[0])
            for b0 in range(0, len(order), batch):
                idx = order[b0:b0 + batch]
                if classes is not None:
                    clf.partial_fit(X[idx], y_tr[idx], classes=classes)
                else:
                    clf.partial_fit(X[idx], y_tr[idx])
            epoch_metrics(epoch)
            ctx.progress(0.05 + 0.8 * epoch / float(epochs), "epoch %d/%d" % (epoch, epochs))
            if ck_every and epoch % ck_every == 0 and epoch < epochs:
                p = ctx.out_path("checkpoints", "run-%s-epoch-%d.marsmodel" % (run_id, epoch))
                sha = save_mars_model(p, pipeline, meta(epoch))
                ctx.metric(kind="checkpoint", step=epoch, rel_path=ctx.rel(p), sha256=sha, size_bytes=os.path.getsize(p))
    else:
        steps = [("features", _vectorizer(cfg.get("features") or {}))] if task == "text_classification" else []
        steps.append(("model", _estimator(task, algo, hp, seed)))
        pipeline = Pipeline(steps)
        ctx.progress(0.1, "fitting %s" % algo)
        pipeline.fit(x_tr, y_tr)
        epoch_metrics(1)
        ctx.progress(0.85, "fitted")

    final_epoch = epochs
    model_path = ctx.out_path("models/trainable", "run-%s.marsmodel" % run_id)
    sha = save_mars_model(model_path, pipeline, meta(final_epoch))
    ctx.progress(0.9, "saved model")

    sample = x_tr[:500] if isinstance(x_tr, list) else x_tr[:500]
    onnx_info = _export_onnx(ctx, pipeline, cfg, run_id, sample) if cfg.get("export_onnx", True) else {"ok": False, "error": "disabled"}

    evals = {}
    ref = {"format": "mars-sklearn", "rel_path": ctx.rel(model_path), "sha256": sha}
    pred = Predictor(ctx, ref)
    for name, d in (("validation", val_df), ("test", test_df)):
        if d is not None and len(d):
            evals[name] = evaluate_df(pred, d, {"task": "regression" if task == "regression" else "classification",
                                                "language_column": cfg.get("language_column")})
    ctx.progress(1.0, "done")
    return {
        "model": {"rel_path": ctx.rel(model_path), "sha256": sha, "size_bytes": os.path.getsize(model_path), "format": "mars-sklearn"},
        "onnx": onnx_info,
        "history": history,
        "evaluation": evals,
        "config": cfg,
        "algorithm": algo,
        "classes": meta(final_epoch)["classes"],
        "environment": ctx.environment(),
        "epochs": final_epoch,
    }
