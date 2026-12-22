import React, { useState } from 'react';
import { useRouter } from 'next/router';
import { Alert, Box, Button, Stack, TextField } from '@mui/material';
import { A, api, DataTable, ErrorBox, fmtDate, PageHeader, Section, useAction, useApi } from '../../components/kit';
import { useTx } from '../../lib/ui-text';
import { useSession } from '../../lib/session';

const HINTS: Record<string, string> = {
  clean: 'Data Cleaning: open a dataset version and use "Clean / transform". Each run creates a new version; the source stays unchanged.',
  validate: 'Data Validation: every import is profiled (missing values, duplicates, languages, labels). Open a version to read its quality report.',
  versions: 'Dataset Versioning: every import, transform, split, merge and annotation export is a numbered version with its parent and SHA-256.',
};

export default function Datasets() {
  const tx = useTx();
  const router = useRouter();
  const { can } = useSession();
  const [q, setQ] = useState('');
  const { data, error, reload } = useApi<{ datasets: any[] }>(`/datasets?q=${encodeURIComponent(q)}`);
  const act = useAction();
  const [name, setName] = useState('');
  const [task, setTask] = useState('text_classification');
  const [description, setDescription] = useState('');
  const hint = HINTS[String(router.query.intent || '')];

  return (
    <Stack spacing={2}>
      <PageHeader title={tx('Dataset Manager')} subtitle={tx('Multilingual datasets with immutable versions.')}>
        <TextField size="small" label={tx('Search')} value={q} onChange={(e) => setQ(e.target.value)} />
      </PageHeader>
      {hint && <Alert severity="info">{tx(hint)}</Alert>}
      {can('datasets.manage') && (
        <Section title={tx('New dataset')}>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            <TextField size="small" label={tx('Name')} value={name} onChange={(e) => setName(e.target.value)} />
            <TextField size="small" label={tx('Task')} value={task} onChange={(e) => setTask(e.target.value)} />
            <TextField size="small" label={tx('Description')} value={description} onChange={(e) => setDescription(e.target.value)} sx={{ flexGrow: 1 }} />
            <Button variant="contained" disabled={!name.trim() || act.busy} onClick={() => act.run(async () => {
              const r = await api<{ id: number }>('/datasets', { method: 'POST', body: { name, task: task || null, description: description || null } });
              router.push(`/datasets/${r.id}`);
            })}>{tx('Create')}</Button>
          </Box>
          {act.view}
        </Section>
      )}
      <ErrorBox error={error} />
      <DataTable rows={data ? data.datasets : null} cols={[
        { key: 'name', label: tx('Name'), render: (d) => <A href={`/datasets/${d.id}`}>{d.name}</A> },
        { key: 'task', label: tx('Task') }, { key: 'versionCount', label: tx('Versions'), align: 'right' },
        { key: 'description', label: tx('Description') }, { key: 'owner', label: tx('Owner') },
        { key: 'updatedAt', label: tx('Updated'), render: (d) => fmtDate(d.updatedAt) },
      ]} />
      <Box><Button size="small" onClick={reload}>{tx('Refresh')}</Button></Box>
    </Stack>
  );
}
