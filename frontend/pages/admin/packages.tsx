import React, { useState } from 'react';
import { Alert, Box, Button, LinearProgress, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { api, DataTable, ErrorBox, FilePicker, fmtBytes, fmtDate, PageHeader, Section, StatusChip, uploadFile, useAction, useApi } from '../../components/kit';
import { useTx } from '../../lib/ui-text';

const KINDS = ['python-wheel', 'npm-tarball', 'model', 'dataset', 'driver', 'installer', 'other'];

interface Pkg {
  id: number; name: string; version: string; kind: string; rel_path: string; size_bytes: number; sha256: string;
  verified: boolean; verification: any; username: string | null; imported_at: string;
}

export default function Packages() {
  const tx = useTx();
  const { data, error, reload } = useApi<{ packages: Pkg[] }>('/admin/packages');
  const act = useAction();
  const [form, setForm] = useState({ name: '', version: '', kind: 'python-wheel', sha256: '' });
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const valid = /^[A-Za-z0-9._+-]{1,191}$/.test(form.name) && /^[A-Za-z0-9._+-]{1,64}$/.test(form.version) && (!form.sha256 || /^[0-9a-fA-F]{64}$/.test(form.sha256.trim()));

  return (
    <Stack spacing={2}>
      <PageHeader title={tx('Offline Packages')} subtitle={tx('Register wheels, npm tarballs, drivers and model files brought in on removable media. Give the publisher\'s SHA-256 so the file is checked on arrival.')} />
      <Alert severity="info">{tx('This machine has no internet access in production. Packages stored here are the approved copies; install them with pip --no-index --find-links or npm install <tarball>.')}</Alert>
      {act.view}
      <Section title={tx('Import package')}>
        <Stack spacing={1.5}>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            <TextField size="small" label={tx('Name')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <TextField size="small" label={tx('Version')} value={form.version} onChange={(e) => setForm({ ...form, version: e.target.value })} sx={{ width: 140 }} />
            <TextField select size="small" label={tx('Kind')} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })} sx={{ width: 160 }}>
              {KINDS.map((k) => <MenuItem key={k} value={k}>{k}</MenuItem>)}
            </TextField>
            <TextField size="small" label={tx('Expected SHA-256 (recommended)')} value={form.sha256} onChange={(e) => setForm({ ...form, sha256: e.target.value })} sx={{ minWidth: 420 }}
              error={!!form.sha256 && !/^[0-9a-fA-F]{64}$/.test(form.sha256.trim())} />
          </Box>
          <FilePicker label={tx('Choose file')} onFile={setFile} />
          {progress !== null && <LinearProgress variant="determinate" value={progress * 100} aria-label={tx('Upload progress')} />}
          <Box><Button variant="contained" disabled={!file || !valid || act.busy} onClick={() => act.run(async () => {
            const q = new URLSearchParams({ name: form.name, version: form.version, kind: form.kind });
            if (form.sha256.trim()) q.set('sha256', form.sha256.trim().toLowerCase());
            setProgress(0);
            try {
              const r = await uploadFile<{ verified: boolean; sha256: string }>(`/admin/packages?${q.toString()}`, file as File, setProgress);
              setForm({ ...form, name: '', version: '', sha256: '' });
              reload();
              return r;
            } finally { setProgress(null); }
          }, tx('Package stored'))}>{tx('Upload')}</Button></Box>
        </Stack>
      </Section>
      <ErrorBox error={error} />
      <DataTable rows={data ? data.packages : null} empty={tx('No packages registered')} cols={[
        { key: 'name', label: tx('Name') },
        { key: 'version', label: tx('Version') },
        { key: 'kind', label: tx('Kind') },
        { key: 'size', label: tx('Size'), align: 'right', render: (p) => fmtBytes(p.size_bytes) },
        { key: 'sha256', label: 'SHA-256', render: (p) => <Typography variant="caption" sx={{ fontFamily: 'monospace' }} title={p.sha256}>{p.sha256.slice(0, 16)}...</Typography> },
        { key: 'verified', label: tx('Checksum'), render: (p) => <StatusChip status={p.verified ? 'verified' : 'pending'} /> },
        { key: 'imported', label: tx('Imported'), render: (p) => `${fmtDate(p.imported_at)}${p.username ? ` (${p.username})` : ''}` },
        { key: 'actions', label: '', render: (p) => <Button size="small" disabled={act.busy} onClick={() => act.run(async () => {
          const r = await api<{ ok: boolean }>(`/admin/packages/${p.id}/verify`, { method: 'POST', body: {} });
          reload();
          if (!r.ok) throw new Error(tx('Checksum does not match. The file may be damaged.'));
        }, tx('Checksum matches'))}>{tx('Re-check')}</Button> },
      ]} />
    </Stack>
  );
}
