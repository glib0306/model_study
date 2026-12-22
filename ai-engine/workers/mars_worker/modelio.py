"""MARS-native model bundles (.marsmodel).

A bundle is a zip with meta.json and model.pkl (a fitted scikit-learn
pipeline). Only bundles that MARS itself produced are ever loaded: the backend
records their SHA-256 at creation and passes it here, and loading refuses a
file whose hash differs (SEC-012). Imported pickles never reach this code.
"""
import hashlib
import io
import json
import pickle
import zipfile


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def save_mars_model(path, model, meta):
    buf = io.BytesIO()
    pickle.dump(model, buf, protocol=4)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("meta.json", json.dumps(meta, ensure_ascii=False, indent=1))
        z.writestr("model.pkl", buf.getvalue())
    return sha256_file(path)


def load_mars_model(path, expected_sha256=None):
    if expected_sha256:
        actual = sha256_file(path)
        if actual != expected_sha256:
            raise ValueError("Integrity check failed for %s: expected %s, got %s" % (path, expected_sha256, actual))
    with zipfile.ZipFile(path) as z:
        meta = json.loads(z.read("meta.json").decode("utf-8"))
        model = pickle.loads(z.read("model.pkl"))
    return {"model": model, "meta": meta}
