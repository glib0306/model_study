import React, { useMemo } from 'react';
import { useRouter } from 'next/router';
import { Box, Button, Grid, LinearProgress, Stack, Typography } from '@mui/material';
import { A, api, DataTable, ErrorBox, fmtBytes, fmtDate, fmtNum, Json, KeyValues, PageHeader, Section, StatusChip, useAction, useApi, useInterval } from '../../../components/kit';
import LineChart, { Series } from '../../../components/LineChart';
import { useTx } from '../../../lib/ui-text';
import { useSession } from '../../../lib/session';

export default function RunDetail() {
  const tx = useTx();
  const { can } = useSession();
  const router = useRouter();
  const id = router.query.id as string | undefined;
  const { data, error, reload } = useApi<any>(id ? `/training/runs/${id}` : null);
  const active = data && ['queued', 'running', 'pausing'].includes(data.run.status);
  useInterval(reload, active ? 2000 : null);
  const act = useAction();

  // One chart per metric name, one line per split.
  const charts = useMemo(() => {
    if (!data) return [];
    const byName = new Map<string, Map<string, Series>>();
    for (const m of data.metrics) {
      const g = byName.get(m.name) || new Map<string, Series>();
      const s: Series = g.get(m.split) || { name: m.split, points: [] };
      s.points.push({ x: m.step, y: m.value });
      g.set(m.split, s);
      byName.set(m.name, g);
    }
    return Array.from(byName.entries()).map(([name, g]) => ({ name, series: Array.from(g.values()) }));
  }, [data]);

  if (!data) return <ErrorBox error={error} />;
  const r = data.run;
  const ev = r.metrics && r.metrics.evaluation;
  const call = (action: string) => act.run(async () => { const x = await api<any>(`/training/runs/${r.id}/${action}`, { method: 'POST', body: {} }); reload(); if (x.runId) router.push(`/training/runs/${x.runId}`); });

  return (
    <Stack spacing={2}>
      <PageHeader title={`${tx('Run')} #${r.id} · ${r.experimentName}`} subtitle={<Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}><StatusChip status={r.status} /><Typography variant="body2">{tx(r.mode)}</Typography></Box>}>
        {can('training.run') && ['queued', 'running'].includes(r.status) && <Button onClick={() => call('pause')}>{tx('Pause')}</Button>}
        {can('training.run') && ['paused', 'failed'].includes(r.status) && data.checkpoints.length > 0 && <Button variant="contained" onClick={() => call('resume')}>{tx('Resume')}</Button>}
        {can('training.run') && ['queued', 'running', 'paused', 'pausing'].includes(r.status) && <Button color="error" onClick={() => call('cancel')}>{tx('Cancel')}</Button>}
        {can('training.run') && <Button onClick={() => call('duplicate')}>{tx('Run again (same seed)')}</Button>}
      </PageHeader>
      {act.view}
      {active && <Box><LinearProgress variant={r.progress ? 'determinate' : 'indeterminate'} value={(r.progress || 0) * 100} aria-label="progress" /><Typography variant="caption">{r.message}</Typography></Box>}
      {r.metrics && r.metrics.error && <ErrorBox error={r.metrics.error} />}
      <Grid container spacing={2}>
        {charts.map((c) => (
          <Grid item xs={12} md={6} key={c.name}>
            <Section title={c.name}><LineChart title={`${c.name} ${tx('by epoch')}`} series={c.series} xLabel={tx('epoch')} formatX={(x) => String(x)} /></Section>
          </Grid>
        ))}
        {!charts.length && <Grid item xs={12}><Typography variant="body2" color="text.secondary">{tx('Metrics appear here as training reports them.')}</Typography></Grid>}
      </Grid>
      <Grid container spacing={2}>
        <Grid item xs={12} md={6}>
          <Section title={tx('Run')}>
            <KeyValues items={[
              [tx('Dataset version'), <A key="d" href={`/datasets/versions/${r.datasetVersionId}`}>#{r.datasetVersionId}</A>],
              [tx('Base model version'), r.baseModelVersionId && <A href={`/models/versions/${r.baseModelVersionId}`}>#{r.baseModelVersionId}</A>],
              [tx('Result'), r.resultModelVersionId && <A href={`/models/versions/${r.resultModelVersionId}`}>#{r.resultModelVersionId}</A>],
              ['ONNX', r.metrics && r.metrics.onnx && (r.metrics.onnx.ok ? `${tx('exported')}, ${tx('agreement')} ${fmtNum(r.metrics.onnx.agreement)}` : `${tx('not exported')}: ${r.metrics.onnx.error || ''}`)],
              [tx('Seed'), r.seed], [tx('Job'), r.jobId && <A href={`/jobs?id=${r.jobId}`}>#{r.jobId}</A>],
              [tx('Created'), `${fmtDate(r.createdAt)} ${r.createdBy || ''}`], [tx('Finished'), fmtDate(r.finishedAt)],
            ]} />
            {ev && ev.test && <Box sx={{ mt: 1 }}><Typography variant="subtitle2">{tx('Test split')}</Typography>
              <DataTable rows={Object.entries(ev.test.per_language || {}).map(([lang, m]: any) => ({ lang, ...m }))} rowKey={(x) => x.lang} cols={[
                { key: 'lang', label: tx('Language') }, { key: 'support', label: 'n', align: 'right' }, { key: 'accuracy', label: tx('accuracy'), align: 'right' }, { key: 'f1_macro', label: 'macro F1', align: 'right' }]} />
              <Typography variant="body2" sx={{ mt: 1 }}>{tx('Overall')}: accuracy {fmtNum(ev.test.overall.accuracy)} · macro F1 {fmtNum(ev.test.overall.f1_macro)}</Typography>
            </Box>}
          </Section>
        </Grid>
        <Grid item xs={12} md={6}>
          <Section title={tx('Configuration')}><Json value={r.config} max={260} /></Section>
          <Box sx={{ mt: 2 }}><Section title={tx('Environment')}><Json value={r.environment} max={160} /></Section></Box>
        </Grid>
      </Grid>
      <Section title={tx('Checkpoints')}>
        <DataTable rows={data.checkpoints} cols={[{ key: 'step', label: tx('epoch'), align: 'right' }, { key: 'rel_path', label: tx('Path') },
          { key: 'size_bytes', label: tx('Size'), align: 'right', render: (c) => fmtBytes(c.size_bytes) }, { key: 'created_at', label: tx('Time'), render: (c) => fmtDate(c.created_at) }]} />
      </Section>
    </Stack>
  );
}
