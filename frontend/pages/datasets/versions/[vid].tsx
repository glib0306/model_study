import React, { useState } from 'react';
import { useRouter } from 'next/router';
import { Alert, Box, Button, Chip, Grid, IconButton, MenuItem, Stack, Tab, Tabs, TextField, Typography } from '@mui/material';
import Delete from '@mui/icons-material/Delete';
import { A, api, DataTable, ErrorBox, fmtBytes, fmtDate, fmtNum, JobProgress, Json, KeyValues, PageHeader, Section, StatusChip, useAction, useApi } from '../../../components/kit';
import { useTx } from '../../../lib/ui-text';
import { useSession } from '../../../lib/session';

const STEP_OPS = ['normalize_unicode', 'strip_whitespace', 'lowercase', 'remove_html', 'mask_pii', 'drop_missing', 'drop_empty_text', 'drop_duplicates',
  'detect_language', 'filter_language', 'map_labels', 'rename_columns', 'drop_columns', 'sample'];

/** Parse the free-text argument of a step into its JSON fields. */
function stepFrom(op: string, arg: string): any {
  const list = () => arg.split(',').map((x) => x.trim()).filter(Boolean);
  const pairs = () => Object.fromEntries(list().map((p) => p.split('=').map((x) => x.trim())));
  switch (op) {
    case 'normalize_unicode': return { op, form: arg || 'NFKC' };
    case 'filter_language': return { op, languages: list() };
    case 'map_labels': { const [column, rest] = arg.split(':'); return { op, column: (column || '').trim(), mapping: Object.fromEntries((rest || '').split(',').filter(Boolean).map((p) => p.split('=').map((x) => x.trim()))) }; }
    case 'rename_columns': return { op, mapping: pairs() };
    case 'drop_columns': return { op, columns: list() };
    case 'sample': return { op, n: Number(arg) || 1000, seed: 0 };
    case 'detect_language': return { op, target: arg || 'language' };
    default: return arg ? { op, columns: list() } : { op };
  }
}
const ARG_HINT: Record<string, string> = {
  normalize_unicode: 'NFKC', filter_language: 'en, ko', map_labels: 'label: pos=positive, neg=negative', rename_columns: 'old=new, a=b',
  drop_columns: 'col1, col2', sample: '1000', detect_language: 'language',
};

export default function DatasetVersion() {
  const tx = useTx();
  const { can } = useSession();
  const router = useRouter();
  const vid = router.query.vid as string | undefined;
  const { data, error, reload } = useApi<any>(vid ? `/datasets/versions/${vid}` : null);
  const [tab, setTab] = useState(0);
  const [offset, setOffset] = useState(0);
  const [role, setRole] = useState('main');
  const rows = useApi<any>(vid && tab === 1 ? `/datasets/versions/${vid}/rows?offset=${offset}&limit=25&role=${role}` : null);
  const act = useAction();
  const [jobId, setJobId] = useState<number | null>(null);
  const [steps, setSteps] = useState<any[]>([]);
  const [op, setOp] = useState('normalize_unicode');
  const [arg, setArg] = useState('');
  const [cols, setCols] = useState<{ text_column?: string; label_column?: string; language_column?: string }>({});
  const [split, setSplit] = useState({ method: 'stratified', train: 0.8, validation: 0.1, test: 0.1, seed: 42, group_column: '', time_column: '' });

  if (!data) return <ErrorBox error={error} />;
  const v = data.version;
  const stats = v.stats || {};
  const report = data.qualityReport ? data.qualityReport.report : null;
  const ready = v.status === 'ready';

  return (
    <Stack spacing={2}>
      <PageHeader title={`${data.dataset.name} v${v.versionNo}`} subtitle={<Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}><StatusChip status={v.status} /><Chip size="small" label={tx(v.operation)} /><A href={`/datasets/${v.datasetId}`}>{tx('All versions')}</A></Box>}>
        {ready && data.files.length > 0 && <Button href={`/api/v1/datasets/versions/${v.id}/download`}>{tx('Download')}</Button>}
        {ready && can('training.run') && data.files.some((f: any) => f.role === 'train') && <Button variant="contained" href={`/training?dataset=${v.id}`}>{tx('Train on this')}</Button>}
      </PageHeader>
      {act.view}
      {v.status === 'failed' && <Alert severity="error" sx={{ whiteSpace: 'pre-wrap' }}>{v.notes}</Alert>}
      <JobProgress jobId={jobId} onDone={(j) => { reload(); if (j.status === 'succeeded') setJobId(null); }} />
      <Tabs value={tab} onChange={(_e, x) => setTab(x)} variant="scrollable">
        <Tab label={tx('Overview')} /><Tab label={tx('Preview')} disabled={!ready} /><Tab label={tx('Clean / transform')} disabled={!ready || !can('datasets.manage')} />
        <Tab label={tx('Split')} disabled={!ready || !can('datasets.manage')} /><Tab label={tx('Quality report')} />
      </Tabs>

      {tab === 0 && (
        <Grid container spacing={2}>
          <Grid item xs={12} md={6}>
            <Section title={tx('Version')}>
              <KeyValues items={[
                [tx('Rows'), v.rowCount], [tx('Format'), v.format], [tx('Size'), fmtBytes(v.sizeBytes)], ['SHA-256', <code key="s">{v.sha256}</code>],
                [tx('Text column'), v.textColumn], [tx('Label column'), v.labelColumn], [tx('Language column'), v.languageColumn],
                [tx('Parent'), v.parentVersionId && <A href={`/datasets/versions/${v.parentVersionId}`}>#{v.parentVersionId}</A>], [tx('Created'), `${fmtDate(v.createdAt)} ${v.createdBy || ''}`],
                [tx('Duplicate rows'), stats.duplicate_rows], [tx('Duplicate texts'), stats.text && stats.text.duplicate_texts],
                [tx('Empty texts'), stats.text && stats.text.empty], [tx('Mixed-language rows'), stats.text && stats.text.mixed_language_rows],
              ]} />
              {Array.isArray(stats.issues) && stats.issues.length > 0 && <Alert severity="warning" sx={{ mt: 1 }}>{stats.issues.join(' · ')}</Alert>}
              {v.operationDetails && <Box sx={{ mt: 1 }}><Typography variant="caption" color="text.secondary">{tx('Operation details')}</Typography><Json value={v.operationDetails} max={200} /></Box>}
            </Section>
          </Grid>
          <Grid item xs={12} md={3}>
            <Section title={tx('Languages')}>
              <DataTable rows={data.languages} rowKey={(r) => r.language_code} cols={[{ key: 'language_code', label: tx('Language') }, { key: 'row_count', label: tx('Rows'), align: 'right' },
                { key: 'pct', label: '%', align: 'right', render: (r) => (v.rowCount ? ((100 * r.row_count) / v.rowCount).toFixed(1) : '') }]} />
            </Section>
          </Grid>
          <Grid item xs={12} md={3}>
            <Section title={tx('Labels')}>
              <DataTable rows={data.labels} rowKey={(r) => r.label} cols={[{ key: 'label', label: tx('Label') }, { key: 'row_count', label: tx('Rows'), align: 'right' }]} />
            </Section>
          </Grid>
          <Grid item xs={12}>
            <Section title={tx('Files')}>
              <DataTable rows={data.files} cols={[{ key: 'role', label: tx('Role') }, { key: 'rel_path', label: tx('Path') }, { key: 'row_count', label: tx('Rows'), align: 'right' },
                { key: 'size_bytes', label: tx('Size'), align: 'right', render: (f) => fmtBytes(f.size_bytes) },
                { key: 'dl', label: '', render: (f) => (['train', 'validation', 'test'].includes(f.role) ? <Button size="small" href={`/api/v1/datasets/versions/${v.id}/download?role=${f.role}`}>{tx('Download')}</Button> : null) }]} />
            </Section>
          </Grid>
          {stats.split && (
            <Grid item xs={12}>
              <Section title={tx('Split')}>
                {Object.values(stats.split.leakage || {}).some((n: any) => Number(n) > 0) && <Alert severity="warning" sx={{ mb: 1 }}>{tx('Some texts appear in more than one partition. Drop duplicates and split again to avoid leakage.')}</Alert>}
                <Json value={stats.split} max={240} />
              </Section>
            </Grid>
          )}
          {(data.children.length > 0 || data.trainingRuns.length > 0) && (
            <Grid item xs={12}>
              <Section title={tx('Used by')}>
                <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                  {data.children.map((c: any) => <Chip key={`c${c.id}`} component="a" clickable href={`/datasets/versions/${c.id}`} label={`v${c.version_no} ${tx(c.operation)}`} />)}
                  {data.trainingRuns.map((r: any) => <Chip key={`r${r.id}`} component="a" clickable color="primary" variant="outlined" href={`/training/runs/${r.id}`} label={`${tx('Run')} #${r.id} ${tx(r.status)}`} />)}
                </Box>
              </Section>
            </Grid>
          )}
        </Grid>
      )}

      {tab === 1 && (
        <Section title={tx('Preview')} actions={<>
          <TextField select size="small" value={role} onChange={(e) => { setRole(e.target.value); setOffset(0); }} sx={{ width: 140 }} label={tx('File')}>
            {['main', ...data.files.map((f: any) => f.role).filter((r: string) => ['train', 'validation', 'test'].includes(r))].map((r: string) => <MenuItem key={r} value={r}>{r}</MenuItem>)}
          </TextField>
          <Button size="small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 25))}>{tx('Previous')}</Button>
          <Button size="small" disabled={!rows.data || offset + 25 >= rows.data.total} onClick={() => setOffset(offset + 25)}>{tx('Next')}</Button>
        </>}>
          <ErrorBox error={rows.error} />
          {rows.loading && <Typography variant="body2">{tx('Loading...')}</Typography>}
          {rows.data && rows.data.rows && (
            <>
              <Typography variant="caption" color="text.secondary">{offset + 1}-{Math.min(offset + 25, rows.data.total)} / {rows.data.total}</Typography>
              <DataTable rows={rows.data.rows} rowKey={(_r, i) => offset + i} cols={rows.data.columns.map((c: string) => ({ key: c, label: c, render: (r: any) => fmtNum(r[c]) }))} />
            </>
          )}
        </Section>
      )}

      {tab === 2 && (
        <Section title={tx('Clean / transform')}>
          <Stack spacing={2}>
            <Typography variant="body2" color="text.secondary">{tx('Steps run in order and produce a new version. Text steps apply to the text column unless you list columns.')}</Typography>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
              <TextField select size="small" label={tx('Step')} value={op} onChange={(e) => { setOp(e.target.value); setArg(''); }} sx={{ minWidth: 200 }}>
                {STEP_OPS.map((o) => <MenuItem key={o} value={o}>{tx(o)}</MenuItem>)}
              </TextField>
              <TextField size="small" label={tx('Argument')} placeholder={ARG_HINT[op] || tx('columns (optional)')} value={arg} onChange={(e) => setArg(e.target.value)} sx={{ minWidth: 280 }} />
              <Button onClick={() => setSteps([...steps, stepFrom(op, arg)])}>{tx('Add step')}</Button>
            </Box>
            {steps.map((s, i) => (
              <Box key={i} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>{i + 1}. {JSON.stringify(s)}</Typography>
                <IconButton size="small" aria-label={tx('Remove')} onClick={() => setSteps(steps.filter((_x, j) => j !== i))}><Delete fontSize="small" /></IconButton>
              </Box>
            ))}
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              {(['text_column', 'label_column', 'language_column'] as const).map((k) => (
                <TextField key={k} size="small" label={tx(k)} placeholder={(v as any)[k.replace(/_(\w)/g, (_m: string, c: string) => c.toUpperCase())] || ''} value={cols[k] ?? ''} onChange={(e) => setCols({ ...cols, [k]: e.target.value })} />
              ))}
            </Box>
            <Box><Button variant="contained" disabled={!steps.length || act.busy} onClick={() => act.run(async () => {
              const body: any = { steps };
              for (const [k, val] of Object.entries(cols)) if (val !== undefined && val !== '') body[k] = val;
              const r = await api<{ jobId: number; versionId: number }>(`/datasets/versions/${v.id}/transform`, { method: 'POST', body });
              setJobId(r.jobId); setSteps([]);
              router.push(`/datasets/versions/${r.versionId}`);
            })}>{tx('Create new version')}</Button></Box>
          </Stack>
        </Section>
      )}

      {tab === 3 && (
        <Section title={tx('Split')}>
          <Stack spacing={2}>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              <TextField select size="small" label={tx('Method')} value={split.method} onChange={(e) => setSplit({ ...split, method: e.target.value })} sx={{ minWidth: 200 }}>
                {['random', 'stratified', 'language_balanced', 'group', 'time'].map((m) => <MenuItem key={m} value={m}>{tx(m)}</MenuItem>)}
              </TextField>
              {(['train', 'validation', 'test'] as const).map((k) => <TextField key={k} size="small" type="number" inputProps={{ step: 0.05 }} label={tx(k)} value={split[k]} onChange={(e) => setSplit({ ...split, [k]: Number(e.target.value) })} sx={{ width: 110 }} />)}
              <TextField size="small" type="number" label={tx('Seed')} value={split.seed} onChange={(e) => setSplit({ ...split, seed: Number(e.target.value) })} sx={{ width: 110 }} />
              {split.method === 'group' && <TextField size="small" label={tx('Group column')} value={split.group_column} onChange={(e) => setSplit({ ...split, group_column: e.target.value })} />}
              {split.method === 'time' && <TextField size="small" label={tx('Time column')} value={split.time_column} onChange={(e) => setSplit({ ...split, time_column: e.target.value })} />}
            </Box>
            <Typography variant="body2" color="text.secondary">{tx('The same seed and method always give the same split. Duplicated texts across partitions are reported as leakage.')}</Typography>
            <Box><Button variant="contained" disabled={act.busy} onClick={() => act.run(async () => {
              const body: any = { method: split.method, seed: split.seed, ratios: { train: split.train, validation: split.validation, test: split.test } };
              if (split.group_column) body.group_column = split.group_column;
              if (split.time_column) body.time_column = split.time_column;
              const r = await api<{ jobId: number; versionId: number }>(`/datasets/versions/${v.id}/split`, { method: 'POST', body });
              setJobId(r.jobId);
              router.push(`/datasets/versions/${r.versionId}`);
            })}>{tx('Create split version')}</Button></Box>
          </Stack>
        </Section>
      )}

      {tab === 4 && <Section title={tx('Quality report')}>{report ? <Json value={report} max={600} /> : <Typography variant="body2">{tx('No report yet')}</Typography>}</Section>}
    </Stack>
  );
}
