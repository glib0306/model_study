import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { Alert, Box, Button, Checkbox, FormControlLabel, LinearProgress, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { A, api, DataTable, ErrorBox, fmtDate, PageHeader, Section, StatusChip, useAction, useApi, useInterval } from '../../components/kit';
import { DatasetVersionSelect, ModelVersionSelect } from '../../components/pickers';
import { useTx } from '../../lib/ui-text';
import { useSession } from '../../lib/session';

const ALGOS: Record<string, string[]> = {
  text_classification: ['logreg', 'linear_svm', 'sgd', 'naive_bayes'],
  tabular_classification: ['logreg', 'random_forest', 'gradient_boosting', 'sgd'],
  regression: ['ridge', 'random_forest', 'gradient_boosting'],
};
const MODE_HELP: Record<string, string> = {
  train: 'Train a new model from scratch on a split dataset version.',
  retrain_full: 'Retrain: refit a model with the base model\'s settings on new data. Works for every MARS-trained algorithm.',
  fine_tune: 'Fine-tune: continue training the base model on new data (incremental algorithms: sgd, naive_bayes). Labels must already exist in the base model.',
};

export default function TrainingStudio() {
  const tx = useTx();
  const router = useRouter();
  const { can } = useSession();
  const monitor = router.query.view === 'monitor';
  const runs = useApi<{ runs: any[] }>(`/training/runs${monitor ? '' : ''}`);
  useInterval(runs.reload, 3000);
  const act = useAction();
  const [mode, setMode] = useState('train');
  const [dv, setDv] = useState<number | ''>('');
  const [base, setBase] = useState<number | ''>('');
  const [form, setForm] = useState({ model_name: '', experiment_name: '', task: 'text_classification', algorithm: 'logreg', text_column: 'text', label_column: 'label',
    feature_columns: '', epochs: 10, analyzer: 'char', ngram_min: 1, ngram_max: 3, max_features: 50000, C: 1.0, seed: 42, checkpoint_every: 1, export_onnx: true, provider: 'cpu' });

  useEffect(() => {
    if (router.query.mode && typeof router.query.mode === 'string') setMode(router.query.mode);
    if (router.query.dataset) setDv(Number(router.query.dataset));
    if (router.query.base) setBase(Number(router.query.base));
  }, [router.query]);
  const set = (k: string, v: unknown) => setForm((f) => ({ ...f, [k]: v }));

  const submit = () => act.run(async () => {
    const hyper: Record<string, number> = { epochs: form.epochs };
    if (['logreg', 'linear_svm'].includes(form.algorithm)) hyper.C = form.C;
    const config: any = { task: form.task, algorithm: form.algorithm, hyperparams: hyper, checkpoint_every: form.checkpoint_every, export_onnx: form.export_onnx };
    if (form.task === 'text_classification') {
      Object.assign(config, { text_column: form.text_column, label_column: form.label_column, features: { analyzer: form.analyzer, ngram_min: form.ngram_min, ngram_max: form.ngram_max, max_features: form.max_features } });
    } else {
      Object.assign(config, { label_column: form.label_column, feature_columns: form.feature_columns.split(',').map((x) => x.trim()).filter(Boolean) });
    }
    const body: any = { mode, dataset_version_id: dv, config, seed: form.seed, provider: form.provider };
    if (form.model_name) body.model_name = form.model_name;
    if (form.experiment_name) body.experiment_name = form.experiment_name;
    if (mode !== 'train') body.base_model_version_id = base;
    const r = await api<{ runId: number }>('/training/runs', { method: 'POST', body });
    router.push(`/training/runs/${r.runId}`);
  });

  const visible = runs.data ? runs.data.runs.filter((r) => !monitor || ['queued', 'running', 'pausing', 'paused'].includes(r.status)) : null;
  return (
    <Stack spacing={2}>
      <PageHeader title={monitor ? tx('Training Monitor') : tx('Training Studio')} subtitle={tx('Train, retrain and fine-tune multilingual models. Every run records its dataset version, configuration, seed and environment.')} />
      {!monitor && can('training.run') && (
        <Section title={tx('New run')}>
          <Stack spacing={2}>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              <TextField select size="small" label={tx('Mode')} value={mode} onChange={(e) => setMode(e.target.value)} sx={{ minWidth: 200 }}>
                <MenuItem value="train">{tx('Train from scratch')}</MenuItem><MenuItem value="retrain_full">{tx('Retrain (full)')}</MenuItem><MenuItem value="fine_tune">{tx('Fine-tune')}</MenuItem>
              </TextField>
              <DatasetVersionSelect label={tx('Dataset version (with splits)')} splitsOnly value={dv} onChange={(id, o) => { setDv(id); if (o) setForm((f) => ({ ...f, text_column: o.text_column || f.text_column, label_column: o.label_column || f.label_column })); }} />
              {mode !== 'train' && <ModelVersionSelect label={tx('Base model version')} query="format=mars-sklearn" value={base} onChange={(id) => setBase(id)} />}
            </Box>
            <Alert severity="info">{tx(MODE_HELP[mode])}</Alert>
            {router.query.mode === 'fine_tune' && router.pathname === '/training' && router.query.transfer && (
              <Alert severity="warning">{tx('Transfer learning of large pretrained networks (PyTorch, TensorFlow) is not available on this offline installation; imported deep-learning weights are inference-only. Use fine-tuning of MARS models instead.')}</Alert>
            )}
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              <TextField size="small" label={mode === 'train' ? tx('New model name') : tx('Save as model (optional)')} value={form.model_name} onChange={(e) => set('model_name', e.target.value)} />
              <TextField size="small" label={tx('Experiment name (optional)')} value={form.experiment_name} onChange={(e) => set('experiment_name', e.target.value)} />
              <TextField select size="small" label={tx('Task')} value={form.task} onChange={(e) => { set('task', e.target.value); set('algorithm', ALGOS[e.target.value][0]); }} sx={{ minWidth: 200 }}>
                {Object.keys(ALGOS).map((k) => <MenuItem key={k} value={k}>{tx(k)}</MenuItem>)}
              </TextField>
              <TextField select size="small" label={tx('Algorithm')} value={form.algorithm} onChange={(e) => set('algorithm', e.target.value)} sx={{ minWidth: 170 }}>
                {ALGOS[form.task].map((a) => <MenuItem key={a} value={a}>{a}</MenuItem>)}
              </TextField>
            </Box>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              {form.task === 'text_classification' ? (
                <>
                  <TextField size="small" label={tx('Text column')} value={form.text_column} onChange={(e) => set('text_column', e.target.value)} />
                  <TextField select size="small" label={tx('Features')} value={form.analyzer} onChange={(e) => set('analyzer', e.target.value)} sx={{ minWidth: 220 }}
                    helperText={form.analyzer === 'word' ? tx('Word features do not export to ONNX exactly for CJK text') : tx('Character n-grams work for every language')}>
                    <MenuItem value="char">{tx('character n-grams')}</MenuItem><MenuItem value="char_wb">{tx('character n-grams in words')}</MenuItem><MenuItem value="word">{tx('words')}</MenuItem>
                  </TextField>
                  <TextField size="small" type="number" label="n-gram min" value={form.ngram_min} onChange={(e) => set('ngram_min', Number(e.target.value))} sx={{ width: 110 }} />
                  <TextField size="small" type="number" label="n-gram max" value={form.ngram_max} onChange={(e) => set('ngram_max', Number(e.target.value))} sx={{ width: 110 }} />
                  <TextField size="small" type="number" label={tx('Max features')} value={form.max_features} onChange={(e) => set('max_features', Number(e.target.value))} sx={{ width: 130 }} />
                </>
              ) : (
                <TextField size="small" label={tx('Feature columns (comma separated)')} value={form.feature_columns} onChange={(e) => set('feature_columns', e.target.value)} sx={{ minWidth: 320 }} />
              )}
              <TextField size="small" label={form.task === 'regression' ? tx('Target column') : tx('Label column')} value={form.label_column} onChange={(e) => set('label_column', e.target.value)} />
            </Box>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
              {['sgd', 'naive_bayes'].includes(form.algorithm) && <TextField size="small" type="number" label={tx('Epochs')} value={form.epochs} onChange={(e) => set('epochs', Number(e.target.value))} sx={{ width: 100 }} />}
              {['logreg', 'linear_svm'].includes(form.algorithm) && <TextField size="small" type="number" label="C" inputProps={{ step: 0.1 }} value={form.C} onChange={(e) => set('C', Number(e.target.value))} sx={{ width: 100 }} />}
              <TextField size="small" type="number" label={tx('Seed')} value={form.seed} onChange={(e) => set('seed', Number(e.target.value))} sx={{ width: 100 }} />
              <TextField size="small" type="number" label={tx('Checkpoint every N epochs')} value={form.checkpoint_every} onChange={(e) => set('checkpoint_every', Number(e.target.value))} sx={{ width: 200 }} />
              <TextField select size="small" label={tx('Device')} value={form.provider} onChange={(e) => set('provider', e.target.value)} sx={{ width: 120 }}>
                <MenuItem value="cpu">CPU</MenuItem><MenuItem value="gpu">GPU</MenuItem>
              </TextField>
              <FormControlLabel label={tx('Export ONNX')} control={<Checkbox checked={form.export_onnx} onChange={(e) => set('export_onnx', e.target.checked)} />} />
            </Box>
            <Box><Button variant="contained" disabled={act.busy || !dv || (mode === 'train' && !form.model_name) || (mode !== 'train' && !base)} onClick={submit}>{tx('Start training')}</Button></Box>
            {act.view}
          </Stack>
        </Section>
      )}
      <ErrorBox error={runs.error} />
      <Section title={monitor ? tx('Active runs') : tx('Runs')}>
        <DataTable rows={visible} cols={[
          { key: 'id', label: tx('Run'), render: (r) => <A href={`/training/runs/${r.id}`}>#{r.id}</A> },
          { key: 'experimentName', label: tx('Experiment') }, { key: 'mode', label: tx('Mode'), render: (r) => tx(r.mode) },
          { key: 'algo', label: tx('Algorithm'), render: (r) => (r.config ? r.config.algorithm : '') },
          { key: 'status', label: tx('Status'), render: (r) => <StatusChip status={r.status} /> },
          { key: 'progress', label: tx('Progress'), render: (r) => (['running', 'queued'].includes(r.status) ? <Box sx={{ minWidth: 120 }}><LinearProgress variant="determinate" value={(r.progress || 0) * 100} aria-label="progress" /><Typography variant="caption">{r.message}</Typography></Box> : '') },
          { key: 'datasetVersionId', label: tx('Dataset version'), render: (r) => <A href={`/datasets/versions/${r.datasetVersionId}`}>#{r.datasetVersionId}</A> },
          { key: 'resultModelVersionId', label: tx('Result'), render: (r) => (r.resultModelVersionId ? <A href={`/models/versions/${r.resultModelVersionId}`}>#{r.resultModelVersionId}</A> : '') },
          { key: 'createdAt', label: tx('Created'), render: (r) => `${fmtDate(r.createdAt)} ${r.createdBy || ''}` },
        ]} />
      </Section>
    </Stack>
  );
}
