import React, { useState } from 'react';
import { Box, Button, Chip, Grid, MenuItem, Stack, Switch, TextField, Typography } from '@mui/material';
import { api, DataTable, ErrorBox, Json, PageHeader, Section, useAction, useApi } from '../../components/kit';
import { useTx } from '../../lib/ui-text';
import { useSession } from '../../lib/session';

export default function LanguageRegistry() {
  const tx = useTx();
  const { can } = useSession();
  const { data, error, reload } = useApi<{ languages: any[] }>('/languages');
  const act = useAction();
  const [text, setText] = useState('這款手機的電池很耐用。This phone is great! 배터리가 오래가요. Отличный телефон.');
  const [out, setOut] = useState<any>(null);
  const [kind, setKind] = useState('word');
  const [form, setForm] = useState('NFKC');
  const [nl, setNl] = useState({ code: '', name: '', native_name: '', script: '' });

  return (
    <Stack spacing={2}>
      <PageHeader title={tx('Language Registry')} subtitle={tx('Languages MARS knows about, how much data and how many models cover each, and offline text tools.')} />
      {act.view}
      <ErrorBox error={error} />
      <DataTable rows={data ? data.languages : null} cols={[
        { key: 'code', label: tx('Code'), render: (l) => <code>{l.code}</code> }, { key: 'name', label: tx('Name') },
        { key: 'native_name', label: tx('Native name'), render: (l) => <span lang={l.code}>{l.native_name}</span> }, { key: 'script', label: tx('Script') },
        { key: 'dataset_versions', label: tx('Dataset versions'), align: 'right' }, { key: 'model_versions', label: tx('Model versions'), align: 'right' },
        { key: 'resources', label: tx('Resources'), align: 'right' },
        { key: 'is_enabled', label: tx('Enabled'), render: (l) => <Switch size="small" checked={l.is_enabled} disabled={!can('languages.manage')} inputProps={{ 'aria-label': `enable ${l.code}` }}
          onChange={(e) => act.run(async () => { await api(`/languages/${l.code}`, { method: 'PATCH', body: { is_enabled: e.target.checked } }); reload(); })} /> },
      ]} />
      {can('languages.manage') && (
        <Section title={tx('Add language')}>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            {(['code', 'name', 'native_name', 'script'] as const).map((k) => <TextField key={k} size="small" label={tx(k)} value={nl[k]} onChange={(e) => setNl({ ...nl, [k]: e.target.value })} />)}
            <Button disabled={!nl.code || !nl.name || !nl.native_name || !nl.script} onClick={() => act.run(async () => { await api('/languages', { method: 'POST', body: nl }); setNl({ code: '', name: '', native_name: '', script: '' }); reload(); })}>{tx('Add')}</Button>
          </Box>
        </Section>
      )}
      <Section title={tx('Text tools')}>
        <Stack spacing={1.5}>
          <TextField multiline minRows={3} label={tx('Text')} value={text} onChange={(e) => setText(e.target.value)} />
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            <Button variant="outlined" onClick={() => act.run(async () => setOut({ kind: 'detect', r: await api('/languages/detect', { method: 'POST', body: { texts: text.split(/(?<=[.!?。！？])\s*/).filter((s) => s.trim()) } }) }))}>{tx('Detect language per sentence')}</Button>
            <TextField select size="small" value={form} onChange={(e) => setForm(e.target.value)} sx={{ width: 110 }} label={tx('Form')}>{['NFC', 'NFD', 'NFKC', 'NFKD'].map((f) => <MenuItem key={f} value={f}>{f}</MenuItem>)}</TextField>
            <Button variant="outlined" onClick={() => act.run(async () => setOut({ kind: 'normalize', r: await api('/languages/normalize', { method: 'POST', body: { text, form } }) }))}>{tx('Normalize')}</Button>
            <TextField select size="small" value={kind} onChange={(e) => setKind(e.target.value)} sx={{ width: 120 }} label={tx('Tokenizer')}>{['word', 'char', 'bigram'].map((f) => <MenuItem key={f} value={f}>{f}</MenuItem>)}</TextField>
            <Button variant="outlined" onClick={() => act.run(async () => setOut({ kind: 'tokenize', r: await api('/languages/tokenize', { method: 'POST', body: { text, kind } }) }))}>{tx('Tokenize')}</Button>
          </Box>
          {out && out.kind === 'detect' && (
            <Grid container spacing={1}>
              {out.r.results.map((d: any, i: number) => (
                <Grid item xs={12} key={i}><Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}><Chip size="small" color="primary" label={d.language} />
                  <Typography variant="caption">{Math.round(d.confidence * 100)}%{d.mixed ? ` · ${tx('mixed scripts')}` : ''}</Typography>
                  <Typography variant="body2">{text.split(/(?<=[.!?。！？])\s*/).filter((s) => s.trim())[i]}</Typography></Box></Grid>
              ))}
            </Grid>
          )}
          {out && out.kind === 'normalize' && <Box><Typography variant="caption">{out.r.changed ? tx('Changed') : tx('No change')} ({out.r.lengthBefore} → {out.r.lengthAfter})</Typography><Json value={out.r.text} /></Box>}
          {out && out.kind === 'tokenize' && <Box><Typography variant="caption">{out.r.count} {tx('tokens')}</Typography>
            <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', mt: 0.5 }}>{out.r.tokens.slice(0, 300).map((t: string, i: number) => <Chip key={i} size="small" variant="outlined" label={t} />)}</Box></Box>}
        </Stack>
      </Section>
    </Stack>
  );
}
