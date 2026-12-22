import React, { useState } from 'react';
import { useRouter } from 'next/router';
import { Alert, Box, Button, MenuItem, Stack, TextField } from '@mui/material';
import { A, api, DataTable, ErrorBox, fmtDate, fmtNum, PageHeader, Section, StatusChip, useAction, useApi, useInterval } from '../../../components/kit';
import { DatasetVersionSelect, ModelVersionSelect } from '../../../components/pickers';
import { useTx } from '../../../lib/ui-text';
import { useSession } from '../../../lib/session';

const STEPS = ['building_dataset', 'training', 'evaluating', 'awaiting_approval', 'approved'];

export default function LearningCycles() {
  const tx = useTx();
  const router = useRouter();
  const { can } = useSession();
  const { data, error, reload } = useApi<{ cycles: any[] }>('/learning/cycles');
  useInterval(reload, 4000);
  const act = useAction();
  const [form, setForm] = useState<{ name: string; baseline: number | ''; dataset: number | ''; mode: string; epochs: number }>({ name: '', baseline: '', dataset: '', mode: 'fine_tune', epochs: 5 });
  const view = router.query.view;

  return (
    <Stack spacing={2}>
      <PageHeader title={view === 'continual' ? tx('Continual Learning') : view === 'active' ? tx('Active Learning') : tx('Learning Cycles')}
        subtitle={tx('A cycle merges accepted feedback with the base training split, trains a candidate, evaluates it against the baseline per language, and waits for human approval.')} />
      {view === 'active' && <Alert severity="info">{tx('Active learning in MARS: deployed models collect feedback on wrong predictions, reviewers label it in the Feedback Manager, and the next cycle learns from it. Start with the review queue.')}</Alert>}
      {view === 'continual' && <Alert severity="info">{tx('Continual learning runs as repeated approved cycles. Each cycle keeps the previous version for rollback and blocks silent regressions in any language.')}</Alert>}
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
        {STEPS.map((s, i) => <Box key={s} sx={{ px: 1, py: 0.5, border: 1, borderColor: 'divider', borderRadius: 1, fontSize: 13 }}>{i + 1}. {tx(s)}</Box>)}
      </Box>
      {can('learning.review') && (
        <Section title={tx('Start a cycle')}>
          <Stack spacing={1.5}>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              <TextField size="small" label={tx('Name')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              <ModelVersionSelect label={tx('Baseline model version')} query="format=mars-sklearn&lifecycle=APPROVED,DEPLOYED,MONITORED,EVALUATED" value={form.baseline} onChange={(id) => setForm({ ...form, baseline: id })} />
              <DatasetVersionSelect label={tx('Base dataset version (split)')} splitsOnly value={form.dataset} onChange={(id) => setForm({ ...form, dataset: id })} />
              <TextField select size="small" label={tx('Mode')} value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })} sx={{ minWidth: 160 }}>
                <MenuItem value="fine_tune">{tx('Fine-tune')}</MenuItem><MenuItem value="retrain_full">{tx('Retrain (full)')}</MenuItem>
              </TextField>
              <TextField size="small" type="number" label={tx('Epochs')} value={form.epochs} onChange={(e) => setForm({ ...form, epochs: Number(e.target.value) })} sx={{ width: 100 }} />
            </Box>
            <Box><Button variant="contained" disabled={!form.name || !form.baseline || !form.dataset || act.busy} onClick={() => act.run(async () => {
              const r = await api<{ id: number }>('/learning/cycles', { method: 'POST', body: { name: form.name, baseline_version_id: form.baseline, base_dataset_version_id: form.dataset, mode: form.mode, epochs: form.epochs } });
              router.push(`/learning/cycles/${r.id}`);
            })}>{tx('Start')}</Button></Box>
            {act.view}
          </Stack>
        </Section>
      )}
      <ErrorBox error={error} />
      <DataTable rows={data ? data.cycles : null} cols={[
        { key: 'name', label: tx('Name'), render: (c) => <A href={`/learning/cycles/${c.id}`}>#{c.id} {c.name}</A> },
        { key: 'status', label: tx('Status'), render: (c) => <StatusChip status={c.status} /> },
        { key: 'baseline_version_id', label: tx('Baseline'), render: (c) => <A href={`/models/versions/${c.baseline_version_id}`}>#{c.baseline_version_id}</A> },
        { key: 'candidate_version_id', label: tx('Candidate'), render: (c) => (c.candidate_version_id ? <A href={`/models/versions/${c.candidate_version_id}`}>#{c.candidate_version_id}</A> : '') },
        { key: 'feedback', label: tx('Feedback items'), align: 'right', render: (c) => (c.summary ? c.summary.feedback_count : '') },
        { key: 'delta', label: tx('Change'), align: 'right', render: (c) => (c.summary && c.summary.comparison ? fmtNum(c.summary.comparison.overall_delta) : '') },
        { key: 'created_at', label: tx('Created'), render: (c) => `${fmtDate(c.created_at)} ${c.username || ''}` },
      ]} />
    </Stack>
  );
}
