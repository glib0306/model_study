# -*- coding: utf-8 -*-
"""Knowledge ingestion: text extraction and chunking (KNOW-003, LEARN-003, LEARN-004).

Chunks are returned to the backend, which stores them and builds the local
retrieval index. Retrieval updates the knowledge base only; it never changes
model weights (section 26).
"""
import html
import json
import os
import re

from . import lang
from .data import _docx_paragraphs, _pdf_paragraphs


def extract_text(path):
    ext = os.path.splitext(path)[1].lower()
    if ext in (".txt", ".md", ".csv", ".tsv"):
        with open(path, encoding="utf-8-sig", errors="replace") as f:
            return f.read()
    if ext in (".html", ".htm"):
        with open(path, encoding="utf-8-sig", errors="replace") as f:
            raw = f.read()
        raw = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", raw)
        raw = re.sub(r"(?i)<br\s*/?>|</p>|</div>|</h\d>|</li>", "\n\n", raw)
        return html.unescape(re.sub(r"<[^>]+>", " ", raw))
    if ext in (".json", ".jsonl"):
        with open(path, encoding="utf-8-sig") as f:
            raw = f.read()
        texts = []

        def walk(o):
            if isinstance(o, str):
                texts.append(o)
            elif isinstance(o, dict):
                for v in o.values():
                    walk(v)
            elif isinstance(o, list):
                for v in o:
                    walk(v)
        if ext == ".jsonl":
            for line in raw.splitlines():
                if line.strip():
                    walk(json.loads(line))
        else:
            walk(json.loads(raw))
        return "\n\n".join(texts)
    if ext == ".docx":
        return "\n\n".join(_docx_paragraphs(path))
    if ext == ".pdf":
        return "\n\n".join(_pdf_paragraphs(path))
    raise ValueError("Cannot extract text from %s files" % ext)


_SENT_END = re.compile(u"(?<=[.!?。！？])\\s*")


def chunk_text(text, max_chars=800, overlap=120):
    """Paragraph-first chunking; long paragraphs split at sentence ends (works for CJK punctuation too)."""
    paras = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
    pieces = []
    for p in paras:
        if len(p) <= max_chars:
            pieces.append(p)
            continue
        buf = ""
        for s in _SENT_END.split(p):
            if not s:
                continue
            if len(buf) + len(s) > max_chars and buf:
                pieces.append(buf.strip())
                buf = buf[-overlap:] if overlap else ""
            while len(s) > max_chars:  # a single run-on "sentence"
                pieces.append((buf + s[:max_chars]).strip())
                s = s[max_chars - overlap:]
                buf = ""
            buf += s if not buf or s[:1] in u"，。！？、" else " " + s
        if buf.strip():
            pieces.append(buf.strip())
    chunks = []
    buf = ""
    for piece in pieces:
        if buf and len(buf) + len(piece) + 2 > max_chars:
            chunks.append(buf)
            buf = piece
        else:
            buf = piece if not buf else buf + "\n\n" + piece
    if buf:
        chunks.append(buf)
    return chunks


def task_ingest(ctx, params):
    path = ctx.abs(params["rel_path"])
    text = lang.normalize(extract_text(path), "NFC")
    ctx.progress(0.5, "extracted %d characters" % len(text))
    chunks = chunk_text(text, int(params.get("max_chars", 800)), int(params.get("overlap", 120)))
    out = []
    for i, c in enumerate(chunks):
        code, _, _ = lang.detect(c)
        out.append({"index": i, "text": c, "language": code})
    doc_lang, _, _ = lang.detect(text[:20000])
    return {"char_count": len(text), "language": doc_lang, "chunks": out}
