import React, { useState } from 'react';
import { Box, Button, Grid, LinearProgress, List, ListItemButton, ListItemText, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { api, DataTable, ErrorBox, FilePicker, fmtBytes, fmtDate, fmtNum, JobProgress, PageHeader, Section, StatusChip, uploadFile, useAction, useApi } from '../components/kit';
import { useTx } from '../lib/ui-text';
import { useSession } from '../lib/session';

export default function KnowledgeManager() {
  const tx = useTx();
  const { can } = useSession();
  const sources = useApi<{ sources: any[] }>('/knowledge/sources');
  const [sourceId, setSourceId] = useState<number | null>(null);
  const docs = useApi<{ source: any; documents: any[] }>(sourceId ? `/knowledge/sources/${sourceId}/documents` : null);
  const act = useAction();
  const [src, setSrc] = useState({ name: '', category: '', required_permission: '' });
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [jobId, setJobId] = useState<number | null>(null);
  const [q, setQ] = useState('');
  const [lang, setLang] = useState('');
  const [hits, setHits] = useState<any | null>(null);
  const manage = can('knowledge.manage');

  return (
    <Stack spacing={2}>
      <PageHeader title={tx('Knowledge Manager')} subtitle={tx('Approved documents are chunked and searchable offline in every supported language (BM25 with CJK bigrams).')} />
      {act.view}
      <Section title={tx('Search')}>
        <Stack spacing={1.5}>
          <Box sx={{ display: 'flex', gap: 1 }}>
            <TextField size="small" label={tx('Query')} value={q} onChange={(e) => setQ(e.target.value)} sx={{ flexGrow: 1 }}
              onKeyDown={(e) => { if (e.key === 'Enter' && q.trim()) act.run(async () => setHits(await api(`/knowledge/search?q=${encodeURIComponent(q)}${lang ? `&language=${lang}` : ''}`))); }} />
            <TextField select size="small" label={tx('Language')} value={lang} onChange={(e) => setLang(e.target.value)} sx={{ minWidth: 110 }}>
              {['', 'en', 'zh-CN', 'zh-TW', 'ko', 'ru'].map((l) => <MenuItem key={l} value={l}>{l || tx('Any')}</MenuItem>)}
            </TextField>
            <Button variant="contained" disabled={!q.trim()} onClick={() => act.run(async () => setHits(await api(`/knowledge/search?q=${encodeURIComponent(q)}${lang ? `&language=${lang}` : ''}`)))}>{tx('Search')}</Button>
          </Box>
          {hits && <Typography variant="caption" color="text.secondary">{tx('{n} results from {m} indexed chunks', { n: hits.hits.length, m: hits.indexed })}</Typography>}
          {hits && hits.hits.map((h: any) => (
            <Paper key={h.chunkId} variant="outlined" sx={{ p: 1.5 }}>
              <Typography variant="caption" color="text.secondary">{h.source} · {h.title} v{h.version} · {h.language} · {tx('score')} {fmtNum(h.score, 2)}</Typography>
              <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', mt: 0.5 }} lang={h.language || undefined}>{h.text}</Typography>
            </Paper>
          ))}
        </Stack>
      </Section>
      <Grid container spacing={2}>
        <Grid item xs={12} md={3}>
          <Section title={tx('Sources')}>
            <ErrorBox error={sources.error} />
            <List dense>
              {sources.data && sources.data.sources.map((s) => (
                <ListItemButton key={s.id} selected={s.id === sourceId} onClick={() => setSourceId(s.id)}>
                  <ListItemText primary={s.name} secondary={`${s.documents} ${tx('documents')}${s.required_permission ? ` · ${s.required_permission}` : ''}`} />
                </ListItemButton>
              ))}
            </List>
            {manage && (
              <Stack spacing={1} sx={{ mt: 1 }}>
                <TextField size="small" label={tx('New source name')} value={src.name} onChange={(e) => setSrc({ ...src, name: e.target.value })} />
                <TextField size="small" label={tx('Category')} value={src.category} onChange={(e) => setSrc({ ...src, category: e.target.value })} />
                <TextField size="small" label={tx('Required permission (optional)')} value={src.required_permission} onChange={(e) => setSrc({ ...src, required_permission: e.target.value })} />
                <Button disabled={!src.name.trim()} onClick={() => act.run(async () => {
                  const r = await api<{ id: number }>('/knowledge/sources', { method: 'POST', body: { name: src.name, category: src.category || undefined, required_permission: src.required_permission || null } });
                  setSrc({ name: '', category: '', required_permission: '' }); sources.reload(); setSourceId(r.id);
                })}>{tx('Add source')}</Button>
              </Stack>
            )}
          </Section>
        </Grid>
        <Grid item xs={12} md={9}>
          {sourceId && docs.data && (
            <Section title={docs.data.source.name}>
              <Stack spacing={1.5}>
                {manage && (
                  <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                    <FilePicker label={tx('Choose document')} accept=".txt,.md,.tsv,.html,.htm,.pdf,.docx,.csv,.json,.jsonl" onFile={setFile} />
                    <TextField size="small" label={tx('Title (same title = new version)')} value={title} onChange={(e) => setTitle(e.target.value)} />
                    <Button variant="contained" disabled={!file || progress !== null} onClick={async () => {
                      if (!file) return;
                      setProgress(0);
                      await act.run(async () => {
                        const r = await uploadFile<{ jobId: number }>(`/knowledge/sources/${sourceId}/documents?title=${encodeURIComponent(title || file.name)}`, file, setProgress);
                        setJobId(r.jobId); docs.reload();
                      });
                      setProgress(null);
                    }}>{tx('Upload')}</Button>
                  </Box>
                )}
                {progress !== null && <LinearProgress variant="determinate" value={progress * 100} aria-label={tx('Upload progress')} />}
                <JobProgress jobId={jobId} onDone={() => docs.reload()} label={tx('Processing')} />
                <DataTable rows={docs.data.documents} cols={[
                  { key: 'title', label: tx('Title') }, { key: 'version_no', label: tx('Version'), align: 'right' },
                  { key: 'status', label: tx('Status'), render: (d) => <StatusChip status={d.status} /> }, { key: 'language_code', label: tx('Language') },
                  { key: 'chunks', label: tx('Chunks'), align: 'right' }, { key: 'size_bytes', label: tx('Size'), align: 'right', render: (d) => fmtBytes(d.size_bytes) },
                  { key: 'created_at', label: tx('Uploaded'), render: (d) => `${fmtDate(d.created_at)} ${d.username || ''}` },
                  { key: 'actions', label: '', render: (d) => (
                    <Box sx={{ display: 'flex', gap: 0.5 }}>
                      <Button size="small" href={`/api/v1/knowledge/documents/${d.id}/download`}>{tx('Download')}</Button>
                      {manage && d.status === 'pending' && <Button size="small" color="success" onClick={() => act.run(async () => { await api(`/knowledge/documents/${d.id}/approve`, { method: 'POST' }); docs.reload(); })}>{tx('Approve')}</Button>}
                      {manage && d.status === 'pending' && <Button size="small" onClick={() => act.run(async () => { await api(`/knowledge/documents/${d.id}/reject`, { method: 'POST' }); docs.reload(); })}>{tx('Reject')}</Button>}
                      {manage && <Button size="small" color="error" onClick={() => act.run(async () => { await api(`/knowledge/documents/${d.id}`, { method: 'DELETE' }); docs.reload(); })}>{tx('Delete')}</Button>}
                    </Box>) },
                ]} />
              </Stack>
            </Section>
          )}
          {!sourceId && <Typography variant="body2" color="text.secondary">{tx('Pick a source to see its documents.')}</Typography>}
        </Grid>
      </Grid>
    </Stack>
  );
}
