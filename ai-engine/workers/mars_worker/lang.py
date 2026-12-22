# -*- coding: utf-8 -*-
"""Offline language identification and text normalisation (MLR-001 to MLR-004).

The detector is script-based: it counts characters per Unicode script and
uses a few distinguishing characters to split Simplified from Traditional
Chinese. It needs no model files, so it works on a fresh offline install.
It separates the five MARS languages well; it cannot tell apart languages
that share a script (e.g. English vs French). Register a model-based detector
for that. The same rules are implemented in backend/src/lib/lang.ts.
"""
import unicodedata

# Characters whose form differs between Simplified and Traditional Chinese.
_SIMPLIFIED = set(u"这个们说时会过来对开关还没东发后见应长门问间听车马鱼鸟书学国语话谁让认识读写钱银铁电脑网络爱乐号码页题实际变动总经济区处业务产议论买卖买员单条级师医药种类样确质导实层齐专业与为当观点决议")
_TRADITIONAL = set(u"這個們說時會過來對開關還沒東發後見應長門問間聽車馬魚鳥書學國語話誰讓認識讀寫錢銀鐵電腦網絡愛樂號碼頁題實際變動總經濟區處業務產議論買賣員單條級師醫藥種類樣確質導層齊專與為當觀點決議")

SUPPORTED = ("en", "zh-CN", "zh-TW", "ko", "ru")


def script_of(ch):
    o = ord(ch)
    if 0x4E00 <= o <= 0x9FFF or 0x3400 <= o <= 0x4DBF or 0xF900 <= o <= 0xFAFF or 0x20000 <= o <= 0x2FA1F:
        return "han"
    if 0xAC00 <= o <= 0xD7AF or 0x1100 <= o <= 0x11FF or 0x3130 <= o <= 0x318F:
        return "hangul"
    if 0x3040 <= o <= 0x30FF:
        return "kana"
    if 0x0400 <= o <= 0x04FF or 0x0500 <= o <= 0x052F:
        return "cyrillic"
    if ("A" <= ch <= "Z") or ("a" <= ch <= "z") or 0x00C0 <= o <= 0x024F:
        return "latin"
    return None


def script_counts(text):
    counts = {}
    for ch in text:
        s = script_of(ch)
        if s:
            counts[s] = counts.get(s, 0) + 1
    return counts


def detect(text):
    """Return (language_code, confidence, script_counts). Code is 'und' when undecidable."""
    if not text:
        return "und", 0.0, {}
    counts = script_counts(text)
    total = sum(counts.values())
    if total == 0:
        return "und", 0.0, counts
    # Hangul wins over Han: Korean text sometimes includes Hanja.
    if counts.get("hangul", 0) / float(total) >= 0.3:
        return "ko", counts["hangul"] / float(total), counts
    if counts.get("kana", 0) > 0 and counts.get("kana", 0) / float(total) >= 0.1:
        return "ja", counts["kana"] / float(total), counts
    top = max(counts, key=counts.get)
    share = counts[top] / float(total)
    if top == "han":
        simp = sum(1 for c in text if c in _SIMPLIFIED)
        trad = sum(1 for c in text if c in _TRADITIONAL)
        if trad > simp:
            return "zh-TW", share, counts
        return "zh-CN", share * (0.9 if simp == trad == 0 else 1.0), counts
    if top == "cyrillic":
        return "ru", share, counts
    if top == "latin":
        return "en", share * 0.8, counts  # script alone cannot confirm English
    return "und", 0.0, counts


def is_mixed(text, threshold=0.15):
    """MLR-004: True when a second script makes up at least `threshold` of letters."""
    counts = script_counts(text)
    total = float(sum(counts.values()) or 1)
    return len([c for c in counts.values() if c / total >= threshold]) > 1


def normalize(text, form="NFKC", lang=None):
    """Unicode normalisation (MLR-002) plus language-specific clean-up."""
    if text is None:
        return text
    t = unicodedata.normalize(form, text)
    t = t.replace(u"​", "").replace(u"﻿", "")
    if lang == "ru":
        # Keep ё as written but unify the combining-breve form of й (NFKC already composes it).
        pass
    return " ".join(t.split()) if "\n" not in t else "\n".join(" ".join(l.split()) for l in t.split("\n"))
