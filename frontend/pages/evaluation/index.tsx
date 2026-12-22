import React, { useState } from 'react';
import { useRouter } from 'next/router';
import { Alert, Box, Button, Checkbox, MenuItem, Stack, TextField } from '@mui/material';
import { A, api, DataTable, ErrorBox, fmtDate, fmtNum, PageHeader, Section, StatusChip, useAction, useApi, useInterval } from '../../components/kit';
import { DatasetVersionSelect, ModelVersionSelect } from '../../components/pickers';
import { useTx } from '../../lib/ui-text';
import { useSession } from '../../lib/session';

export default function Evaluations() {
  const tx = useTx();
  const router = useRouter();
  const { can } = useSession();
  const { data, error, reload } = useApi<{ evaluations: any[] }>('/evaluations');
  useInterval(reload, 4000);
  const act = useAction();
  const [model, setModel] = useState<number | ''>('');
  const [baseline, setBaseline] = useState<number | ''>('');
  const [dv, setDv] = useState<number | ''>('');
  const [split, setSplit] = useState('test');
  const [picked, setPicked] = useState<number[]>([]);
  const regression = router.query.view === 'regression';
  const languages = router.query.view === 'languages';

  return (
    <Stack spacing={2}>
      <PageHeader title={regression ? tx('Regression Testing') : languages ? tx('Language Evaluation') : tx('Model Evaluation')}
        subtitle={tx('Every evaluation reports overall and per-language metrics. With a baseline, MARS flags any language that got worse.')}>
        <Button disabled={picked.length < 2} variant="contained" href={`/evaluation/compare?ids=${picked.join(',')}`}>{tx('Compare')} ({picked.length})</Button>
      </PageHeader>
      {regression && <Alert severity="info">{tx('Pick the current production model as the baseline. The threshold is the system setting approval.regressionThreshold.')}</Alert>}
      {can('evaluation.run') && (
        <Section title={tx('New evaluation')}>
          <Stack spacing={1.5}>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              <ModelVersionSelect label={tx('Model version')} query="format=mars-sklearn,onnx" value={model} onChange={(id) => setModel(id)} />
              <ModelVersionSelect label={tx('Baseline (optional)')} query="format=mars-sklearn,onnx" value={baseline} onChange={(id) => setBaseline(id)} allowEmpty />
              <DatasetVersionSelect label={tx('Dataset version')} value={dv} onChange={(id) => setDv(id)} />
              <TextField select size="small" label={tx('Split')} value={split} onChange={(e) => setSplit(e.target.value)} sx={{ width: 140 }}>
                {['test', 'validation', 'train', 'main'].map((s) => <MenuItem key={s} value={s}>{tx(s)}</MenuItem>)}
              </TextField>
            </Box>
            <Box><Button variant="contained" disabled={!model || !dv || act.busy} onClick={() => act.run(async () => {
              const r = await api<{ evaluationId: number }>('/evaluations', { method: 'POST', body: { model_version_id: model, dataset_version_id: dv, split, baseline_version_id: baseline || undefined } });
              router.push(`/evaluation/${r.evaluationId}`);
            })}>{tx('Run evaluation')}</Button></Box>
            {act.view}
          </Stack>
        </Section>
      )}
      <ErrorBox error={error} />
      <DataTable rows={data ? data.evaluations.filter((e) => !regression || e.baselineVersionId) : null} cols={[
        { key: 'pick', label: '', render: (e) => <Checkbox size="small" inputProps={{ 'aria-label': `select ${e.id}` }} checked={picked.includes(e.id)} onChange={(x) => setPicked((p) => (x.target.checked ? [...p, e.id] : p.filter((y) => y !== e.id)))} /> },
        { key: 'id', label: 'ID', render: (e) => <A href={`/evaluation/${e.id}`}>#{e.id}</A> },
        { key: 'modelName', label: tx('Model'), render: (e) => <A href={`/models/versions/${e.modelVersionId}`}>{e.modelName}</A> },
        { key: 'status', label: tx('Status'), render: (e) => <StatusChip status={e.status} /> },
        { key: 'data', label: tx('Data'), render: (e) => `#${e.datasetVersionId} / ${tx(e.split)}` },
        { key: 'accuracy', label: tx('accuracy'), align: 'right', render: (e) => fmtNum(e.overall.accuracy ?? e.overall.rmse) },
        { key: 'f1', label: 'macro F1', align: 'right', render: (e) => fmtNum(e.overall.f1_macro) },
        { key: 'regression', label: tx('vs baseline'), render: (e) => (e.regression ? (e.regression.passed ? <StatusChip status="accepted" /> : <StatusChip status="failed" />) : '') },
        { key: 'createdAt', label: tx('Created'), render: (e) => `${fmtDate(e.createdAt)} ${e.createdBy || ''}` },
      ]} />
    </Stack>
  );
}
