import React, { useState } from 'react';
import { Box, Button, Checkbox, Chip, FormControlLabel, List, ListItemButton, ListItemText, MenuItem, Stack, TextField, Grid, Typography } from '@mui/material';
import { api, DataTable, ErrorBox, fmtDate, PageHeader, Section, useAction, useApi } from '../components/kit';
import { useTx } from '../lib/ui-text';
import { useSession } from '../lib/session';

const SAMPLES = 'This battery lasts two days.\n这款手机的电池可以用两天。\n這款手機的電池可以用兩天。\n이 배터리는 이틀 동안 지속됩니다.\nЭтот аккумулятор держит два дня.';

export default function TokenizerStudio() {
  const tx = useTx();
  const { can } = useSession();
  const list = useApi<{ tokenizers: any[] }>('/tokenizers');
  const [sel, setSel] = useState<number | null>(null);
  const detail = useApi<any>(sel ? `/tokenizers/${sel}` : null);
  const act = useAction();
  const [cfg, setCfg] = useState({ base: 'word', normalize: 'NFKC', lowercase: true, max_length: '', stopwords: '' });
  const [name, setName] = useState('');
  const [samples, setSamples] = useState(SAMPLES);
  const [result, setResult] = useState<any>(null);
  const config = () => ({ base: cfg.base, normalize: cfg.normalize, lowercase: cfg.lowercase, ...(cfg.max_length ? { max_length: Number(cfg.max_length) } : {}),
    ...(cfg.stopwords.trim() ? { stopwords: cfg.stopwords.split(',').map((x) => x.trim()).filter(Boolean) } : {}) });

  return (
    <Stack spacing={2}>
      <PageHeader title={tx('Tokenizer Studio')} subtitle={tx('Define versioned tokenizers and compare how they split text in each language.')} />
      {act.view}
      <Grid container spacing={2}>
        <Grid item xs={12} md={3}>
          <Section title={tx('Tokenizers')}>
            <ErrorBox error={list.error} />
            <List dense>{list.data && list.data.tokenizers.map((t) => <ListItemButton key={t.id} selected={t.id === sel} onClick={() => setSel(t.id)}><ListItemText primary={t.name} secondary={`${t.kind} · v${t.latest_version}`} /></ListItemButton>)}</List>
          </Section>
        </Grid>
        <Grid item xs={12} md={9}>
          <Section title={tx('Configuration')}>
            <Stack spacing={1.5}>
              <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
                <TextField select size="small" label={tx('Base')} value={cfg.base} onChange={(e) => setCfg({ ...cfg, base: e.target.value })} sx={{ width: 130 }}>{['word', 'char', 'bigram'].map((b) => <MenuItem key={b} value={b}>{b}</MenuItem>)}</TextField>
                <TextField select size="small" label={tx('Normalization')} value={cfg.normalize} onChange={(e) => setCfg({ ...cfg, normalize: e.target.value })} sx={{ width: 140 }}>{['NFC', 'NFD', 'NFKC', 'NFKD'].map((b) => <MenuItem key={b} value={b}>{b}</MenuItem>)}</TextField>
                <FormControlLabel label={tx('Lowercase')} control={<Checkbox checked={cfg.lowercase} onChange={(e) => setCfg({ ...cfg, lowercase: e.target.checked })} />} />
                <TextField size="small" type="number" label={tx('Max tokens')} value={cfg.max_length} onChange={(e) => setCfg({ ...cfg, max_length: e.target.value })} sx={{ width: 120 }} />
              </Box>
              <TextField size="small" label={tx('Stopwords (comma separated)')} value={cfg.stopwords} onChange={(e) => setCfg({ ...cfg, stopwords: e.target.value })} />
              {can('languages.manage') && (
                <Box sx={{ display: 'flex', gap: 1 }}>
                  <TextField size="small" label={tx('New tokenizer name')} value={name} onChange={(e) => setName(e.target.value)} />
                  <Button disabled={!name.trim()} onClick={() => act.run(async () => { const r = await api<{ id: number }>('/tokenizers', { method: 'POST', body: { name, config: config() } }); setName(''); list.reload(); setSel(r.id); }, tx('Saved'))}>{tx('Save as new')}</Button>
                  {sel && <Button onClick={() => act.run(async () => { await api(`/tokenizers/${sel}/versions`, { method: 'POST', body: { config: config() } }); detail.reload(); list.reload(); }, tx('Saved'))}>{tx('Save as new version of selected')}</Button>}
                </Box>
              )}
            </Stack>
          </Section>
          <Box sx={{ mt: 2 }}>
            <Section title={tx('Test')}>
              <Stack spacing={1.5}>
                <TextField multiline minRows={4} label={tx('One sample per line')} value={samples} onChange={(e) => setSamples(e.target.value)} />
                <Box><Button variant="contained" disabled={!sel} onClick={() => act.run(async () => setResult(await api(`/tokenizers/${sel}/test`, { method: 'POST', body: { texts: samples.split('\n').filter((x) => x.trim()) } })))}>{tx('Run selected tokenizer')}</Button></Box>
                {result && result.results.map((r: any, i: number) => (
                  <Box key={i}>
                    <Typography variant="caption" color="text.secondary">{r.language} · {r.count} {tx('tokens')} · {r.unique} {tx('unique')}{r.truncated ? ` · ${tx('truncated')}` : ''}</Typography>
                    <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>{r.tokens.map((t: string, j: number) => <Chip key={j} size="small" variant="outlined" label={t} />)}</Box>
                  </Box>
                ))}
              </Stack>
            </Section>
          </Box>
          {detail.data && (
            <Box sx={{ mt: 2 }}>
              <Section title={`${detail.data.tokenizer.name}: ${tx('versions')}`}>
                <DataTable rows={detail.data.versions} cols={[{ key: 'version_no', label: tx('Version') }, { key: 'config', label: tx('Configuration'), render: (v) => <code>{JSON.stringify(v.config)}</code> },
                  { key: 'created_at', label: tx('Created'), render: (v) => `${fmtDate(v.created_at)} ${v.username || ''}` },
                  { key: 'load', label: '', render: (v) => <Button size="small" onClick={() => setCfg({ base: v.config.base, normalize: v.config.normalize, lowercase: v.config.lowercase, max_length: v.config.max_length ? String(v.config.max_length) : '', stopwords: (v.config.stopwords || []).join(', ') })}>{tx('Load')}</Button> }]} />
              </Section>
            </Box>
          )}
        </Grid>
      </Grid>
    </Stack>
  );
}
