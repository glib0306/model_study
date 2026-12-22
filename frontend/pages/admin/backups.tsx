import React, { useState } from 'react';
import { Alert, Box, Button, Checkbox, FormControlLabel, Stack, TextField } from '@mui/material';
import { api, DataTable, ErrorBox, fmtBytes, fmtDate, Json, JobProgress, PageHeader, Section, StatusChip, useAction, useApi, useInterval } from '../../components/kit';
import { useTx } from '../../lib/ui-text';

const DIRS = ['models', 'datasets', 'knowledge', 'languages', 'tokenizers', 'experiments', 'checkpoints', 'evaluation', 'packages'];

interface Backup {
  id: number; kind: string; status: string; rel_path: string | null; size_bytes: number | null; sha256: string | null;
  details: any; job_id: number | null; username: string | null; created_at: string; finished_at: string | null;
}

export default function Backups() {
  const tx = useTx();
  const { data, error, reload } = useApi<{ backups: Backup[] }>('/admin/backups');
  const busy = !!data && data.backups.some((b) => ['running', 'verifying'].includes(b.status));
  useInterval(reload, busy ? 3000 : 30000);
  const act = useAction();
  const [include, setInclude] = useState<string[]>(DIRS);
  const [database, setDatabase] = useState(true);
  const [label, setLabel] = useState('');
  const [jobId, setJobId] = useState<number | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  const toggle = (d: string) => setInclude(include.includes(d) ? include.filter((x) => x !== d) : [...include, d]);

  return (
    <Stack spacing={2}>
      <PageHeader title={tx('Backups')} subtitle={tx('Archives of the database and the storage folders. Every backup is verified by checksum after it is written.')} />
      <Alert severity="info">{tx('Recovery test restores a verified backup into a separate scratch database (MARS_RESTORE_TEST_DB, default mars_restore_test) and compares row counts. The live database is not touched. To restore for real, stop the backend and use scripts/restore-backup.ts.')}</Alert>
      {act.view}
      <Section title={tx('New backup')}>
        <Stack spacing={1}>
          <FormControlLabel control={<Checkbox checked={database} onChange={(e) => setDatabase(e.target.checked)} />} label={tx('Database dump')} />
          <Box sx={{ display: 'flex', flexWrap: 'wrap' }}>
            {DIRS.map((d) => <FormControlLabel key={d} control={<Checkbox size="small" checked={include.includes(d)} onChange={() => toggle(d)} />} label={d} />)}
          </Box>
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
            <TextField size="small" label={tx('Label (optional)')} value={label} onChange={(e) => setLabel(e.target.value)} helperText={tx('Letters, digits, - and _ only')} />
            <Button variant="contained" disabled={act.busy || busy || (!database && !include.length) || !/^[A-Za-z0-9_-]{0,40}$/.test(label)} onClick={() => act.run(async () => {
              const r = await api<{ id: number; jobId: number }>('/admin/backups', { method: 'POST', body: { include, database, label: label || undefined } });
              setJobId(r.jobId); reload();
            })}>{tx('Start backup')}</Button>
          </Box>
          <JobProgress jobId={jobId} label={tx('Backup')} onDone={() => reload()} />
        </Stack>
      </Section>
      <ErrorBox error={error} />
      <Section title={tx('History')}>
        <DataTable rows={data ? data.backups : null} empty={tx('No backups yet')} cols={[
          { key: 'id', label: '#' },
          { key: 'kind', label: tx('Kind'), render: (b) => tx(b.kind) },
          { key: 'status', label: tx('Status'), render: (b) => <StatusChip status={b.status} /> },
          { key: 'size', label: tx('Size'), align: 'right', render: (b) => fmtBytes(b.size_bytes) },
          { key: 'created', label: tx('Created'), render: (b) => `${fmtDate(b.created_at)}${b.username ? ` (${b.username})` : ''}` },
          { key: 'recovery', label: tx('Recovery test'), render: (b) => (b.details && b.details.recovery_test
            ? <StatusChip status={b.details.recovery_test.ok ? 'succeeded' : 'failed'} /> : '') },
          { key: 'actions', label: '', render: (b) => (
            <Box sx={{ display: 'flex', gap: 0.5 }}>
              {b.rel_path && <Button size="small" href={`/api/v1/admin/backups/${b.id}/download`}>{tx('Download')}</Button>}
              {b.rel_path && !['running', 'verifying'].includes(b.status) && <Button size="small" disabled={act.busy} onClick={() => act.run(async () => {
                const r = await api<{ jobId: number }>(`/admin/backups/${b.id}/verify`, { method: 'POST', body: {} }); setJobId(r.jobId); reload();
              })}>{tx('Verify')}</Button>}
              {b.status === 'verified' && <Button size="small" disabled={act.busy} onClick={() => act.run(async () => {
                const r = await api<{ jobId: number }>(`/admin/backups/${b.id}/recovery-test`, { method: 'POST', body: {} }); setJobId(r.jobId);
              }, tx('Recovery test started'))}>{tx('Recovery test')}</Button>}
              <Button size="small" onClick={() => setOpen(open === b.id ? null : b.id)}>{open === b.id ? tx('Hide') : tx('Details')}</Button>
            </Box>
          ) },
        ]} />
        {open !== null && data && <Box sx={{ mt: 1 }}><Json value={(data.backups.find((b) => b.id === open) || {}) as any} /></Box>}
      </Section>
    </Stack>
  );
}
