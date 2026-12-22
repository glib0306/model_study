import React from 'react';
import { useRouter } from 'next/router';
import { Alert, Box, Stack, Typography } from '@mui/material';
import { A, DataTable, ErrorBox, fmtDate, fmtNum, PageHeader, Section, StatusChip, useApi, useInterval } from '../../components/kit';
import { SERIES_COLORS } from '../../components/LineChart';
import { useTx } from '../../lib/ui-text';

interface DeploymentHealth {
  id: number; name: string; status: string; model_name: string; version_no: number; live: boolean;
  last24h: { requests: number; errors: number; p50: number | null; p95: number | null };
  lastDrift: { kind: string; score: number; threshold: number; created_at: string } | null;
  distribution: { labels: Record<string, number>; languages: Record<string, number> } | null;
}
interface ModelHealth {
  id: number; name: string; version_no: number; lifecycle: string; format: string; eval_id: number | null;
  metrics: Array<{ language_code: string | null; name: string; value: number }>;
}

/** Share of the last window's predictions per label: one series, so one hue and text labels beside each bar. */
function Shares({ counts, title }: { counts: Record<string, number>; title: string }) {
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((n, [, v]) => n + v, 0);
  if (!total) return null;
  const shown = entries.slice(0, 8);
  const other = entries.slice(8).reduce((n, [, v]) => n + v, 0);
  if (other) shown.push(['Other', other]);
  return (
    <Box sx={{ minWidth: 220 }} role="table" aria-label={title}>
      <Typography variant="caption" color="text.secondary">{title}</Typography>
      {shown.map(([k, v]) => (
        <Box key={k} role="row" title={`${k}: ${v} (${((v / total) * 100).toFixed(1)}%)`} sx={{ display: 'grid', gridTemplateColumns: '90px 1fr 48px', alignItems: 'center', gap: 1 }}>
          <Typography role="cell" variant="caption" noWrap>{k}</Typography>
          <Box sx={{ height: 8, bgcolor: 'grey.100', borderRadius: 1 }}>
            <Box sx={{ height: 8, width: `${(v / total) * 100}%`, bgcolor: SERIES_COLORS[0], borderRadius: 1 }} />
          </Box>
          <Typography role="cell" variant="caption" sx={{ textAlign: 'right' }}>{((v / total) * 100).toFixed(0)}%</Typography>
        </Box>
      ))}
    </Box>
  );
}

export default function ModelMonitoring() {
  const tx = useTx();
  const router = useRouter();
  const deps = useApi<{ deployments: DeploymentHealth[] }>('/monitoring/deployments');
  const models = useApi<{ models: ModelHealth[] }>('/monitoring/models');
  useInterval(deps.reload, 15000);
  const driftOnly = router.query.view === 'drift';
  const rows = deps.data ? deps.data.deployments.filter((d) => !driftOnly || d.lastDrift) : null;
  const metric = (m: ModelHealth, name: string) => {
    const x = m.metrics.find((v) => v.name === name && !v.language_code) || m.metrics.find((v) => v.name === name);
    return x ? fmtNum(Number(x.value), 3) : '';
  };

  return (
    <Stack spacing={2}>
      <PageHeader title={driftOnly ? tx('Drift Detection') : tx('Model Monitoring')}
        subtitle={tx('Latency, throughput and errors of running deployments over the last 24 hours, with prediction drift measured by the population stability index (PSI).')} />
      <Alert severity="info">{tx('Drift compares the latest minute of predictions with the deployment\'s earlier history. A warning is raised when PSI reaches the threshold in System Settings (drift.psiThreshold). At least 100 earlier and 30 recent predictions are needed.')}</Alert>
      <ErrorBox error={deps.error || models.error} />
      <Section title={tx('Deployments')}>
        <DataTable rows={rows} empty={driftOnly ? tx('No drift detected') : tx('No running deployments')} cols={[
          { key: 'name', label: tx('Deployment'), render: (d) => <A href={`/deployments/${d.id}`}>{d.name} #{d.id}</A> },
          { key: 'model', label: tx('Model'), render: (d) => `${d.model_name} v${d.version_no}` },
          { key: 'status', label: tx('Status'), render: (d) => <Box sx={{ display: 'flex', gap: 0.5 }}><StatusChip status={d.status} />{d.status === 'running' && !d.live && <StatusChip status="failed" />}</Box> },
          { key: 'requests', label: tx('Requests (24h)'), align: 'right', render: (d) => d.last24h.requests },
          { key: 'errors', label: tx('Error rate'), align: 'right', render: (d) => (d.last24h.requests ? `${((d.last24h.errors / d.last24h.requests) * 100).toFixed(1)}%` : '') },
          { key: 'p50', label: tx('p50 latency (ms)'), align: 'right', render: (d) => fmtNum(d.last24h.p50 == null ? null : Number(d.last24h.p50), 1) },
          { key: 'p95', label: tx('p95 latency (ms)'), align: 'right', render: (d) => fmtNum(d.last24h.p95 == null ? null : Number(d.last24h.p95), 1) },
          { key: 'drift', label: tx('Last drift'), render: (d) => (d.lastDrift
            ? <span title={fmtDate(d.lastDrift.created_at)}>{tx(d.lastDrift.kind)}: PSI {Number(d.lastDrift.score).toFixed(2)} (≥ {Number(d.lastDrift.threshold).toFixed(2)})</span>
            : tx('none')) },
          { key: 'dist', label: tx('Latest predictions'), render: (d) => (d.distribution ? <Shares counts={d.distribution.labels} title={tx('Share by label')} /> : '') },
        ]} />
      </Section>
      {!driftOnly && (
        <Section title={tx('Model health (latest evaluation)')}>
          <DataTable rows={models.data ? models.data.models : null} empty={tx('No approved models yet')} cols={[
            { key: 'name', label: tx('Model'), render: (m) => <A href={`/models/versions/${m.id}`}>{m.name} v{m.version_no}</A> },
            { key: 'lifecycle', label: tx('Lifecycle'), render: (m) => <StatusChip status={m.lifecycle} /> },
            { key: 'format', label: tx('Format') },
            { key: 'accuracy', label: tx('Accuracy'), align: 'right', render: (m) => metric(m, 'accuracy') },
            { key: 'f1', label: tx('Macro F1'), align: 'right', render: (m) => metric(m, 'f1_macro') },
            { key: 'rmse', label: 'RMSE', align: 'right', render: (m) => metric(m, 'rmse') },
            { key: 'eval', label: tx('Evaluation'), render: (m) => (m.eval_id ? <A href={`/evaluation/${m.eval_id}`}>#{m.eval_id}</A> : tx('not evaluated')) },
          ]} />
        </Section>
      )}
    </Stack>
  );
}
