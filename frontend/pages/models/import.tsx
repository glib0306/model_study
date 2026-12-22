import React, { useState } from 'react';
import { Alert, Box, Button, Checkbox, FormControlLabel, LinearProgress, Stack, TextField, Typography } from '@mui/material';
import { A, ErrorBox, FilePicker, JobProgress, PageHeader, Section, uploadFile } from '../../components/kit';
import { useTx } from '../../lib/ui-text';

const LANGS = ['en', 'zh-CN', 'zh-TW', 'ko', 'ru'];

export default function ModelImport() {
  const tx = useTx();
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [task, setTask] = useState('');
  const [langs, setLangs] = useState<string[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ modelId: number; versionId: number; format: string; sha256: string; inspectJobId: number } | null>(null);
  const [allowDup, setAllowDup] = useState(false);

  const submit = async () => {
    if (!file) return;
    setError(null); setResult(null); setProgress(0);
    const q = new URLSearchParams({ name: name || file.name.replace(/\.[^.]+$/, ''), task, languages: langs.join(','), ...(allowDup ? { allowDuplicate: 'true' } : {}) });
    try { setResult(await uploadFile(`/models/import?${q.toString()}`, file, setProgress)); } catch (e) { setError((e as Error).message); } finally { setProgress(null); }
  };

  return (
    <Stack spacing={2} sx={{ maxWidth: 820 }}>
      <PageHeader title={tx('Model Import')} subtitle={tx('Supported: ONNX, SafeTensors, PyTorch (.pt/.pth/.bin/.ckpt), TensorFlow Lite, SavedModel (.zip), scikit-learn (.pkl/.joblib).')} />
      <Alert severity="info">{tx('Files are stored read-only and hashed (SHA-256). Pickle-based formats are never loaded, only listed, because unpickling can run code.')}</Alert>
      <Section title={tx('File')}>
        <Stack spacing={2}>
          <FilePicker label={tx('Choose file')} accept=".onnx,.safetensors,.pt,.pth,.bin,.ckpt,.tflite,.zip,.pkl,.pickle,.joblib,.marsmodel" onFile={setFile} />
          <TextField size="small" label={tx('Model name')} value={name} onChange={(e) => setName(e.target.value)} helperText={tx('A new version is added if the name already exists.')} />
          <TextField size="small" label={tx('Task')} placeholder="text_classification, translation, ..." value={task} onChange={(e) => setTask(e.target.value)} />
          <Box>
            <Typography variant="body2" color="text.secondary">{tx('Languages the model supports')}</Typography>
            {LANGS.map((l) => (
              <FormControlLabel key={l} label={l} control={<Checkbox checked={langs.includes(l)} onChange={(e) => setLangs((x) => (e.target.checked ? [...x, l] : x.filter((y) => y !== l)))} />} />
            ))}
          </Box>
          <FormControlLabel label={tx('Allow registering a file that is already in the registry')} control={<Checkbox checked={allowDup} onChange={(e) => setAllowDup(e.target.checked)} />} />
          <Box><Button variant="contained" disabled={!file || progress !== null} onClick={submit}>{tx('Upload and inspect')}</Button></Box>
          {progress !== null && <LinearProgress variant="determinate" value={progress * 100} aria-label={tx('Upload progress')} />}
          <ErrorBox error={error} />
        </Stack>
      </Section>
      {result && (
        <Section title={tx('Imported')}>
          <Stack spacing={1}>
            <Typography variant="body2">{tx('Format')}: <b>{result.format}</b> · SHA-256 <code>{result.sha256}</code></Typography>
            <JobProgress jobId={result.inspectJobId} label={tx('Inspection')} />
            <A href={`/models/versions/${result.versionId}`}>{tx('Open version')} #{result.versionId}</A>
          </Stack>
        </Section>
      )}
    </Stack>
  );
}
