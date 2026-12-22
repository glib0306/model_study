import React, { useState } from 'react';
import { useRouter } from 'next/router';
import { Box, Button, LinearProgress, Stack, TextField, Typography } from '@mui/material';
import { A, api, DataTable, ErrorBox, fmtDate, PageHeader, Section, StatusChip, useAction, useApi } from '../../components/kit';
import { DatasetVersionSelect, DatasetVersionOpt } from '../../components/pickers';
import { useTx } from '../../lib/ui-text';
import { useSession } from '../../lib/session';

export default function AnnotationTasks() {
  const tx = useTx();
  const router = useRouter();
  const { can } = useSession();
  const { data, error } = useApi<{ tasks: any[] }>('/annotation/tasks');
  const act = useAction();
  const [form, setForm] = useState({ name: '', labels: 'positive, negative', text_column: '', instructions: '', annotators_per_item: 1 });
  const [dv, setDv] = useState<number | ''>('');
  const [dvOpt, setDvOpt] = useState<DatasetVersionOpt | undefined>();

  return (
    <Stack spacing={2}>
      <PageHeader title={tx('Annotation Studio')} subtitle={tx('Label text in any of the supported languages, review the labels, and export them as a new dataset version.')} />
      {can('annotation.review') && (
        <Section title={tx('New task')}>
          <Stack spacing={1.5}>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              <TextField size="small" label={tx('Name')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              <DatasetVersionSelect label={tx('Dataset version')} value={dv} onChange={(id, o) => { setDv(id); setDvOpt(o); setForm((f) => ({ ...f, text_column: (o && o.text_column) || f.text_column })); }} />
              <TextField size="small" label={tx('Text column')} value={form.text_column} onChange={(e) => setForm({ ...form, text_column: e.target.value })} />
              <TextField size="small" type="number" label={tx('Annotators per item')} value={form.annotators_per_item} onChange={(e) => setForm({ ...form, annotators_per_item: Number(e.target.value) })} sx={{ width: 170 }} />
            </Box>
            <TextField size="small" label={tx('Labels (comma separated)')} value={form.labels} onChange={(e) => setForm({ ...form, labels: e.target.value })} />
            <TextField size="small" multiline minRows={2} label={tx('Instructions for annotators')} value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} />
            <Box><Button variant="contained" disabled={!form.name || !dv || act.busy} onClick={() => act.run(async () => {
              const r = await api<{ id: number }>('/annotation/tasks', { method: 'POST', body: {
                name: form.name, dataset_version_id: dv, labels: form.labels.split(',').map((x) => x.trim()).filter(Boolean), text_column: form.text_column || undefined,
                instructions: form.instructions || undefined, annotators_per_item: form.annotators_per_item } });
              router.push(`/annotation/${r.id}`);
            })}>{tx('Create')}</Button></Box>
            {dvOpt && (dvOpt.row_count || 0) > 5000 && <Typography variant="body2" color="text.secondary">{tx('Large dataset: consider sampling it first with a transform step.')}</Typography>}
            {act.view}
          </Stack>
        </Section>
      )}
      <ErrorBox error={error} />
      <DataTable rows={data ? data.tasks : null} cols={[
        { key: 'name', label: tx('Task'), render: (t) => <A href={`/annotation/${t.id}`}>{t.name}</A> },
        { key: 'status', label: tx('Status'), render: (t) => <StatusChip status={t.status} /> },
        { key: 'progress', label: tx('Progress'), render: (t) => (
          <Box sx={{ minWidth: 140 }}><LinearProgress variant="determinate" value={Math.min(100, (100 * t.labeled_items) / Math.max(1, t.item_count))} aria-label={`${t.labeled_items}/${t.item_count}`} />
            <span style={{ fontSize: 12 }}>{t.labeled_items} / {t.item_count}</span></Box>) },
        { key: 'my_labels', label: tx('My labels'), align: 'right' }, { key: 'pending_review', label: tx('Waiting for review'), align: 'right' },
        { key: 'labels', label: tx('Labels'), render: (t) => t.labels.join(', ') },
        { key: 'created_at', label: tx('Created'), render: (t) => `${fmtDate(t.created_at)} ${t.creator || ''}` },
      ]} />
    </Stack>
  );
}
