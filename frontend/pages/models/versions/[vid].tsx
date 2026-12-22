import React, { useState } from 'react';
import { useRouter } from 'next/router';
import { Alert, Box, Button, Chip, Grid, MenuItem, Stack, TextField } from '@mui/material';
import { A, api, ConfirmDialog, DataTable, ErrorBox, fmtBytes, fmtDate, fmtNum, JobProgress, Json, KeyValues, PageHeader, Section, StatusChip, useAction, useApi } from '../../../components/kit';
import OnnxTools from '../../../components/OnnxTools';
import { useTx } from '../../../lib/ui-text';
import { useSession } from '../../../lib/session';

const MANUAL: Record<string, string[]> = {
  IMPORTED: ['VALIDATED', 'RETIRED'], VALIDATED: ['REGISTERED', 'RETIRED'], REGISTERED: ['RETIRED'], TRAINED: ['REGISTERED', 'RETIRED'],
  EVALUATED: ['REGISTERED', 'RETIRED'], APPROVED: ['RETIRED'], RETIRED: ['REGISTERED'],
};

export default function VersionInspector() {
  const tx = useTx();
  const { can } = useSession();
  const router = useRouter();
  const vid = router.query.vid as string | undefined;
  const { data, error, reload } = useApi<any>(vid ? `/models/versions/${vid}` : null);
  const act = useAction();
  const [approve, setApprove] = useState<'approved' | 'rejected' | null>(null);
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const [inspectJob, setInspectJob] = useState<number | null>(null);

  if (!data) return <ErrorBox error={error} />;
  const v = data.version;
  const warnings: string[] = (v.validation && v.validation.warnings) || [];
  const errors: string[] = (v.validation && v.validation.errors) || [];

  return (
    <Stack spacing={2}>
      <PageHeader title={`${data.model.name} v${v.versionNo}`} subtitle={<Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}><StatusChip status={v.lifecycle} /><Chip size="small" label={v.format} />
        <A href={`/models/${data.model.id}`}>{tx('All versions')}</A></Box>}>
        <Button href={`/api/v1/models/versions/${v.id}/download`}>{tx('Download')}</Button>
        {can('models.import') && <Button disabled={act.busy} onClick={() => act.run(async () => { const r = await api<{ jobId: number }>(`/models/versions/${v.id}/inspect`, { method: 'POST' }); setInspectJob(r.jobId); })}>{tx('Re-inspect')}</Button>}
        {can('models.approve') && <Button variant="contained" color="success" onClick={() => setApprove('approved')}>{tx('Approve')}</Button>}
        {can('models.approve') && <Button color="error" onClick={() => setApprove('rejected')}>{tx('Reject')}</Button>}
      </PageHeader>
      {act.view}
      <JobProgress jobId={inspectJob} onDone={reload} label={tx('Inspection')} />
      {errors.length > 0 && <Alert severity="error">{errors.join('\n')}</Alert>}
      {warnings.length > 0 && <Alert severity="warning">{warnings.join(' · ')}</Alert>}
      <Grid container spacing={2}>
        <Grid item xs={12} md={6}>
          <Section title={tx('Metadata')}>
            <KeyValues items={[
              ['ID', v.id], [tx('Source'), tx(v.source)], [tx('Framework'), `${v.framework || ''} ${v.frameworkVersion || ''}`], [tx('Architecture'), v.architecture],
              [tx('Size'), fmtBytes(v.sizeBytes)], ['SHA-256', <code key="s">{v.sha256}</code>], [tx('Inference ready'), v.inferenceReady ? tx('Yes') : tx('No')],
              [tx('Training'), v.trainingCapability], [tx('Languages'), data.languages.join(', ')], [tx('Parent version'), v.parentVersionId && <A href={`/models/versions/${v.parentVersionId}`}>#{v.parentVersionId}</A>],
              [tx('Created'), `${fmtDate(v.createdAt)} ${v.createdBy || ''}`], [tx('Notes'), v.notes],
            ]} />
          </Section>
        </Grid>
        <Grid item xs={12} md={6}>
          <Section title={tx('Inputs and outputs')}>
            <Json value={{ inputs: v.inputs, outputs: v.outputs }} max={260} />
          </Section>
          <Box sx={{ mt: 2 }}>
            <Section title={tx('Dependencies')}>
              <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>{data.dependencies.map((d: any) => <Chip key={d.name} size="small" variant="outlined" label={`${d.name} ${d.version}`} />)}</Box>
            </Section>
          </Box>
        </Grid>
      </Grid>
      {v.format === 'onnx' && <Section title={tx('ONNX Studio')}><OnnxTools versionId={v.id} inputs={v.inputs} onChanged={reload} /></Section>}
      <Section title={tx('Benchmarks')}>
        <DataTable rows={data.benchmarks} cols={[
          { key: 'created_at', label: tx('Time'), render: (b) => fmtDate(b.created_at) }, { key: 'provider', label: tx('Provider') }, { key: 'batch_size', label: tx('Batch'), align: 'right' },
          { key: 'latency_p50_ms', label: 'p50 ms', align: 'right', render: (b) => fmtNum(b.latency_p50_ms, 2) }, { key: 'latency_p95_ms', label: 'p95 ms', align: 'right', render: (b) => fmtNum(b.latency_p95_ms, 2) },
          { key: 'throughput_per_s', label: tx('Items/s'), align: 'right', render: (b) => fmtNum(b.throughput_per_s, 1) }, { key: 'peak_rss_mb', label: tx('Peak RAM MB'), align: 'right', render: (b) => fmtNum(b.peak_rss_mb, 0) },
        ]} />
      </Section>
      <Section title={tx('Evaluations')}>
        <DataTable rows={data.evaluations} cols={[
          { key: 'id', label: 'ID', render: (e) => <A href={`/evaluation/${e.id}`}>#{e.id}</A> }, { key: 'status', label: tx('Status'), render: (e) => <StatusChip status={e.status} /> },
          { key: 'dataset_version_id', label: tx('Dataset version'), render: (e) => <A href={`/datasets/versions/${e.dataset_version_id}`}>#{e.dataset_version_id}</A> }, { key: 'split', label: tx('Split') },
          { key: 'baseline_version_id', label: tx('Baseline'), render: (e) => (e.baseline_version_id ? `#${e.baseline_version_id}` : '') }, { key: 'created_at', label: tx('Created'), render: (e) => fmtDate(e.created_at) },
        ]} />
      </Section>
      <Grid container spacing={2}>
        <Grid item xs={12} md={6}>
          <Section title={tx('Lineage')} actions={<Button size="small" href={`/registry?lineage=${v.id}`}>{tx('Full graph')}</Button>}>
            <DataTable rows={[...data.lineage.parents.map((p: any) => ({ ...p, dir: 'parent', other: p.parent_version_id })), ...data.lineage.children.map((c: any) => ({ ...c, dir: 'child', other: c.child_version_id }))]}
              rowKey={(r, i) => `${r.dir}-${i}`} cols={[
                { key: 'dir', label: '', render: (r) => (r.dir === 'parent' ? tx('from') : tx('to')) }, { key: 'relation', label: tx('Relation') },
                { key: 'other', label: tx('Version'), render: (r) => (r.other ? <A href={`/models/versions/${r.other}`}>#{r.other}</A> : '') },
                { key: 'dataset_version_id', label: tx('Dataset version'), render: (r) => (r.dataset_version_id ? <A href={`/datasets/versions/${r.dataset_version_id}`}>#{r.dataset_version_id}</A> : '') },
                { key: 'training_run_id', label: tx('Run'), render: (r) => (r.training_run_id ? <A href={`/training/runs/${r.training_run_id}`}>#{r.training_run_id}</A> : '') },
              ]} />
          </Section>
        </Grid>
        <Grid item xs={12} md={6}>
          <Section title={tx('Lifecycle')}>
            <DataTable rows={data.lifecycleEvents} rowKey={(_r, i) => i} cols={[
              { key: 'created_at', label: tx('Time'), render: (e) => fmtDate(e.created_at) }, { key: 'from_state', label: tx('From') }, { key: 'to_state', label: tx('To') },
              { key: 'reason', label: tx('Reason') }, { key: 'username', label: tx('User') },
            ]} />
            {can('models.import') && (MANUAL[v.lifecycle] || []).length > 0 && (
              <Box sx={{ display: 'flex', gap: 1, mt: 2, flexWrap: 'wrap' }}>
                <TextField select size="small" label={tx('Move to')} value={to} onChange={(e) => setTo(e.target.value)} sx={{ minWidth: 160 }}>
                  {(MANUAL[v.lifecycle] || []).map((s) => <MenuItem key={s} value={s}>{tx(s)}</MenuItem>)}
                </TextField>
                <TextField size="small" label={tx('Reason')} value={reason} onChange={(e) => setReason(e.target.value)} sx={{ flexGrow: 1 }} />
                <Button disabled={!to || reason.trim().length < 3 || act.busy} onClick={() => act.run(async () => {
                  await api(`/models/versions/${v.id}/transition`, { method: 'POST', body: { to, reason } }); setTo(''); setReason(''); reload();
                })}>{tx('Apply')}</Button>
              </Box>
            )}
          </Section>
        </Grid>
      </Grid>
      <Section title={tx('Approvals')}>
        <DataTable rows={data.approvals} rowKey={(_r, i) => i} cols={[
          { key: 'decided_at', label: tx('Time'), render: (a) => fmtDate(a.decided_at) }, { key: 'decision', label: tx('Decision'), render: (a) => <StatusChip status={a.decision} /> },
          { key: 'username', label: tx('User') }, { key: 'comment', label: tx('Comment') },
        ]} />
      </Section>
      {data.deployments.length > 0 && (
        <Section title={tx('Deployments')}>
          <DataTable rows={data.deployments} cols={[{ key: 'name', label: tx('Name'), render: (d) => <A href={`/deployments/${d.id}`}>{d.name}</A> }, { key: 'status', label: tx('Status'), render: (d) => <StatusChip status={d.status} /> }, { key: 'provider', label: tx('Device') }]} />
        </Section>
      )}
      <ConfirmDialog open={!!approve} onClose={() => setApprove(null)} title={approve === 'approved' ? tx('Approve version') : tx('Reject version')}
        commentLabel={tx('Comment')} commentRequired={approve === 'rejected'} danger={approve === 'rejected'}
        body={approve === 'approved' ? tx('Approval needs a successful evaluation unless an administrator turned that check off.') : undefined}
        onConfirm={async (comment) => { await api(`/models/versions/${v.id}/approve`, { method: 'POST', body: { decision: approve, comment: comment || undefined } }); reload(); }} />
    </Stack>
  );
}
