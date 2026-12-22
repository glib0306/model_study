import { Queryable } from '../db/pool';
import { all } from '../lib/sql';
import { tokenize } from '../lib/lang';

/**
 * Local retrieval index (KNOW-006, KNOW-007). BM25 over approved knowledge
 * chunks; Latin, Cyrillic and Hangul text is indexed by word, Han and Kana by
 * character bigrams. The index is rebuilt in memory after any change
 * (KNOW-012). This is lexical retrieval: a neural embedding model can be
 * plugged in later through the deployment manager without changing the API.
 */
interface Doc { chunkId: number; documentId: number; sourceId: number; title: string; source: string; version: number; language: string | null; text: string; chunkIndex: number; perm: string | null; terms: Map<string, number>; len: number }

let index: { docs: Doc[]; df: Map<string, number>; avgLen: number } | null = null;

export function invalidateKnowledgeIndex(): void {
  index = null;
}

async function build(db: Queryable) {
  const rows = await all<any>(db,
    `SELECT c.id, c.document_id, c.chunk_index, c.language_code, c.text, d.title, d.version_no, d.source_id, s.name AS source, s.required_permission
       FROM knowledge_chunks c JOIN knowledge_documents d ON d.id = c.document_id JOIN knowledge_sources s ON s.id = d.source_id
      WHERE d.status = 'approved'
        AND d.version_no = (SELECT MAX(d2.version_no) FROM knowledge_documents d2 WHERE d2.source_id = d.source_id AND d2.title = d.title AND d2.status = 'approved')`);
  const df = new Map<string, number>();
  const docs: Doc[] = rows.map((r) => {
    const toks = tokenize(r.text, 'bigram');
    const terms = new Map<string, number>();
    for (const t of toks) terms.set(t, (terms.get(t) || 0) + 1);
    for (const t of terms.keys()) df.set(t, (df.get(t) || 0) + 1);
    return { chunkId: r.id, documentId: r.document_id, sourceId: r.source_id, title: r.title, source: r.source, version: r.version_no, language: r.language_code,
      text: r.text, chunkIndex: r.chunk_index, perm: r.required_permission, terms, len: toks.length };
  });
  const avgLen = docs.length ? docs.reduce((s, d) => s + d.len, 0) / docs.length : 1;
  return { docs, df, avgLen };
}

export interface SearchHit { chunkId: number; documentId: number; title: string; source: string; version: number; language: string | null; chunkIndex: number; score: number; text: string }

export async function searchKnowledge(db: Queryable, query: string, perms: Set<string>, opts: { limit?: number; language?: string; sourceId?: number } = {}): Promise<{ hits: SearchHit[]; indexed: number }> {
  if (!index) index = await build(db);
  const { docs, df, avgLen } = index;
  const q = Array.from(new Set(tokenize(query, 'bigram')));
  const N = docs.length;
  const k1 = 1.2;
  const b = 0.75;
  const scored: SearchHit[] = [];
  for (const d of docs) {
    if (d.perm && !perms.has(d.perm)) continue; // KNOW-010
    if (opts.language && d.language !== opts.language) continue;
    if (opts.sourceId && d.sourceId !== opts.sourceId) continue;
    let score = 0;
    for (const t of q) {
      const tf = d.terms.get(t);
      if (!tf) continue;
      const n = df.get(t) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * d.len) / avgLen)));
    }
    if (score > 0) scored.push({ chunkId: d.chunkId, documentId: d.documentId, title: d.title, source: d.source, version: d.version, language: d.language, chunkIndex: d.chunkIndex, score, text: d.text });
  }
  scored.sort((a, c) => c.score - a.score);
  return { hits: scored.slice(0, opts.limit || 10), indexed: N };
}
