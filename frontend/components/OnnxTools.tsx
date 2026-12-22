import React, { useState } from 'react';
import { Alert, Box, Button, MenuItem, Stack, Tab, Tabs, TextField, Typography } from '@mui/material';
import { api, DataTable, ErrorBox, fmtNum, JobProgress, Json, useAction } from './kit';
import { useTx } from '../lib/ui-text';
import { useSession } from '../lib/session';

/** ONNX Studio tools for one version: test inference, benchmark, graph optimisation, INT8 quantisation. */
export default function OnnxTools({ versionId, inputs, onChanged, initialTab = 0 }: { versionId: number; inputs?: Array<{ name: string; type?: string; shape?: unknown }> | null; onChanged?: () => void; initialTab?: number }) {
  const tx = useTx();
  const { can } = useSession();
  const [tab, setTab] = useState(initialTab);
  const act = useAction();
  const [jobId, setJobId] = useState<number | null>(null);
  const [inferJson, setInferJson] = useState(() => (inputs && inputs.length === 1 && /string/i.test(String(inputs[0].type)) ? JSON.stringify({ [inputs[0].name]: [['This product works well'], ['这个产品很差']] }, null, 1) : ''));
  const [inferOut, setInferOut] = useState<any>(null);
  const [bench, setBench] = useState({ batch: 1, iterations: 50, warmup: 5, provider: 'cpu' });
  const [level, setLevel] = useState('extended');
  const [wtype, setWtype] = useState('uint8');

  const runInfer = () => act.run(async () => {
    setInferOut(null);
    let body: any = { batch: 1 };
    if (inferJson.trim()) {
      try { body = { inputs: JSON.parse(inferJson) }; } catch { throw new Error(tx('Inputs must be valid JSON')); }
    }
    const r = await api<any>(`/models/versions/${versionId}/infer`, { method: 'POST', body });
    if (r.status === 'running') setJobId(r.jobId); else setInferOut(r);
  });
  const enqueue = (path: string, body: unknown, msg: string) => act.run(async () => {
    const r = await api<{ jobId: number }>(`/models/versions/${versionId}/${path}`, { method: 'POST', body });
    setJobId(r.jobId);
  }, msg);

  return (
    <Box>
      <Tabs value={tab} onChange={(_e, v) => { setTab(v); setJobId(null); }} variant="scrollable" sx={{ mb: 2 }}>
        <Tab label={tx('Test inference')} />
        <Tab label={tx('Benchmark')} />
        <Tab label={tx('Optimize graph')} disabled={!can('optimization.run')} />
        <Tab label={tx('Quantize INT8')} disabled={!can('optimization.run')} />
      </Tabs>
      <Stack spacing={2}>
        {act.view}
        {tab === 0 && (
          <>
            <Typography variant="body2" color="text.secondary">{tx('JSON object keyed by input name. Leave empty to send random inputs that match the model signature.')}</Typography>
            {inputs && <DataTable rows={inputs} rowKey={(r) => r.name} cols={[{ key: 'name', label: tx('Input') }, { key: 'type', label: tx('Type'), render: (r) => String(r.type || '') }, { key: 'shape', label: tx('Shape'), render: (r) => JSON.stringify(r.shape) }]} />}
            <TextField multiline minRows={4} value={inferJson} onChange={(e) => setInferJson(e.target.value)} inputProps={{ style: { fontFamily: 'monospace', fontSize: 13 } }} label={tx('Inputs (JSON)')} />
            <Box><Button variant="contained" disabled={act.busy || !can('onnx.run')} onClick={runInfer}>{tx('Run')}</Button></Box>
            {inferOut && (inferOut.status === 'succeeded'
              ? <><Typography variant="body2">{tx('Provider')}: {inferOut.result.provider} · {fmtNum(inferOut.result.latency_ms, 2)} ms</Typography><Json value={inferOut.result.outputs} /></>
              : <ErrorBox error={inferOut.error} />)}
          </>
        )}
        {tab === 1 && (
          <>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              {(['batch', 'iterations', 'warmup'] as const).map((k) => (
                <TextField key={k} size="small" type="number" label={tx(k)} value={bench[k]} onChange={(e) => setBench({ ...bench, [k]: Number(e.target.value) })} sx={{ width: 120 }} />
              ))}
              <TextField select size="small" label={tx('Device')} value={bench.provider} onChange={(e) => setBench({ ...bench, provider: e.target.value })} sx={{ width: 120 }}>
                <MenuItem value="cpu">CPU</MenuItem><MenuItem value="gpu">GPU (CUDA)</MenuItem>
              </TextField>
            </Box>
            <Box><Button variant="contained" disabled={act.busy || !can('onnx.run')} onClick={() => enqueue('benchmark', bench, tx('Benchmark queued'))}>{tx('Run benchmark')}</Button></Box>
          </>
        )}
        {tab === 2 && (
          <>
            <Alert severity="info">{tx('Creates a new model version. The original file is never changed.')}</Alert>
            <TextField select size="small" label={tx('Optimization level')} value={level} onChange={(e) => setLevel(e.target.value)} sx={{ width: 220 }}>
              <MenuItem value="basic">basic</MenuItem><MenuItem value="extended">extended</MenuItem><MenuItem value="all">all</MenuItem>
            </TextField>
            <Box><Button variant="contained" disabled={act.busy} onClick={() => enqueue('optimize', { level }, tx('Optimization queued'))}>{tx('Optimize')}</Button></Box>
          </>
        )}
        {tab === 3 && (
          <>
            <Alert severity="info">{tx('Dynamic INT8 quantization: weights become 8-bit, activations are quantized at run time. A new version is created and benchmarked against the original.')}</Alert>
            <TextField select size="small" label={tx('Weight type')} value={wtype} onChange={(e) => setWtype(e.target.value)} sx={{ width: 220 }}>
              <MenuItem value="uint8">uint8</MenuItem><MenuItem value="int8">int8</MenuItem>
            </TextField>
            <Box><Button variant="contained" disabled={act.busy} onClick={() => enqueue('quantize', { mode: 'dynamic', weight_type: wtype }, tx('Quantization queued'))}>{tx('Quantize')}</Button></Box>
          </>
        )}
        <JobProgress jobId={jobId} onDone={(j) => { if (j.result && j.result.provider) setInferOut(j); if (onChanged) onChanged(); }} />
      </Stack>
    </Box>
  );
}
