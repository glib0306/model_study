import React, { useState } from 'react';
import { Box, Button, Chip, MenuItem, Stack, TextField } from '@mui/material';
import { A, DataTable, ErrorBox, fmtDate, PageHeader, useApi } from '../../components/kit';
import { useTx } from '../../lib/ui-text';
import { useSession } from '../../lib/session';

interface ModelRow { id: number; name: string; task: string | null; family: string | null; status: string; owner: string; versionCount: number; latestVersion: number;
  formats: string[]; lifecycles: string[]; languages: string[]; updatedAt: string }
const FORMATS = ['', 'onnx', 'mars-sklearn', 'pytorch', 'safetensors', 'tflite', 'savedmodel', 'sklearn-pickle'];
const LIFECYCLES = ['', 'IMPORTED', 'VALIDATED', 'REGISTERED', 'TRAINED', 'EVALUATED', 'APPROVED', 'DEPLOYED', 'MONITORED', 'RETIRED'];
const LANGS = ['', 'en', 'zh-CN', 'zh-TW', 'ko', 'ru'];

export default function ModelLibrary() {
  const tx = useTx();
  const { can } = useSession();
  const [q, setQ] = useState('');
  const [format, setFormat] = useState('');
  const [lifecycle, setLifecycle] = useState('');
  const [language, setLanguage] = useState('');
  const [archived, setArchived] = useState(false);
  const params = new URLSearchParams({ q, format, lifecycle, language, ...(archived ? { status: 'archived' } : {}) });
  const { data, error } = useApi<{ models: ModelRow[] }>(`/models?${params.toString()}`);

  return (
    <Stack spacing={2}>
      <PageHeader title={tx('Model Library')} subtitle={tx('Every imported and trained model, with its versions and lifecycle.')}>
        {can('models.import') && <Button variant="contained" href="/models/import">{tx('Import model')}</Button>}
      </PageHeader>
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
        <TextField size="small" label={tx('Search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <TextField select size="small" label={tx('Format')} value={format} onChange={(e) => setFormat(e.target.value)} sx={{ minWidth: 150 }}>
          {FORMATS.map((f) => <MenuItem key={f} value={f}>{f || tx('Any')}</MenuItem>)}
        </TextField>
        <TextField select size="small" label={tx('Lifecycle')} value={lifecycle} onChange={(e) => setLifecycle(e.target.value)} sx={{ minWidth: 150 }}>
          {LIFECYCLES.map((f) => <MenuItem key={f} value={f}>{f ? tx(f) : tx('Any')}</MenuItem>)}
        </TextField>
        <TextField select size="small" label={tx('Language')} value={language} onChange={(e) => setLanguage(e.target.value)} sx={{ minWidth: 120 }}>
          {LANGS.map((f) => <MenuItem key={f} value={f}>{f || tx('Any')}</MenuItem>)}
        </TextField>
        <Button onClick={() => setArchived((v) => !v)}>{archived ? tx('Show active') : tx('Show archived')}</Button>
      </Box>
      <ErrorBox error={error} />
      <DataTable rows={data ? data.models : null} cols={[
        { key: 'name', label: tx('Name'), render: (m) => <A href={`/models/${m.id}`}>{m.name}</A> },
        { key: 'task', label: tx('Task') },
        { key: 'versionCount', label: tx('Versions'), align: 'right' },
        { key: 'formats', label: tx('Formats'), render: (m) => m.formats.map((f) => <Chip key={f} size="small" label={f} sx={{ mr: 0.5 }} />) },
        { key: 'lifecycles', label: tx('Lifecycle'), render: (m) => m.lifecycles.map((f) => <Chip key={f} size="small" variant="outlined" label={tx(f)} sx={{ mr: 0.5 }} />) },
        { key: 'languages', label: tx('Languages'), render: (m) => m.languages.join(', ') },
        { key: 'owner', label: tx('Owner') },
        { key: 'updatedAt', label: tx('Updated'), render: (m) => fmtDate(m.updatedAt) },
      ]} />
    </Stack>
  );
}
