import React, { useState } from 'react';
import { useRouter } from 'next/router';
import { Alert, Box, Button, MenuItem, Stack, TextField } from '@mui/material';
import { A, api, DataTable, ErrorBox, fmtDate, PageHeader, Section, StatusChip, useAction, useApi, useInterval } from '../../components/kit';
import { ModelVersionSelect } from '../../components/pickers';
import { useTx } from '../../lib/ui-text';
import { useSession } from '../../lib/session';

export default function Deployments() {
  const tx = useTx();
  const router = useRouter();
  const { can } = useSession();
  const { data, error, reload } = useApi<{ deployments: any[] }>('/deployments');
  useInterval(reload, 5000);
  const act = useAction();
  const [form, setForm] = useState<{ name: string; version: number | ''; provider: string; threads: string; replaces: number | '' }>({ name: '', version: '', provider: 'cpu', threads: '', replaces: '' });
  const view = router.query.view;
  const rows = data ? data.deployments.filter((d) => view !== 'rollback' || d.previousDeploymentId) : null;

  const action = (id: number, a: string) => act.run(async () => { await api(`/deployments/${id}/${a}`, { method: 'POST', body: {} }); reload(); }, tx('Done'));

  return (
    <Stack spacing={2}>
      <PageHeader title={view === 'rollback' ? tx('Rollback Manager') : view === 'runtimes' ? tx('Runtime Manager') : tx('Model Deployment')}
        subtitle={tx('Approved models run as local inference services on 127.0.0.1. New services start before the ones they replace stop.')} />
      {view === 'runtimes' && <Alert severity="info">{tx('Runtimes: ONNX Runtime (CPU, or CUDA when an NVIDIA GPU is detected) and scikit-learn for MARS-trained models. Each deployment runs in its own Python process.')}</Alert>}
      {view === 'rollback' && <Alert severity="info">{tx('Deployments that replaced another one. Open one and use Roll back to restart the previous service.')}</Alert>}
      {act.view}
      {can('deployments.manage') && view !== 'rollback' && (
        <Section title={tx('New deployment')}>
          <Stack spacing={1.5}>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              <TextField size="small" label={tx('Name')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              <ModelVersionSelect label={tx('Approved model version')} query="lifecycle=APPROVED,DEPLOYED,MONITORED&format=onnx,mars-sklearn" value={form.version} onChange={(id) => setForm({ ...form, version: id })} />
              <TextField select size="small" label={tx('Device')} value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })} sx={{ width: 120 }}>
                <MenuItem value="cpu">CPU</MenuItem><MenuItem value="gpu">GPU</MenuItem>
              </TextField>
              <TextField size="small" type="number" label={tx('Threads (optional)')} value={form.threads} onChange={(e) => setForm({ ...form, threads: e.target.value })} sx={{ width: 150 }} />
              <TextField select size="small" label={tx('Replaces (optional)')} value={form.replaces} onChange={(e) => setForm({ ...form, replaces: e.target.value === '' ? '' : Number(e.target.value) })} sx={{ minWidth: 200 }}>
                <MenuItem value="">-</MenuItem>
                {(data ? data.deployments : []).filter((d) => d.status === 'running').map((d) => <MenuItem key={d.id} value={d.id}>{d.name} #{d.id}</MenuItem>)}
              </TextField>
            </Box>
            <Box><Button variant="contained" disabled={!form.name || !form.version || act.busy} onClick={() => act.run(async () => {
              const r = await api<{ id: number }>('/deployments', { method: 'POST', body: { name: form.name, model_version_id: form.version, provider: form.provider,
                config: form.threads ? { threads: Number(form.threads) } : {}, replaces_deployment_id: form.replaces || undefined } });
              router.push(`/deployments/${r.id}`);
            })}>{tx('Create')}</Button></Box>
          </Stack>
        </Section>
      )}
      <ErrorBox error={error} />
      <DataTable rows={rows} cols={[
        { key: 'name', label: tx('Name'), render: (d) => <A href={`/deployments/${d.id}`}>{d.name} #{d.id}</A> },
        { key: 'status', label: tx('Status'), render: (d) => <StatusChip status={d.status} /> },
        { key: 'model', label: tx('Model'), render: (d) => <A href={`/models/versions/${d.modelVersionId}`}>{d.modelName} v{d.versionNo} ({d.format})</A> },
        { key: 'provider', label: tx('Device') },
        { key: 'previousDeploymentId', label: tx('Replaces'), render: (d) => (d.previousDeploymentId ? `#${d.previousDeploymentId}` : '') },
        { key: 'startedAt', label: tx('Started'), render: (d) => fmtDate(d.startedAt) },
        { key: 'actions', label: '', render: (d) => (
          <Box sx={{ display: 'flex', gap: 0.5 }}>
            {can('deployments.approve') && d.status === 'pending_approval' && <Button size="small" color="success" onClick={() => action(d.id, 'approve')}>{tx('Approve')}</Button>}
            {can('deployments.manage') && ['approved', 'stopped', 'failed'].includes(d.status) && <Button size="small" onClick={() => action(d.id, 'start')}>{tx('Start')}</Button>}
            {can('deployments.manage') && d.status === 'running' && <Button size="small" color="error" onClick={() => action(d.id, 'stop')}>{tx('Stop')}</Button>}
          </Box>) },
      ]} />
    </Stack>
  );
}
