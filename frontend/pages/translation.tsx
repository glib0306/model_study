import React, { useState } from 'react';
import { Alert, Box, Button, MenuItem, Stack, TextField } from '@mui/material';
import { api, ErrorBox, Json, PageHeader, Section, useAction, useApi } from '../components/kit';
import { useTx } from '../lib/ui-text';

export default function TranslationStudio() {
  const tx = useTx();
  const status = useApi<{ available: boolean; deployments: any[]; note: string | null }>('/translation/status');
  const act = useAction();
  const [dep, setDep] = useState<number | ''>('');
  const [text, setText] = useState('');
  const [target, setTarget] = useState('en');
  const [out, setOut] = useState<any>(null);

  return (
    <Stack spacing={2}>
      <PageHeader title={tx('Translation Studio')} subtitle={tx('Translate with a local translation model deployed on this machine. Nothing is sent to the internet.')} />
      <ErrorBox error={status.error} />
      {status.data && !status.data.available && (
        <Alert severity="info">{tx('No translation model is deployed. Import a local translation model (for example an ONNX export of MarianMT or NLLB) with task "translation", evaluate and approve it, deploy it, and it appears here.')}</Alert>
      )}
      {status.data && status.data.available && (
        <Section title={tx('Translate')}>
          <Stack spacing={1.5}>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              <TextField select size="small" label={tx('Model deployment')} value={dep} onChange={(e) => setDep(Number(e.target.value))} sx={{ minWidth: 260 }}>
                {status.data.deployments.map((d) => <MenuItem key={d.id} value={d.id}>{d.name} ({d.model})</MenuItem>)}
              </TextField>
              <TextField select size="small" label={tx('Target language')} value={target} onChange={(e) => setTarget(e.target.value)} sx={{ minWidth: 140 }}>
                {['en', 'zh-CN', 'zh-TW', 'ko', 'ru'].map((l) => <MenuItem key={l} value={l}>{l}</MenuItem>)}
              </TextField>
            </Box>
            <TextField multiline minRows={4} label={tx('Source text (language is detected)')} value={text} onChange={(e) => setText(e.target.value)} />
            <Box><Button variant="contained" disabled={!dep || !text.trim() || act.busy} onClick={() => act.run(async () => setOut(await api('/translation', { method: 'POST', body: { deployment_id: dep, text, target } })))}>{tx('Translate')}</Button></Box>
            {act.view}
            {out && <Box><Alert severity="success">{out.source} → {out.target}</Alert><Json value={out.output} /></Box>}
          </Stack>
        </Section>
      )}
    </Stack>
  );
}
