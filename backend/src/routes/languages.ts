import path from 'path';
import fs from 'fs';
import { Router } from 'express';
import { z } from 'zod';
import { nowUtc, withTransaction } from '../db/pool';
import { Services } from '../services/context';
import { ah, badRequest, conflict, HttpError, notFound } from '../lib/errors';
import { all, exec, idOf, json, one, parseJson } from '../lib/sql';
import { audit } from '../lib/audit';
import { clientIp, requirePermission } from '../middleware/auth';
import { discard, receiveUpload, Uploaded } from '../lib/upload';
import { detectLanguage, normalizeText, scriptCounts, tokenize } from '../lib/lang';

const Forms = z.enum(['NFC', 'NFD', 'NFKC', 'NFKD']);
const NewLanguage = z.object({
  code: z.string().trim().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, 'BCP 47 code such as en, zh-CN, ko'),
  name: z.string().trim().min(1).max(96), native_name: z.string().trim().min(1).max(96), script: z.string().trim().min(1).max(32),
});
const UpdateLanguage = z.object({ is_enabled: z.boolean().optional(), name: z.string().max(96).optional(), native_name: z.string().max(96).optional(),
  config: z.record(z.unknown()).optional() }).strict();
const TokCfg = z.object({ base: z.enum(['word', 'char', 'bigram']).default('word'), normalize: Forms.default('NFKC'), lowercase: z.boolean().default(true),
  max_length: z.number().int().min(1).max(100000).optional(), stopwords: z.array(z.string().max(64)).max(5000).optional() });
const NewTokenizer = z.object({ name: z.string().trim().min(1).max(191), description: z.string().max(5000).optional(), config: TokCfg, languages: z.array(z.string()).max(50).optional() });
const RESOURCE_KINDS = ['dictionary', 'stopwords', 'glossary', 'abbreviations', 'normalization_rules', 'segmentation', 'other'];

/** A tokenizer definition applied in-process (TOKEN-005 test bench). */
function applyTokenizer(cfg: z.infer<typeof TokCfg>, text: string) {
  let toks = tokenize(text.normalize(cfg.normalize), cfg.base, { lowercase: cfg.lowercase });
  if (cfg.stopwords && cfg.stopwords.length) { const sw = new Set(cfg.stopwords.map((w) => w.toLowerCase())); toks = toks.filter((x) => !sw.has(x.toLowerCase())); }
  const truncated = cfg.max_length !== undefined && toks.length > cfg.max_length;
  if (truncated) toks = toks.slice(0, cfg.max_length);
  return { tokens: toks, count: toks.length, truncated, unique: new Set(toks).size };
}

export function languagesRouter(s: Services): Router {
  const r = Router();
  const { db } = s;
  const manage = requirePermission('languages.manage');

  // ------------------------------------------------------------------ registry (MLR-001, MLR-008)
  r.get('/languages', ah(async (_req, res) => {
    const rows = await all<any>(db,
      `SELECT l.*,
              (SELECT COUNT(DISTINCT dl.dataset_version_id) FROM dataset_languages dl WHERE dl.language_code = l.code) AS dataset_versions,
              (SELECT COUNT(DISTINCT ml.model_version_id) FROM model_languages ml WHERE ml.language_code = l.code) AS model_versions,
              (SELECT COUNT(*) FROM language_resources lr WHERE lr.language_id = l.id) AS resources
         FROM languages l ORDER BY l.id`);
    res.json({ languages: rows.map((l) => ({ ...l, is_enabled: !!l.is_enabled, config: parseJson(l.config_json, null), config_json: undefined,
      dataset_versions: Number(l.dataset_versions), model_versions: Number(l.model_versions), resources: Number(l.resources) })) });
  }));

  r.post('/languages', manage, ah(async (req, res) => {
    const b = NewLanguage.parse(req.body);
    if (await one(db, 'SELECT id FROM languages WHERE code = ?', [b.code])) throw conflict('Language already registered');
    const ins = await exec(db, 'INSERT INTO languages (code, name, native_name, script, is_enabled, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
      [b.code, b.name, b.native_name, b.script, nowUtc(), nowUtc()]);
    await audit(db, { userId: req.user!.userId, action: 'language.create', entityType: 'language', entityId: ins.insertId, details: b, ip: clientIp(req) });
    res.status(201).json({ id: ins.insertId });
  }));

  r.patch('/languages/:code', manage, ah(async (req, res) => {
    const b = UpdateLanguage.parse(req.body);
    const l = await one<any>(db, 'SELECT id FROM languages WHERE code = ?', [req.params.code]);
    if (!l) throw notFound('Language');
    const sets: string[] = [];
    const args: unknown[] = [];
    if (b.is_enabled !== undefined) { sets.push('is_enabled = ?'); args.push(b.is_enabled ? 1 : 0); }
    if (b.name) { sets.push('name = ?'); args.push(b.name); }
    if (b.native_name) { sets.push('native_name = ?'); args.push(b.native_name); }
    if (b.config) { sets.push('config_json = ?'); args.push(json(b.config)); }
    if (sets.length) await exec(db, `UPDATE languages SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`, [...args, nowUtc(), l.id]);
    await audit(db, { userId: req.user!.userId, action: 'language.update', entityType: 'language', entityId: l.id, details: b, ip: clientIp(req) });
    res.json({ ok: true });
  }));

  // ------------------------------------------------------------------ text utilities (MLR-002..MLR-007)
  r.post('/languages/detect', ah(async (req, res) => {
    const b = z.object({ text: z.string().max(100000).optional(), texts: z.array(z.string().max(20000)).max(1000).optional() }).parse(req.body);
    if (b.texts) return res.json({ results: b.texts.map((t) => detectLanguage(t)) });
    if (b.text === undefined) throw badRequest('Give text or texts');
    res.json(detectLanguage(b.text));
  }));

  r.post('/languages/normalize', ah(async (req, res) => {
    const b = z.object({ text: z.string().max(100000), form: Forms.default('NFKC') }).parse(req.body);
    const out = normalizeText(b.text, b.form);
    res.json({ text: out, changed: out !== b.text, lengthBefore: Array.from(b.text).length, lengthAfter: Array.from(out).length });
  }));

  r.post('/languages/tokenize', ah(async (req, res) => {
    const b = z.object({ text: z.string().max(100000), kind: z.enum(['word', 'char', 'bigram']).default('word') }).parse(req.body);
    const tokens = tokenize(b.text, b.kind);
    res.json({ tokens, count: tokens.length, scripts: scriptCounts(b.text) });
  }));

  // ------------------------------------------------------------------ resources (MLR-009, MLR-010)
  r.get('/languages/:code/resources', ah(async (req, res) => {
    const l = await one<any>(db, 'SELECT id FROM languages WHERE code = ?', [req.params.code]);
    if (!l) throw notFound('Language');
    const rows = await all(db, 'SELECT lr.*, u.username FROM language_resources lr LEFT JOIN users u ON u.id = lr.created_by WHERE lr.language_id = ? ORDER BY lr.name, lr.version_no DESC', [l.id]);
    res.json({ resources: rows });
  }));

  r.post('/languages/:code/resources', manage, ah(async (req, res) => {
    const l = await one<any>(db, 'SELECT id, code FROM languages WHERE code = ?', [req.params.code]);
    if (!l) throw notFound('Language');
    const kind = String(req.query.kind || 'other');
    if (!RESOURCE_KINDS.includes(kind)) throw badRequest(`kind must be one of ${RESOURCE_KINDS.join(', ')}`);
    let up: Uploaded | null = null;
    try {
      up = await receiveUpload(req, s.storage, 512 * 1048576);
      const name = (typeof req.query.name === 'string' && req.query.name.trim() ? req.query.name.trim() : up.fileName).slice(0, 191);
      const u = up;
      const out = await withTransaction(db, async (tx) => {
        const max = await one<{ n: number | null }>(tx, 'SELECT MAX(version_no) AS n FROM language_resources WHERE language_id = ? AND name = ? FOR UPDATE', [l.id, name]);
        const versionNo = Number(max && max.n ? max.n : 0) + 1;
        const stored = await s.storage.adopt(u.tmpPath, `languages/${l.code}`, `${kind}-v${versionNo}-${u.fileName}`);
        const ins = await exec(tx, `INSERT INTO language_resources (language_id, kind, name, version_no, rel_path, size_bytes, sha256, notes, created_by, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [l.id, kind, name, versionNo, stored.relPath, stored.size, stored.sha256,
          typeof req.query.notes === 'string' ? req.query.notes.slice(0, 2000) : null, req.user!.userId, nowUtc()]);
        return { id: ins.insertId, versionNo };
      });
      up = null;
      await audit(db, { userId: req.user!.userId, action: 'language.resource_upload', entityType: 'language_resource', entityId: out.id, details: { language: l.code, kind, name }, ip: clientIp(req) });
      res.status(201).json(out);
    } finally {
      discard(up);
    }
  }));

  r.get('/languages/resources/:id/download', ah(async (req, res) => {
    const x = await one<any>(db, 'SELECT * FROM language_resources WHERE id = ?', [idOf(req.params.id)]);
    if (!x) throw notFound('Resource');
    const p = s.storage.abs(x.rel_path);
    if (!fs.existsSync(p)) throw new HttpError(410, 'file_missing', 'File missing from storage');
    res.download(p, path.basename(p));
  }));

  // ------------------------------------------------------------------ Tokenizer Studio (section 24)
  r.get('/tokenizers', ah(async (_req, res) => {
    const rows = await all<any>(db,
      `SELECT t.*, u.username, (SELECT MAX(v.version_no) FROM tokenizer_versions v WHERE v.tokenizer_id = t.id) AS latest_version
         FROM tokenizers t LEFT JOIN users u ON u.id = t.created_by ORDER BY t.name`);
    res.json({ tokenizers: rows });
  }));

  r.post('/tokenizers', manage, ah(async (req, res) => {
    const b = NewTokenizer.parse(req.body);
    if (await one(db, 'SELECT id FROM tokenizers WHERE name = ?', [b.name])) throw conflict('A tokenizer with this name exists');
    const id = await withTransaction(db, async (tx) => {
      const ins = await exec(tx, 'INSERT INTO tokenizers (name, kind, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)', [b.name, b.config.base, b.description || null, req.user!.userId, nowUtc()]);
      await exec(tx, 'INSERT INTO tokenizer_versions (tokenizer_id, version_no, config_json, languages_json, created_by, created_at) VALUES (?, 1, ?, ?, ?, ?)',
        [ins.insertId, json(b.config), json(b.languages || []), req.user!.userId, nowUtc()]);
      return ins.insertId;
    });
    res.status(201).json({ id, version: 1 });
  }));

  r.get('/tokenizers/:id', ah(async (req, res) => {
    const t = await one<any>(db, 'SELECT * FROM tokenizers WHERE id = ?', [idOf(req.params.id)]);
    if (!t) throw notFound('Tokenizer');
    const versions = await all<any>(db, 'SELECT v.*, u.username FROM tokenizer_versions v LEFT JOIN users u ON u.id = v.created_by WHERE v.tokenizer_id = ? ORDER BY v.version_no DESC', [t.id]);
    res.json({ tokenizer: t, versions: versions.map((v) => ({ ...v, config: parseJson(v.config_json, null), languages: parseJson(v.languages_json, []), config_json: undefined, languages_json: undefined })) });
  }));

  r.post('/tokenizers/:id/versions', manage, ah(async (req, res) => {
    const t = await one<any>(db, 'SELECT * FROM tokenizers WHERE id = ?', [idOf(req.params.id)]);
    if (!t) throw notFound('Tokenizer');
    const b = z.object({ config: TokCfg, languages: z.array(z.string()).max(50).optional() }).parse(req.body);
    const v = await withTransaction(db, async (tx) => {
      const max = await one<{ n: number }>(tx, 'SELECT MAX(version_no) AS n FROM tokenizer_versions WHERE tokenizer_id = ? FOR UPDATE', [t.id]);
      const no = Number(max ? max.n : 0) + 1;
      await exec(tx, 'INSERT INTO tokenizer_versions (tokenizer_id, version_no, config_json, languages_json, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [t.id, no, json(b.config), json(b.languages || []), req.user!.userId, nowUtc()]);
      return no;
    });
    res.status(201).json({ version: v });
  }));

  // Run one version over sample texts in every language and report token counts (TOKEN-005, TOKEN-006).
  r.post('/tokenizers/:id/test', ah(async (req, res) => {
    const b = z.object({ version: z.number().int().positive().optional(), texts: z.array(z.string().max(20000)).min(1).max(100) }).parse(req.body);
    const v = await one<any>(db, `SELECT * FROM tokenizer_versions WHERE tokenizer_id = ? ${b.version ? 'AND version_no = ?' : 'ORDER BY version_no DESC LIMIT 1'}`,
      b.version ? [idOf(req.params.id), b.version] : [idOf(req.params.id)]);
    if (!v) throw notFound('Tokenizer version');
    const cfg = TokCfg.parse(parseJson(v.config_json, {}));
    res.json({ version: v.version_no, results: b.texts.map((t) => ({ text: t, language: detectLanguage(t).language, ...applyTokenizer(cfg, t) })) });
  }));

  // ------------------------------------------------------------------ translation (section 23)
  // MARS ships no translation weights. Translation runs through a deployed local model that the
  // administrator imported (e.g. an ONNX MarianMT/NLLB export); this endpoint forwards to it.
  r.get('/translation/status', ah(async (_req, res) => {
    const deps = await all<any>(db,
      `SELECT d.id, d.name, d.status, m.name AS model, m.task FROM deployments d JOIN model_versions v ON v.id = d.model_version_id JOIN ai_models m ON m.id = v.model_id
        WHERE m.task IN ('translation', 'seq2seq') AND d.status = 'running'`);
    res.json({ available: deps.length > 0, deployments: deps,
      note: deps.length ? null : 'No translation model is deployed. Import a local translation model (task "translation"), approve and deploy it, then use it here.' });
  }));

  r.post('/translation', requirePermission('onnx.run'), ah(async (req, res) => {
    const b = z.object({ deployment_id: z.number().int().positive().optional(), text: z.string().min(1).max(20000), source: z.string().max(16).optional(), target: z.string().min(2).max(16) }).parse(req.body);
    if (!b.deployment_id) throw new HttpError(501, 'no_translation_model', 'No translation model selected. See /translation/status.');
    const d = await one<any>(db, 'SELECT d.*, m.task FROM deployments d JOIN model_versions v ON v.id = d.model_version_id JOIN ai_models m ON m.id = v.model_id WHERE d.id = ?', [b.deployment_id]);
    if (!d) throw notFound('Deployment');
    if (!['translation', 'seq2seq'].includes(d.task)) throw badRequest('That deployment is not a translation model');
    const source = b.source || detectLanguage(b.text).language;
    const out = await s.deployments.predict(d.id, { text: [b.text], source_lang: [source], target_lang: [b.target] });
    res.json({ source, target: b.target, output: out });
  }));

  return r;
}
