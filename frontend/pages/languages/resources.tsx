import React, { useState } from 'react';
import { Box, Button, LinearProgress, MenuItem, Stack, TextField } from '@mui/material';
import { DataTable, ErrorBox, FilePicker, fmtBytes, fmtDate, PageHeader, Section, uploadFile, useAction, useApi } from '../../components/kit';
import { useTx } from '../../lib/ui-text';
import { useSession } from '../../lib/session';

const KINDS = ['dictionary', 'stopwords', 'glossary', 'abbreviations', 'normalization_rules', 'segmentation', 'other'];

export default function LanguageResources() {
  const tx = useTx();
  const { can } = useSession();
  const langs = useApi<{ languages: any[] }>('/languages');
  const [code, setCode] = useState('en');
  const res = useApi<{ resources: any[] }>(`/languages/${code}/resources`);
  const act = useAction();
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState('dictionary');
  const [name, setName] = useState('');
  const [progress, setProgress] = useState<number | null>(null);

  return (
    <Stack spacing={2}>
      <PageHeader title={tx('Language Resources')} subtitle={tx('Versioned dictionaries, stopword lists, glossaries and rules per language. Same name = new version.')}>
        <TextField select size="small" label={tx('Language')} value={code} onChange={(e) => setCode(e.target.value)} sx={{ minWidth: 160 }}>
          {langs.data && langs.data.languages.map((l) => <MenuItem key={l.code} value={l.code}>{l.code} · {l.native_name}</MenuItem>)}
        </TextField>
      </PageHeader>
      {act.view}
      {can('languages.manage') && (
        <Section title={tx('Upload resource')}>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
            <FilePicker label={tx('Choose file')} onFile={setFile} />
            <TextField select size="small" label={tx('Kind')} value={kind} onChange={(e) => setKind(e.target.value)} sx={{ minWidth: 180 }}>{KINDS.map((k) => <MenuItem key={k} value={k}>{tx(k)}</MenuItem>)}</TextField>
            <TextField size="small" label={tx('Name')} value={name} onChange={(e) => setName(e.target.value)} />
            <Button variant="contained" disabled={!file || progress !== null} onClick={async () => {
              if (!file) return;
              setProgress(0);
              await act.run(async () => { await uploadFile(`/languages/${code}/resources?kind=${kind}&name=${encodeURIComponent(name || file.name)}`, file, setProgress); res.reload(); }, tx('Uploaded'));
              setProgress(null);
            }}>{tx('Upload')}</Button>
          </Box>
          {progress !== null && <LinearProgress sx={{ mt: 1 }} variant="determinate" value={progress * 100} aria-label={tx('Upload progress')} />}
        </Section>
      )}
      <ErrorBox error={res.error} />
      <DataTable rows={res.data ? res.data.resources : null} cols={[
        { key: 'name', label: tx('Name') }, { key: 'kind', label: tx('Kind'), render: (r) => tx(r.kind) }, { key: 'version_no', label: tx('Version'), align: 'right' },
        { key: 'size_bytes', label: tx('Size'), align: 'right', render: (r) => fmtBytes(r.size_bytes) }, { key: 'sha256', label: 'SHA-256', render: (r) => <code>{String(r.sha256).slice(0, 16)}…</code> },
        { key: 'created_at', label: tx('Uploaded'), render: (r) => `${fmtDate(r.created_at)} ${r.username || ''}` },
        { key: 'dl', label: '', render: (r) => <Button size="small" href={`/api/v1/languages/resources/${r.id}/download`}>{tx('Download')}</Button> },
      ]} />
    </Stack>
  );
}
