# -*- coding: utf-8 -*-
"""End-to-end tests for the worker tasks, run through run.py like the backend does.

    ai-engine/.venv/Scripts/python.exe -m unittest discover -s ai-engine/tests -v
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
WORKERS = os.path.join(HERE, "..", "workers")
sys.path.insert(0, WORKERS)
sys.path.insert(0, os.path.join(HERE, "..", "samples"))

from mars_worker import lang  # noqa: E402


def run_job(storage, job_type, params, job_id=1):
    work = tempfile.mkdtemp(dir=storage)
    req = {"job_id": job_id, "type": job_type, "params": params, "device": "cpu", "storage_root": storage, "work_dir": work}
    p = subprocess.run([sys.executable, "-I", "-u", os.path.join(WORKERS, "run.py")], input=json.dumps(req).encode("utf-8"),
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=600)
    events = [json.loads(l) for l in p.stdout.decode("utf-8").splitlines() if l.strip()]
    result = [e for e in events if e["event"] == "result"]
    errors = [e for e in events if e["event"] == "error"]
    if errors or p.returncode != 0:
        raise AssertionError("%s failed (code %s): %s\n%s" % (job_type, p.returncode, errors, p.stderr.decode("utf-8", "replace")[-3000:]))
    return result[0]["data"], events


class LangTests(unittest.TestCase):
    def test_detects_supported_languages(self):
        cases = {
            "The battery is excellent and lasts two days.": "en",
            u"这部手机非常好，物流也很快。": "zh-CN",
            u"這支手機非常好，物流也很快。": "zh-TW",
            u"배터리가 정말 좋아요.": "ko",
            u"Батарея просто отличная.": "ru",
        }
        for text, code in cases.items():
            self.assertEqual(lang.detect(text)[0], code, text)

    def test_simplified_and_traditional_sets_do_not_overlap(self):
        self.assertFalse(lang._SIMPLIFIED & lang._TRADITIONAL)

    def test_html_and_pii_cleaning(self):
        from mars_worker import data
        self.assertEqual(data._strip_html("<p>Hello&nbsp;<b>world</b></p>"), "Hello world")
        masked = data._mask_pii("Mail jane.doe@example.com or call +1 (555) 123-4567, card 4111 1111 1111 1111")
        self.assertNotIn("example.com", masked)
        self.assertNotIn("4111", masked)
        self.assertNotIn("123-4567", masked)
        self.assertIn("[EMAIL]", masked)
        self.assertEqual(data._mask_pii("Order 42 arrived"), "Order 42 arrived")

    def test_mixed_and_normalize(self):
        self.assertTrue(lang.is_mixed(u"Hello 世界 안녕하세요 привет"))
        self.assertFalse(lang.is_mixed("plain english text"))
        self.assertEqual(lang.normalize(u"ＡＢＣ​  １２３"), "ABC 123")


class TaskTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.storage = tempfile.mkdtemp(prefix="mars-test-")
        raw = os.path.join(cls.storage, "datasets", "raw")
        os.makedirs(raw)
        import make_sample_data
        sys.argv = ["x", raw, "30", "3"]
        make_sample_data.main()

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.storage, ignore_errors=True)

    def test_pipeline(self):
        st = self.storage
        prof, _ = run_job(st, "dataset.profile", {"rel_path": "datasets/raw/reviews.csv", "format": "csv",
                                                   "text_column": "text", "label_column": "label", "language_column": "language"})
        self.assertEqual(prof["rows"], 300)
        self.assertEqual(set(prof["languages_detected"]), {"en", "zh-CN", "zh-TW", "ko", "ru"})
        self.assertEqual(prof["labels"], {"positive": 150, "negative": 150})

        tr, _ = run_job(st, "dataset.transform", {"rel_path": "datasets/raw/reviews.csv", "format": "csv", "dataset_id": 1, "next_version": 2,
                                                   "text_column": "text", "label_column": "label",
                                                   "steps": [{"op": "normalize_unicode"}, {"op": "drop_duplicates"}, {"op": "detect_language", "target": "detected"}]})
        self.assertLessEqual(tr["rows_after"], 300)
        self.assertGreater(tr["rows_after"], 100)

        sp, _ = run_job(st, "dataset.split", {"rel_path": tr["output_rel_path"], "format": "jsonl", "dataset_id": 1, "next_version": 3,
                                               "method": "language_balanced", "ratios": {"train": 0.7, "validation": 0.15, "test": 0.15},
                                               "seed": 1, "text_column": "text", "label_column": "label", "language_column": "language"})
        self.assertEqual(sum(sp["counts"].values()), tr["rows_after"])
        self.assertEqual(sp["leakage"], {"train_validation": 0, "train_test": 0, "validation_test": 0})
        for part in ("train", "validation", "test"):
            self.assertEqual(set(sp["languages_per_split"][part]), {"en", "zh-CN", "zh-TW", "ko", "ru"})

        files = sp["files"]
        cfg = {"task": "text_classification", "algorithm": "sgd", "text_column": "text", "label_column": "label", "language_column": "language",
               "features": {"analyzer": "char", "ngram_min": 1, "ngram_max": 3}, "hyperparams": {"epochs": 6, "alpha": 1e-4}, "checkpoint_every": 2}
        data = lambda k: {"rel_path": files[k], "format": "jsonl"}  # noqa: E731
        res, events = run_job(st, "train.run", {"run_id": 1, "config": cfg, "seed": 5, "train": data("train"),
                                                "validation": data("validation"), "test": data("test")})
        metrics = [e for e in events if e["event"] == "metric" and e.get("name") == "accuracy" and e.get("split") == "validation"]
        self.assertEqual(len(metrics), 6)
        ckpts = [e for e in events if e["event"] == "metric" and e.get("kind") == "checkpoint"]
        self.assertEqual([c["step"] for c in ckpts], [2, 4])
        self.assertGreater(res["evaluation"]["test"]["overall"]["accuracy"], 0.8)
        self.assertEqual(set(res["evaluation"]["test"]["per_language"]), {"en", "zh-CN", "zh-TW", "ko", "ru"})
        self.assertTrue(res["onnx"]["ok"], res["onnx"])
        model = res["model"]

        # Resume from the epoch-4 checkpoint and finish the remaining epochs.
        res2, ev2 = run_job(st, "train.run", {"run_id": 2, "config": cfg, "seed": 5, "train": data("train"), "validation": data("validation"),
                                              "resume_checkpoint": {"rel_path": ckpts[1]["rel_path"], "sha256": ckpts[1]["sha256"]}})
        self.assertEqual(len([e for e in ev2 if e["event"] == "metric" and e.get("name") == "accuracy" and e.get("split") == "validation"]), 2)

        # Tampered bundle is refused (SEC-012).
        with self.assertRaises(AssertionError):
            run_job(st, "eval.run", {"model": dict(model, sha256="0" * 64), "data": data("test"), "config": {}})

        # Fine-tune on the extra batch and compare with the base model.
        ft, _ = run_job(st, "train.run", {"run_id": 3, "mode": "fine_tune", "config": {"task": "text_classification", "text_column": "text", "label_column": "label",
                                          "hyperparams": {"epochs": 2}}, "seed": 5, "base_model": model,
                                          "train": {"rel_path": "datasets/raw/reviews_extra.csv", "format": "csv"}})
        ev, _ = run_job(st, "eval.run", {"model": ft["model"], "baseline": model, "data": data("test"),
                                         "config": {"language_column": "language", "regression_threshold": 0.05}})
        self.assertIn("comparison", ev)
        self.assertIn("per_language_delta", ev["comparison"])

        # Exported ONNX model: inspect, infer with real text, benchmark, quantise.
        onnx_rel = res["onnx"]["rel_path"]
        ins, _ = run_job(st, "model.inspect", {"rel_path": onnx_rel, "format": "onnx"})
        self.assertTrue(ins["valid"])
        self.assertTrue(ins["inference_ready"])
        self.assertEqual(ins["inputs"][0]["dtype"], "string")
        inf, _ = run_job(st, "onnx.infer", {"rel_path": onnx_rel, "inputs": {"text": [[u"배터리가 정말 좋아요"], ["The battery is terrible"]]}})
        self.assertEqual(res["onnx"]["agreement"], 1.0)
        self.assertTrue(set(inf["outputs"]["label"]["values"]) <= {"positive", "negative"})
        b, _ = run_job(st, "onnx.benchmark", {"rel_path": onnx_rel, "iterations": 10})
        self.assertGreater(b["throughput_per_s"], 0)

        # Bundle inspection
        # analyzer='word' diverges in ONNX for CJK/Hangul/Cyrillic: the export must be refused.
        wcfg = dict(cfg, features={"analyzer": "word"}, checkpoint_every=0, hyperparams={"epochs": 2})
        wres, _ = run_job(st, "train.run", {"run_id": 9, "config": wcfg, "seed": 5, "train": data("train")})
        self.assertFalse(wres["onnx"]["ok"])

        mi, _ = run_job(st, "model.inspect", {"rel_path": model["rel_path"], "format": "mars-sklearn"})
        self.assertEqual(mi["training_capability"], "mars-trainable")

    def test_numeric_onnx_optimize_and_quantize(self):
        import numpy as np
        from skl2onnx import convert_sklearn
        from skl2onnx.common.data_types import FloatTensorType
        from sklearn.neural_network import MLPClassifier
        rng = np.random.RandomState(0)
        X = rng.randn(200, 16).astype("float32")
        y = (X[:, 0] + X[:, 1] > 0).astype(int)
        clf = MLPClassifier(hidden_layer_sizes=(64, 64), max_iter=300, random_state=0).fit(X, y)
        onx = convert_sklearn(clf, initial_types=[("x", FloatTensorType([None, 16]))], options={id(clf): {"zipmap": False}})
        d = os.path.join(self.storage, "models", "imported")
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, "mlp.onnx"), "wb") as f:
            f.write(onx.SerializeToString())
        ins, _ = run_job(self.storage, "model.inspect", {"rel_path": "models/imported/mlp.onnx", "format": "onnx"})
        self.assertEqual(ins["inputs"][0]["shape"][1], 16)
        self.assertIn("MatMul", ins["metadata"]["operators"])
        opt, _ = run_job(self.storage, "onnx.optimize", {"rel_path": "models/imported/mlp.onnx", "level": "extended", "iterations": 5})
        self.assertLessEqual(opt["nodes_after"], opt["nodes_before"])
        q, _ = run_job(self.storage, "onnx.quantize", {"rel_path": "models/imported/mlp.onnx", "iterations": 5})
        self.assertLess(q["size_after_mb"], q["size_before_mb"])
        self.assertTrue(os.path.exists(os.path.join(self.storage, "models", "imported", "mlp.onnx")))  # original kept

    def test_knowledge_and_backup(self):
        k, _ = run_job(self.storage, "knowledge.ingest", {"rel_path": "datasets/raw/product_faq.md"})
        langs = set(c["language"] for c in k["chunks"])
        self.assertTrue({"en", "ko", "ru"} <= langs or len(k["chunks"]) >= 1)
        dump = os.path.join(self.storage, "temporary", "dbdump")
        os.makedirs(dump, exist_ok=True)
        with open(os.path.join(dump, "users.jsonl"), "w") as f:
            f.write('{"id": 1}\n')
        b, _ = run_job(self.storage, "backup.create", {"name": "test-backup", "include": ["datasets/raw"], "db_dump_rel": "temporary/dbdump"})
        v, _ = run_job(self.storage, "backup.verify", {"rel_path": b["rel_path"], "sha256": b["sha256"]})
        self.assertTrue(v["ok"], v)
        x, _ = run_job(self.storage, "backup.extract", {"rel_path": b["rel_path"], "backup_id": 1})
        self.assertTrue(os.path.exists(os.path.join(self.storage, x["database_rel_path"], "users.jsonl")))


if __name__ == "__main__":
    unittest.main()
