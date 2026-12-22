import React from 'react';
import { useRouter } from 'next/router';
import { Alert, Box, Grid, Paper, Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { A, DataTable, ErrorBox, fmtDate, fmtNum, KeyValues, PageHeader, Section, StatusChip, useApi, useInterval } from '../../components/kit';
import { useTx } from '../../lib/ui-text';

function Confusion({ cm }: { cm: { labels: string[]; matrix: number[][] } }) {
  const max = Math.max(1, ...cm.matrix.flat());
  return (
    <Table size="small" aria-label="confusion matrix">
      <TableHead><TableRow><TableCell>true \ predicted</TableCell>{cm.labels.map((l) => <TableCell key={l} align="center">{l}</TableCell>)}</TableRow></TableHead>
      <TableBody>
        {cm.matrix.map((row, i) => (
          <TableRow key={cm.labels[i]}>
            <TableCell>{cm.labels[i]}</TableCell>
            {row.map((v, j) => {
              // Sequential single hue (blue ramp), light to dark by count.
              const a = v / max;
              return <TableCell key={j} align="center" sx={{ bgcolor: `rgba(37,125,224,${(0.08 + 0.72 * a).toFixed(2)})`, color: a > 0.55 ? '#ffffff' : '#191919', fontWeight: i === j ? 700 : 400 }}>{v}</TableCell>;
            })}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export default function EvaluationDetail() {
  const tx = useTx();
  const router = useRouter();
  const id = router.query.id as string | undefined;
  const { data, error, reload } = useApi<any>(id ? `/evaluations/${id}` : null);
  useInterval(reload, data && ['queued', 'running'].includes(data.evaluation.status) ? 2000 : null);
  if (!data) return <ErrorBox error={error} />;
  const e = data.evaluation;
  const res = e.results || {};
  const cand = res.candidate;
  const base = res.baseline;
  const cmp = e.regression;
  const langs: string[] = cand ? Object.keys(cand.per_language || {}).sort() : [];
  const key = cand && cand.task === 'regression' ? 'rmse' : 'f1_macro';

  return (
    <Stack spacing={2}>
      <PageHeader title={`${tx('Evaluation')} #${e.id}`} subtitle={<Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}><StatusChip status={e.status} /><A href={`/models/versions/${e.modelVersionId}`}>{e.modelName}</A></Box>} />
      {e.status === 'failed' && <ErrorBox error={res.error || tx('Evaluation failed')} />}
      {cmp && (cmp.passed ? <Alert severity="success">{tx('No regression against the baseline (threshold {t}).', { t: cmp.threshold })}</Alert>
        : <Alert severity="error">{tx('Regression against the baseline')}: {cmp.regressions.map((r: any) => `${r.scope} ${r.metric} ${fmtNum(r.delta)}`).join('; ')}</Alert>)}
      <Grid container spacing={2}>
        <Grid item xs={12} md={4}>
          <Section title={tx('Setup')}>
            <KeyValues items={[[tx('Dataset version'), <A key="d" href={`/datasets/versions/${e.datasetVersionId}`}>#{e.datasetVersionId}</A>], [tx('Split'), tx(e.split)],
              [tx('Baseline'), e.baselineVersionId && <A href={`/models/versions/${e.baselineVersionId}`}>#{e.baselineVersionId}</A>], [tx('Rows'), res.rows],
              [tx('Created'), `${fmtDate(e.createdAt)} ${e.createdBy || ''}`], [tx('Finished'), fmtDate(e.finishedAt)]]} />
          </Section>
        </Grid>
        <Grid item xs={12} md={8}>
          {cand && (
            <Section title={tx('Overall')}>
              <Table size="small">
                <TableHead><TableRow><TableCell>{tx('Metric')}</TableCell><TableCell align="right">{tx('Candidate')}</TableCell>{base && <TableCell align="right">{tx('Baseline')}</TableCell>}{base && <TableCell align="right">{tx('Change')}</TableCell>}</TableRow></TableHead>
                <TableBody>
                  {Object.keys(cand.overall).filter((k) => typeof cand.overall[k] === 'number').map((k) => {
                    const d = base && typeof base.overall[k] === 'number' ? cand.overall[k] - base.overall[k] : null;
                    return <TableRow key={k}><TableCell>{k}</TableCell><TableCell align="right">{fmtNum(cand.overall[k])}</TableCell>
                      {base && <TableCell align="right">{fmtNum(base.overall[k])}</TableCell>}{base && <TableCell align="right">{d === null ? '' : `${d >= 0 ? '+' : ''}${fmtNum(d)}`}</TableCell>}</TableRow>;
                  })}
                </TableBody>
              </Table>
            </Section>
          )}
        </Grid>
      </Grid>
      {cand && langs.length > 0 && (
        <Section title={tx('Per language')}>
          <DataTable rows={langs.map((l) => ({ lang: l, ...cand.per_language[l], base: base && base.per_language[l] ? base.per_language[l][key] : null, delta: cmp && cmp.per_language_delta ? cmp.per_language_delta[l] : null }))}
            rowKey={(r) => r.lang} cols={[
              { key: 'lang', label: tx('Language') }, { key: 'support', label: 'n', align: 'right' },
              ...(key === 'rmse' ? [{ key: 'rmse', label: 'RMSE', align: 'right' as const }, { key: 'mae', label: 'MAE', align: 'right' as const }]
                : [{ key: 'accuracy', label: tx('accuracy'), align: 'right' as const }, { key: 'f1_macro', label: 'macro F1', align: 'right' as const }]),
              ...(base ? [{ key: 'base', label: `${tx('Baseline')} ${key}`, align: 'right' as const }, { key: 'delta', label: tx('Change'), align: 'right' as const,
                render: (r: any) => (r.delta === null || r.delta === undefined ? '' : <span style={{ fontWeight: cmp.regressions.some((x: any) => x.scope === `language:${r.lang}`) ? 700 : 400 }}>{r.delta >= 0 ? '+' : ''}{fmtNum(r.delta)}</span>) }] : []),
            ]} />
        </Section>
      )}
      {cand && cand.overall.confusion_matrix && (
        <Grid container spacing={2}>
          <Grid item xs={12} md={6}><Section title={tx('Confusion matrix')}><Confusion cm={cand.overall.confusion_matrix} /></Section></Grid>
          <Grid item xs={12} md={6}>
            <Section title={tx('Per class')}>
              <DataTable rows={Object.entries(cand.overall.per_class || {}).map(([label, m]: any) => ({ label, ...m }))} rowKey={(r) => r.label} cols={[
                { key: 'label', label: tx('Label') }, { key: 'precision', label: 'precision', align: 'right' }, { key: 'recall', label: 'recall', align: 'right' }, { key: 'f1', label: 'F1', align: 'right' }, { key: 'support', label: 'n', align: 'right' }]} />
            </Section>
          </Grid>
        </Grid>
      )}
      {cand && cand.sample_errors && cand.sample_errors.length > 0 && (
        <Section title={tx('Sample errors')}>
          <Paper variant="outlined">
            <DataTable rows={cand.sample_errors} rowKey={(_r, i) => i} cols={[{ key: 'text', label: tx('Text'), render: (r: any) => <Typography variant="body2">{String(r.text ?? '')}</Typography> },
              { key: 'index', label: '#' }, { key: 'expected', label: tx('True') }, { key: 'predicted', label: tx('Predicted') }]} />
          </Paper>
        </Section>
      )}
    </Stack>
  );
}
