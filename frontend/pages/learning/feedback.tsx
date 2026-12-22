import React, { useState } from 'react';
import { Alert, Box, Button, Checkbox, MenuItem, Stack, TextField } from '@mui/material';
import { api, DataTable, ErrorBox, fmtDate, PageHeader, Section, StatusChip, useAction, useApi } from '../../components/kit';
import { ModelVersionSelect } from '../../components/pickers';
import { useTx } from '../../lib/ui-text';
import { useSession } from '../../lib/session';

export default function FeedbackManager() {
  const tx = useTx();
  const { can } = useSession();
  const [status, setStatus] = useState('pending');
  const [language, setLanguage] = useState('');
  const { data, error, reload } = useApi<{ feedback: any[]; counts: Record<string, number> }>(`/learning/feedback?status=${status}${language ? `&language=${language}` : ''}`);
  const act = useAction();
  const [picked, setPicked] = useState<number[]>([]);
  const [label, setLabel] = useState('');
  const [form, setForm] = useState<{ model: number | ''; text: string; predicted: string; correct: string; comment: string }>({ model: '', text: '', predicted: '', correct: '', comment: '' });

  const review = (decision: 'accepted' | 'rejected') => act.run(async () => {
    const r = await api<{ updated: number }>('/learning/feedback/review', { method: 'POST', body: { ids: picked, decision, correct_label: label || undefined } });
    setPicked([]); setLabel(''); reload();
    return r;
  }, tx('Saved'));

  return (
    <Stack spacing={2}>
      <PageHeader title={tx('Feedback Manager')} subtitle={tx('Users report wrong predictions here. Only reviewed and accepted feedback can be learned, and every learning cycle needs approval.')} />
      {act.view}
      <Section title={tx('Report a prediction')}>
        <Stack spacing={1.5}>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            <ModelVersionSelect label={tx('Model version')} value={form.model} onChange={(id) => setForm({ ...form, model: id })} allowEmpty />
            <TextField size="small" label={tx('Predicted label')} value={form.predicted} onChange={(e) => setForm({ ...form, predicted: e.target.value })} />
            <TextField size="small" label={tx('Correct label')} value={form.correct} onChange={(e) => setForm({ ...form, correct: e.target.value })} />
          </Box>
          <TextField size="small" multiline minRows={2} label={tx('Input text')} value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} />
          <TextField size="small" label={tx('Comment')} value={form.comment} onChange={(e) => setForm({ ...form, comment: e.target.value })} />
          <Box><Button variant="contained" disabled={!form.text.trim() || act.busy} onClick={() => act.run(async () => {
            await api('/learning/feedback', { method: 'POST', body: { model_version_id: form.model || undefined, input_text: form.text, predicted_label: form.predicted || undefined, correct_label: form.correct || undefined, comment: form.comment || undefined } });
            setForm({ ...form, text: '', predicted: '', correct: '', comment: '' }); reload();
          }, tx('Feedback recorded'))}>{tx('Submit')}</Button></Box>
        </Stack>
      </Section>
      {can('learning.review') && (
        <Section title={tx('Review queue')} actions={<>
          <TextField select size="small" label={tx('Status')} value={status} onChange={(e) => { setStatus(e.target.value); setPicked([]); }} sx={{ minWidth: 140 }}>
            {['pending', 'accepted', 'rejected', 'learned'].map((s) => <MenuItem key={s} value={s}>{tx(s)} {data && data.counts[s] ? `(${data.counts[s]})` : ''}</MenuItem>)}
          </TextField>
          <TextField select size="small" label={tx('Language')} value={language} onChange={(e) => setLanguage(e.target.value)} sx={{ minWidth: 110 }}>
            {['', 'en', 'zh-CN', 'zh-TW', 'ko', 'ru'].map((s) => <MenuItem key={s} value={s}>{s || tx('Any')}</MenuItem>)}
          </TextField>
        </>}>
          <Stack spacing={1.5}>
            {status === 'pending' && (
              <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                <TextField size="small" label={tx('Set correct label (optional)')} value={label} onChange={(e) => setLabel(e.target.value)} />
                <Button variant="contained" color="success" disabled={!picked.length || act.busy} onClick={() => review('accepted')}>{tx('Accept')} ({picked.length})</Button>
                <Button color="error" disabled={!picked.length || act.busy} onClick={() => review('rejected')}>{tx('Reject')}</Button>
              </Box>
            )}
            {status === 'accepted' && <Alert severity="info">{tx('Accepted feedback waits here until a learning cycle uses it.')}</Alert>}
            <ErrorBox error={error} />
            <DataTable rows={data ? data.feedback : null} cols={[
              { key: 'pick', label: '', render: (f) => (status === 'pending' ? <Checkbox size="small" inputProps={{ 'aria-label': `select ${f.id}` }} checked={picked.includes(f.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, f.id] : p.filter((x) => x !== f.id)))} /> : null) },
              { key: 'input_text', label: tx('Input text'), render: (f) => <span lang={f.language_code || undefined}>{f.input_text}</span> },
              { key: 'language_code', label: tx('Language') }, { key: 'predicted_label', label: tx('Predicted') }, { key: 'correct_label', label: tx('Correct') },
              { key: 'model_version_id', label: tx('Model version'), render: (f) => (f.model_version_id ? `#${f.model_version_id}` : '') },
              { key: 'status', label: tx('Status'), render: (f) => <StatusChip status={f.status} /> }, { key: 'comment', label: tx('Comment') },
              { key: 'created_at', label: tx('Created'), render: (f) => `${fmtDate(f.created_at)} ${f.submitted_by_name || ''}` },
            ]} />
            {status === 'pending' && data && data.feedback.length > 0 && <Box><Button size="small" onClick={() => setPicked(data.feedback.map((f) => f.id))}>{tx('Select all')}</Button></Box>}
          </Stack>
        </Section>
      )}
    </Stack>
  );
}
