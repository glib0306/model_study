import React, { useState } from 'react';
import { useRouter } from 'next/router';
import { Box, Button, Checkbox, Drawer, FormControlLabel, LinearProgress, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { api, DataTable, ErrorBox, fmtDate, Json, PageHeader, StatusChip, useAction, useApi, useInterval } from '../components/kit';
import { useTx } from '../lib/ui-text';

/** Job queue (section 57): every background task with progress, logs and cancel. */
export default function Jobs() {
  const tx = useTx();
  const router = useRouter();
  const [status, setStatus] = useState('');
  const [mine, setMine] = useState(false);
  const { data, error, reload } = useApi<{ jobs: any[]; running: { cpu: number; gpu: number } }>(`/jobs?limit=200${status ? `&status=${status}` : ''}${mine ? '&mine=true' : ''}`);
  useInterval(reload, 2000);
  const open = router.query.id ? Number(router.query.id) : null;
  const job = useApi<any>(open ? `/jobs/${open}` : null);
  const log = useApi<{ log: string }>(open ? `/jobs/${open}/log?lines=400` : null);
  useInterval(() => { if (open) { job.reload(); log.reload(); } }, open ? 2000 : null);
  const act = useAction();

  return (
    <Stack spacing={2}>
      <PageHeader title={tx('Jobs')} subtitle={data ? tx('Running now: {cpu} CPU, {gpu} GPU', data.running) : undefined}>
        <TextField select size="small" label={tx('Status')} value={status} onChange={(e) => setStatus(e.target.value)} sx={{ minWidth: 140 }}>
          {['', 'queued', 'running', 'succeeded', 'failed', 'cancelled'].map((s) => <MenuItem key={s} value={s}>{s ? tx(s) : tx('Any')}</MenuItem>)}
        </TextField>
        <FormControlLabel label={tx('Only mine')} control={<Checkbox checked={mine} onChange={(e) => setMine(e.target.checked)} />} />
      </PageHeader>
      {act.view}
      <ErrorBox error={error} />
      <DataTable rows={data ? data.jobs : null} cols={[
        { key: 'id', label: 'ID', render: (j) => <Button size="small" onClick={() => router.replace(`/jobs?id=${j.id}`)}>#{j.id}</Button> },
        { key: 'type', label: tx('Type') }, { key: 'status', label: tx('Status'), render: (j) => <StatusChip status={j.status} /> },
        { key: 'progress', label: tx('Progress'), render: (j) => (j.status === 'running' ? <Box sx={{ minWidth: 140 }}><LinearProgress variant="determinate" value={j.progress * 100} aria-label="progress" /><Typography variant="caption">{j.message}</Typography></Box> : '') },
        { key: 'usesGpu', label: 'GPU', render: (j) => (j.usesGpu ? 'GPU' : '') },
        { key: 'createdByName', label: tx('User') }, { key: 'createdAt', label: tx('Created'), render: (j) => fmtDate(j.createdAt) },
        { key: 'finishedAt', label: tx('Finished'), render: (j) => fmtDate(j.finishedAt) },
        { key: 'cancel', label: '', render: (j) => (['queued', 'running'].includes(j.status) ? <Button size="small" color="error" onClick={() => act.run(async () => { await api(`/jobs/${j.id}/cancel`, { method: 'POST' }); reload(); })}>{tx('Cancel')}</Button> : '') },
      ]} />
      <Drawer anchor="right" open={!!open} onClose={() => router.replace('/jobs')} PaperProps={{ sx: { width: { xs: '100%', md: 720 }, p: 2 } }}>
        {job.data && (
          <Stack spacing={1.5}>
            <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}><Typography variant="h6" sx={{ flexGrow: 1 }}>#{job.data.id} {job.data.type}</Typography><StatusChip status={job.data.status} /></Box>
            <ErrorBox error={job.data.error} />
            <Typography variant="subtitle2">{tx('Parameters')}</Typography><Json value={job.data.params} max={200} />
            {job.data.result && <><Typography variant="subtitle2">{tx('Result')}</Typography><Json value={job.data.result} max={240} /></>}
            <Typography variant="subtitle2">{tx('Log')}</Typography>
            <Box component="pre" sx={{ m: 0, p: 1, bgcolor: '#191919', color: '#efefef', fontSize: 12, maxHeight: 420, overflow: 'auto', whiteSpace: 'pre-wrap' }}>{log.data ? log.data.log : ''}</Box>
          </Stack>
        )}
      </Drawer>
    </Stack>
  );
}
