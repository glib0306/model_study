# -*- coding: utf-8 -*-
"""Dataset tasks (DATA-006 to DATA-018, MLR-006, MLR-016).

Tabular and text data are loaded into pandas. Processed versions are always
written as UTF-8 JSONL, one record per line, under datasets/processed (or
training/validation/testing for splits). Source files are never modified.
"""
import collections
import json
import os
import re
import zipfile
import xml.etree.ElementTree as ET

from . import lang

TEXT_FORMATS = ("csv", "tsv", "json", "jsonl", "txt", "xml", "xlsx", "pdf", "docx")
MEDIA_EXT = {
    "image": (".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff"),
    "audio": (".wav", ".mp3", ".flac"),
    "video": (".mp4",),
}


def _docx_paragraphs(path):
    with zipfile.ZipFile(path) as z:
        xml = z.read("word/document.xml").decode("utf-8")
    paras = []
    for p in re.findall(r"<w:p[ >].*?</w:p>", xml, flags=re.S):
        text = "".join(re.findall(r"<w:t[^>]*>(.*?)</w:t>", p, flags=re.S))
        text = (text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", '"').replace("&apos;", "'").replace("&amp;", "&"))
        if text.strip():
            paras.append(text.strip())
    return paras


def _pdf_paragraphs(path):
    try:
        from pdfminer.high_level import extract_text
    except ImportError:
        raise ValueError("PDF text extraction needs pdfminer.six, which is not installed in this environment")
    text = extract_text(path)
    return [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]


def _xml_records(path):
    root = ET.parse(path).getroot()
    rows = []
    for child in list(root):
        if len(child):
            rows.append({c.tag: (c.text or "").strip() for c in child})
        else:
            rows.append({"text": (child.text or "").strip(), **child.attrib})
    return rows


def load_table(path, fmt):
    import pandas as pd
    if fmt == "csv":
        return pd.read_csv(path, encoding="utf-8-sig", dtype=str, keep_default_na=False, na_values=[""])
    if fmt == "tsv":
        return pd.read_csv(path, sep="\t", encoding="utf-8-sig", dtype=str, keep_default_na=False, na_values=[""], quoting=3)
    if fmt == "jsonl":
        return pd.read_json(path, lines=True, dtype=False, encoding="utf-8")
    if fmt == "json":
        with open(path, encoding="utf-8-sig") as f:
            data = json.load(f)
        if isinstance(data, dict):
            for v in data.values():
                if isinstance(v, list):
                    data = v
                    break
        return pd.DataFrame(data)
    if fmt == "txt":
        with open(path, encoding="utf-8-sig") as f:
            lines = [l.rstrip("\r\n") for l in f]
        return pd.DataFrame({"text": [l for l in lines if l.strip()]})
    if fmt == "xml":
        return pd.DataFrame(_xml_records(path))
    if fmt == "xlsx":
        try:
            return pd.read_excel(path, dtype=str, engine="openpyxl")
        except ImportError:
            raise ValueError("XLSX import needs openpyxl, which is not installed in this environment")
    if fmt == "docx":
        return pd.DataFrame({"text": _docx_paragraphs(path)})
    if fmt == "pdf":
        return pd.DataFrame({"text": _pdf_paragraphs(path)})
    raise ValueError("Unsupported tabular format: %s" % fmt)


def write_jsonl(df, path):
    df.to_json(path, orient="records", lines=True, force_ascii=False)
    return int(len(df))


def _profile_media(path):
    counts = collections.Counter()
    labels = collections.Counter()
    sizes = 0
    files = 0
    with zipfile.ZipFile(path) as z:
        for info in z.infolist():
            if info.is_dir():
                continue
            ext = os.path.splitext(info.filename)[1].lower()
            kind = next((k for k, v in MEDIA_EXT.items() if ext in v), "other")
            counts[kind] += 1
            sizes += info.file_size
            files += 1
            parts = info.filename.split("/")
            if len(parts) >= 2:
                labels[parts[-2]] += 1  # folder-per-class convention
    return {"kind": "media", "rows": files, "media_types": dict(counts), "total_uncompressed_bytes": sizes,
            "labels": dict(labels.most_common(200)), "columns": [], "issues": [] if files else ["Archive is empty"]}


def profile_df(df, text_column=None, label_column=None, language_column=None):
    issues = []
    rows = int(len(df))
    cols = []
    for c in df.columns:
        s = df[c]
        missing = int(s.isna().sum() + (s.astype(str).str.strip() == "").sum() if s.dtype == object else s.isna().sum())
        sample = s.dropna().astype(str).head(3).tolist()
        cols.append({"name": str(c), "dtype": str(s.dtype), "missing": missing, "unique": int(s.nunique(dropna=True)),
                     "sample": [x[:120] for x in sample]})
        if rows and missing / float(rows) > 0.2:
            issues.append("Column '%s' is %.0f%% missing" % (c, 100.0 * missing / rows))
    dup = int(df.astype(str).duplicated().sum()) if rows else 0
    if dup:
        issues.append("%d duplicate rows" % dup)
    out = {"kind": "table", "rows": rows, "columns": cols, "duplicate_rows": dup}

    if text_column and text_column in df.columns:
        texts = df[text_column].fillna("").astype(str)
        lengths = texts.str.len()
        langs = collections.Counter()
        mixed = 0
        for t in texts:
            code, _, _ = lang.detect(t)
            langs[code] += 1
            if lang.is_mixed(t):
                mixed += 1
        dup_text = int(texts.map(lambda t: lang.normalize(t, "NFKC").lower()).duplicated().sum())
        empty = int((texts.str.strip() == "").sum())
        out["text"] = {"column": text_column, "length_mean": float(lengths.mean()) if rows else 0, "length_max": int(lengths.max()) if rows else 0,
                       "empty": empty, "duplicate_texts": dup_text, "mixed_language_rows": mixed}
        out["languages_detected"] = dict(langs.most_common())
        if empty:
            issues.append("%d empty texts" % empty)
        if dup_text:
            issues.append("%d duplicate texts after normalisation" % dup_text)
    if language_column and language_column in df.columns:
        out["languages_declared"] = {str(k): int(v) for k, v in df[language_column].fillna("und").value_counts().items()}
    if label_column and label_column in df.columns:
        vc = df[label_column].fillna("<missing>").astype(str).value_counts()
        out["labels"] = {str(k): int(v) for k, v in vc.head(500).items()}
        if len(vc) > 1 and vc.min() * 10 < vc.max():
            issues.append("Labels are imbalanced: largest class is %dx the smallest" % (vc.max() // max(vc.min(), 1)))
    out["issues"] = issues
    out["quality_score"] = max(0, 100 - 10 * len(issues))
    return out


def task_profile(ctx, params):
    path = ctx.abs(params["rel_path"])
    fmt = params["format"]
    ctx.progress(0.1, "loading")
    if fmt == "zip":
        return _profile_media(path)
    df = load_table(path, fmt)
    ctx.progress(0.5, "profiling %d rows" % len(df))
    rep = profile_df(df, params.get("text_column"), params.get("label_column"), params.get("language_column"))
    return rep


# ------------------------------------------------------------------ transforms

_TAG = re.compile(r"<[^>]+>")
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
_PHONE = re.compile(r"(?<!\w)\+?\d[\d \-().]{7,}\d(?!\w)")
_CARD = re.compile(r"(?<!\d)(?:\d[ -]?){13,19}(?!\d)")


def _strip_html(v):
    import html as _html
    return re.sub(r"\s+", " ", _html.unescape(_TAG.sub(" ", v))).strip()


def _mask_pii(v):
    """Replace e-mail addresses, card-like digit runs and phone numbers with placeholders."""
    v = _EMAIL.sub("[EMAIL]", v)
    v = _CARD.sub("[NUMBER]", v)
    return _PHONE.sub("[PHONE]", v)


def _apply_step(df, step, text_column):
    op = step["op"]
    cols = step.get("columns") or ([text_column] if text_column else [])
    if op == "normalize_unicode":
        form = step.get("form", "NFKC")
        for c in cols:
            df[c] = df[c].map(lambda v: lang.normalize(v, form) if isinstance(v, str) else v)
    elif op == "strip_whitespace":
        for c in df.columns:
            if df[c].dtype == object:
                df[c] = df[c].map(lambda v: v.strip() if isinstance(v, str) else v)
    elif op == "lowercase":
        for c in cols:
            df[c] = df[c].map(lambda v: v.lower() if isinstance(v, str) else v)
    elif op == "drop_missing":
        sub = step.get("columns") or None
        df = df.replace("", float("nan")).dropna(subset=sub)
    elif op == "drop_duplicates":
        sub = step.get("columns") or None
        if sub is None and text_column:
            key = df[text_column].map(lambda t: lang.normalize(str(t), "NFKC").lower())
            df = df[~key.duplicated()]
        else:
            df = df.drop_duplicates(subset=sub)
    elif op == "drop_empty_text":
        df = df[df[text_column].fillna("").astype(str).str.strip() != ""]
    elif op == "detect_language":
        target = step.get("target", "language")
        df[target] = df[text_column].fillna("").astype(str).map(lambda t: lang.detect(t)[0])
    elif op == "filter_language":
        keep = set(step["languages"])
        col = step.get("language_column")
        codes = df[col] if col and col in df.columns else df[text_column].fillna("").astype(str).map(lambda t: lang.detect(t)[0])
        df = df[codes.isin(keep)]
    elif op == "map_labels":
        col = step["column"]
        mapping = step["mapping"]
        df[col] = df[col].map(lambda v: mapping.get(str(v), v))
    elif op == "rename_columns":
        df = df.rename(columns=step["mapping"])
    elif op == "drop_columns":
        df = df.drop(columns=[c for c in step["columns"] if c in df.columns])
    elif op == "sample":
        n = min(int(step["n"]), len(df))
        df = df.sample(n=n, random_state=int(step.get("seed", 0)))
    elif op == "remove_html":
        for c in cols:
            df[c] = df[c].map(lambda v: _strip_html(v) if isinstance(v, str) else v)
    elif op == "mask_pii":
        for c in cols:
            df[c] = df[c].map(lambda v: _mask_pii(v) if isinstance(v, str) else v)
    else:
        raise ValueError("Unknown transform step: %s" % op)
    return df.reset_index(drop=True)


def task_transform(ctx, params):
    df = load_table(ctx.abs(params["rel_path"]), params["format"])
    before = len(df)
    log = []
    steps = params.get("steps") or []
    for i, step in enumerate(steps):
        n0 = len(df)
        df = _apply_step(df, step, params.get("text_column"))
        log.append({"op": step["op"], "rows_before": n0, "rows_after": int(len(df))})
        ctx.progress(0.1 + 0.7 * (i + 1) / max(1, len(steps)), step["op"])
    out = ctx.out_path("datasets/processed", "ds%s-v%s.jsonl" % (params["dataset_id"], params["next_version"]))
    rows = write_jsonl(df, out)
    prof = profile_df(df, params.get("text_column"), params.get("label_column"), params.get("language_column"))
    return {"output_rel_path": ctx.rel(out), "rows_before": before, "rows_after": rows, "steps": log, "profile": prof}


def _split_indices(df, method, ratios, seed, label_column, language_column, text_column, group_column, time_column):
    import numpy as np
    rng = np.random.RandomState(seed)
    n = len(df)
    r_train, r_val = ratios.get("train", 0.8), ratios.get("validation", 0.1)
    assign = np.empty(n, dtype=object)

    def cut(idx):
        idx = np.array(idx)
        k1 = int(round(len(idx) * r_train))
        k2 = k1 + int(round(len(idx) * r_val))
        assign[idx[:k1]] = "train"
        assign[idx[k1:k2]] = "validation"
        assign[idx[k2:]] = "test"

    if method == "random":
        cut(rng.permutation(n))
    elif method in ("stratified", "language_balanced"):
        if method == "stratified":
            if not label_column:
                raise ValueError("Stratified split needs a label column")
            keys = df[label_column].astype(str)
        else:
            keys = df[language_column].astype(str) if language_column and language_column in df.columns else \
                df[text_column].fillna("").astype(str).map(lambda t: lang.detect(t)[0])
        for _, idx in df.groupby(keys.values).indices.items():
            cut(rng.permutation(idx))
    elif method == "group":
        if not group_column:
            raise ValueError("Group split needs a group column")
        groups = df[group_column].astype(str).unique()
        rng.shuffle(groups)
        g1 = int(round(len(groups) * r_train))
        g2 = g1 + int(round(len(groups) * r_val))
        gmap = {g: ("train" if i < g1 else "validation" if i < g2 else "test") for i, g in enumerate(groups)}
        assign[:] = df[group_column].astype(str).map(gmap).values
    elif method == "time":
        if not time_column:
            raise ValueError("Time split needs a time column")
        order = np.argsort(df[time_column].astype(str).values, kind="stable")
        cut(order)
    else:
        raise ValueError("Unknown split method: %s" % method)
    return assign


def task_split(ctx, params):
    df = load_table(ctx.abs(params["rel_path"]), params["format"])
    tc = params.get("text_column")
    assign = _split_indices(df, params.get("method", "random"), params.get("ratios") or {}, int(params.get("seed", 42)),
                            params.get("label_column"), params.get("language_column"), tc, params.get("group_column"), params.get("time_column"))
    files = {}
    counts = {}
    dirs = {"train": "datasets/training", "validation": "datasets/validation", "test": "datasets/testing"}
    for part in ("train", "validation", "test"):
        sub = df[assign == part].reset_index(drop=True)
        p = ctx.out_path(dirs[part], "ds%s-v%s-%s.jsonl" % (params["dataset_id"], params["next_version"], part))
        counts[part] = write_jsonl(sub, p)
        files[part] = ctx.rel(p)
    ctx.progress(0.8, "checking leakage")
    leakage = {}
    if tc:
        norm = df[tc].fillna("").astype(str).map(lambda t: lang.normalize(t, "NFKC").lower())
        sets = {p: set(norm[assign == p]) for p in ("train", "validation", "test")}
        leakage = {"train_validation": len(sets["train"] & sets["validation"]), "train_test": len(sets["train"] & sets["test"]),
                   "validation_test": len(sets["validation"] & sets["test"])}
    per_lang = {}
    if tc:
        langs = df[params["language_column"]].astype(str) if params.get("language_column") in df.columns else df[tc].fillna("").astype(str).map(lambda t: lang.detect(t)[0])
        for part in ("train", "validation", "test"):
            per_lang[part] = {str(k): int(v) for k, v in langs[assign == part].value_counts().items()}
    return {"files": files, "counts": counts, "leakage": leakage, "languages_per_split": per_lang,
            "method": params.get("method", "random"), "seed": int(params.get("seed", 42))}


def task_merge(ctx, params):
    import pandas as pd
    frames = []
    for src in params["sources"]:
        d = load_table(ctx.abs(src["rel_path"]), src["format"])
        if params.get("add_source_column"):
            d["_source"] = src.get("label", src["rel_path"])
        frames.append(d)
    df = pd.concat(frames, ignore_index=True, sort=False)
    before = len(df)
    if params.get("drop_duplicates") and params.get("text_column"):
        key = df[params["text_column"]].map(lambda t: lang.normalize(str(t), "NFKC").lower())
        df = df[~key.duplicated()].reset_index(drop=True)
    out = ctx.out_path("datasets/processed", "ds%s-v%s.jsonl" % (params["dataset_id"], params["next_version"]))
    rows = write_jsonl(df, out)
    return {"output_rel_path": ctx.rel(out), "rows_before": before, "rows_after": rows,
            "profile": profile_df(df, params.get("text_column"), params.get("label_column"), params.get("language_column"))}


def task_export_annotations(ctx, params):
    """Write the source rows plus the agreed labels as a new labelled dataset (ANNOT-009)."""
    df = load_table(ctx.abs(params["rel_path"]), params["format"])
    labels = params["labels"]  # {item_index: label}
    col = params.get("label_column", "label")
    df[col] = [labels.get(str(i)) for i in range(len(df))]
    df = df[df[col].notna()].reset_index(drop=True)
    out = ctx.out_path("datasets/labeled", "ds%s-v%s-labeled.jsonl" % (params["dataset_id"], params["next_version"]))
    rows = write_jsonl(df, out)
    return {"output_rel_path": ctx.rel(out), "rows_after": rows,
            "profile": profile_df(df, params.get("text_column"), col, params.get("language_column"))}


def task_rows(ctx, params):
    """Return a window of rows for previews and annotation (keeps the UI off raw files)."""
    df = load_table(ctx.abs(params["rel_path"]), params["format"])
    start = int(params.get("offset", 0))
    end = start + int(params.get("limit", 50))
    sub = df.iloc[start:end]
    return {"total": int(len(df)), "offset": start, "columns": [str(c) for c in df.columns],
            "rows": json.loads(sub.to_json(orient="records", force_ascii=False))}
