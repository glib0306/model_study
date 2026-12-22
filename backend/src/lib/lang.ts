/**
 * Script-based language identification, mirroring ai-engine/workers/mars_worker/lang.py
 * so the API can answer instantly without starting a worker (MULTI-007, MLR-003).
 */
const SIMPLIFIED = new Set(Array.from('这个们说时会过来对开关还没东发后见应长门问间听车马鱼鸟书学国语话谁让认识读写钱银铁电脑网络爱乐号码页题实际变动总经济区处业务产议论买卖员单条级师医药种类样确质导层齐专与为当观点决'));
const TRADITIONAL = new Set(Array.from('這個們說時會過來對開關還沒東發後見應長門問間聽車馬魚鳥書學國語話誰讓認識讀寫錢銀鐵電腦網絡愛樂號碼頁題實際變動總經濟區處業務產議論買賣員單條級師醫藥種類樣確質導層齊專與為當觀點決'));

export type Script = 'han' | 'hangul' | 'kana' | 'cyrillic' | 'latin';

export function scriptOf(ch: string): Script | null {
  const o = ch.codePointAt(0) || 0;
  if ((o >= 0x4e00 && o <= 0x9fff) || (o >= 0x3400 && o <= 0x4dbf) || (o >= 0xf900 && o <= 0xfaff) || (o >= 0x20000 && o <= 0x2fa1f)) return 'han';
  if ((o >= 0xac00 && o <= 0xd7af) || (o >= 0x1100 && o <= 0x11ff) || (o >= 0x3130 && o <= 0x318f)) return 'hangul';
  if (o >= 0x3040 && o <= 0x30ff) return 'kana';
  if (o >= 0x0400 && o <= 0x052f) return 'cyrillic';
  if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (o >= 0xc0 && o <= 0x24f)) return 'latin';
  return null;
}

export function scriptCounts(text: string): Record<string, number> {
  const c: Record<string, number> = {};
  for (const ch of Array.from(text)) {
    const s = scriptOf(ch);
    if (s) c[s] = (c[s] || 0) + 1;
  }
  return c;
}

export interface Detection { language: string; confidence: number; scripts: Record<string, number>; mixed: boolean }

export function detectLanguage(text: string): Detection {
  const scripts = scriptCounts(text || '');
  const total = Object.values(scripts).reduce((a, b) => a + b, 0);
  const mixed = Object.values(scripts).filter((n) => total && n / total >= 0.15).length > 1;
  const res = (language: string, confidence: number): Detection => ({ language, confidence: Math.round(confidence * 1000) / 1000, scripts, mixed });
  if (!total) return res('und', 0);
  const share = (s: string) => (scripts[s] || 0) / total;
  if (share('hangul') >= 0.3) return res('ko', share('hangul'));
  if (share('kana') >= 0.1) return res('ja', share('kana'));
  const top = Object.keys(scripts).sort((a, b) => scripts[b] - scripts[a])[0];
  if (top === 'han') {
    let simp = 0;
    let trad = 0;
    for (const ch of Array.from(text)) { if (SIMPLIFIED.has(ch)) simp++; if (TRADITIONAL.has(ch)) trad++; }
    if (trad > simp) return res('zh-TW', share('han'));
    return res('zh-CN', share('han') * (simp === 0 && trad === 0 ? 0.9 : 1));
  }
  if (top === 'cyrillic') return res('ru', share('cyrillic'));
  if (top === 'latin') return res('en', share('latin') * 0.8);
  return res('und', 0);
}

/** Unicode normalisation (MLR-002) with whitespace clean-up. */
export function normalizeText(text: string, form: 'NFC' | 'NFD' | 'NFKC' | 'NFKD' = 'NFKC'): string {
  return text.normalize(form).replace(/[​﻿]/g, '').split('\n').map((l) => l.split(/\s+/).filter(Boolean).join(' ')).join('\n');
}

/**
 * Simple offline tokenizers for Tokenizer Studio tests (TOKEN-005).
 * word: whitespace/punctuation split; han and kana characters become single tokens.
 * char: one token per code point.
 * bigram: overlapping character bigrams for CJK runs, words elsewhere (what the BM25 index uses).
 */
export function tokenize(text: string, kind: 'word' | 'char' | 'bigram' = 'word', opts: { lowercase?: boolean } = {}): string[] {
  const n = normalizeText(text);
  const t = opts.lowercase === false ? n : n.toLowerCase();
  if (kind === 'char') return Array.from(t).filter((c) => c.trim());
  const out: string[] = [];
  const re = /[\p{L}\p{N}]+/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    const word = m[0];
    const chars = Array.from(word);
    let run: string[] = [];
    const flush = () => {
      if (!run.length) return;
      if (kind === 'bigram' && run.length > 1) for (let i = 0; i < run.length - 1; i++) out.push(run[i] + run[i + 1]);
      else out.push(...run);
      run = [];
    };
    let other = '';
    for (const c of chars) {
      const s = scriptOf(c);
      if (s === 'han' || s === 'kana') {
        if (other) { out.push(other); other = ''; }
        run.push(c);
      } else {
        flush();
        other += c;
      }
    }
    flush();
    if (other) out.push(other);
  }
  return out;
}
