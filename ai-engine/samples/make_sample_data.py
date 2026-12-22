# -*- coding: utf-8 -*-
"""Generate a small labelled multilingual review dataset for demos and tests.

    python make_sample_data.py <out_dir> [rows_per_language_per_label] [seed]

Writes reviews.csv, reviews_extra.csv (a second batch for retraining tests)
and a knowledge document. Labels: positive / negative. Languages: en, zh-CN,
zh-TW, ko, ru. The sentences are templated, so the task is easy on purpose:
it exercises the pipeline, it is not a benchmark.
"""
import csv
import os
import random
import sys

SUBJECTS = {
    "en": ["The battery", "This phone", "The delivery", "The screen", "Customer service", "The camera", "This laptop", "The price"],
    "zh-CN": ["电池", "这部手机", "物流", "屏幕", "客服", "相机", "这台电脑", "价格"],
    "zh-TW": ["電池", "這支手機", "物流", "螢幕", "客服", "相機", "這台電腦", "價格"],
    "ko": ["배터리가", "이 휴대폰은", "배송이", "화면이", "고객 서비스가", "카메라가", "이 노트북은", "가격이"],
    "ru": ["Батарея", "Этот телефон", "Доставка", "Экран", "Служба поддержки", "Камера", "Этот ноутбук", "Цена"],
}
POS = {
    "en": ["is excellent", "works perfectly", "exceeded my expectations", "is fantastic and reliable", "made me very happy", "is great value"],
    "zh-CN": ["非常好", "很满意", "超出预期", "质量很棒", "让我很开心", "物超所值"],
    "zh-TW": ["非常好", "很滿意", "超出預期", "品質很棒", "讓我很開心", "物超所值"],
    "ko": ["정말 좋아요", "아주 만족스러워요", "기대 이상이에요", "훌륭하고 믿을 만해요", "정말 마음에 들어요", "가성비가 최고예요"],
    "ru": ["просто отличная", "работает идеально", "превзошла ожидания", "надёжная и удобная", "очень порадовала", "того стоит"],
}
NEG = {
    "en": ["is terrible", "stopped working after a week", "was a huge disappointment", "is slow and unreliable", "made me angry", "is not worth the money"],
    "zh-CN": ["太差了", "一周就坏了", "非常失望", "又慢又不稳定", "让我很生气", "根本不值这个价"],
    "zh-TW": ["太差了", "一週就壞了", "非常失望", "又慢又不穩定", "讓我很生氣", "根本不值這個價"],
    "ko": ["정말 별로예요", "일주일 만에 고장 났어요", "너무 실망했어요", "느리고 불안정해요", "화가 나요", "돈이 아까워요"],
    "ru": ["ужасная", "сломалась через неделю", "сильно разочаровала", "медленная и ненадёжная", "очень разозлила", "не стоит своих денег"],
}
TAILS = {
    "en": ["", " Really.", " I would say so again.", " Honestly.", "!"],
    "zh-CN": ["", "。", "，真的。", "！", "，说实话。"],
    "zh-TW": ["", "。", "，真的。", "！", "，說實話。"],
    "ko": ["", ".", " 진짜로요.", "!", " 솔직히요."],
    "ru": ["", ".", " Честно.", "!", " Правда."],
}


def sentence(rng, code, label):
    s = rng.choice(SUBJECTS[code])
    p = rng.choice(POS[code] if label == "positive" else NEG[code])
    t = rng.choice(TAILS[code])
    sep = "" if code.startswith("zh") else " "
    return s + sep + p + t


def write(path, rows):
    with open(path, "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["id", "text", "label", "language"])
        for i, r in enumerate(rows):
            w.writerow([i + 1] + list(r))


def main():
    out = sys.argv[1]
    n = int(sys.argv[2]) if len(sys.argv) > 2 else 40
    seed = int(sys.argv[3]) if len(sys.argv) > 3 else 7
    rng = random.Random(seed)
    if not os.path.isdir(out):
        os.makedirs(out)
    rows = []
    for code in SUBJECTS:
        for label in ("positive", "negative"):
            for _ in range(n):
                rows.append((sentence(rng, code, label), label, code))
    rng.shuffle(rows)
    write(os.path.join(out, "reviews.csv"), rows)
    extra = [(sentence(rng, c, l), l, c) for c in SUBJECTS for l in ("positive", "negative") for _ in range(max(5, n // 4))]
    rng.shuffle(extra)
    write(os.path.join(out, "reviews_extra.csv"), extra)
    with open(os.path.join(out, "product_faq.md"), "w", encoding="utf-8") as f:
        f.write(u"# Product FAQ\n\nThe X200 phone battery lasts about two days with normal use. "
                u"Charging from empty to full takes 90 minutes with the bundled 25 W charger.\n\n"
                u"Warranty covers manufacturing defects for 24 months. Accidental damage is not covered.\n\n"
                u"## 常见问题\n\nX200 手机支持双卡双待。保修期为24个月，不包括人为损坏。\n\n"
                u"## 자주 묻는 질문\n\nX200은 방수 등급 IP68을 지원합니다. 배터리는 보통 이틀 정도 사용할 수 있습니다.\n\n"
                u"## Частые вопросы\n\nГарантия на X200 действует 24 месяца и не распространяется на механические повреждения.\n")
    print("wrote %d + %d rows to %s" % (len(rows), len(extra), out))


if __name__ == "__main__":
    main()
