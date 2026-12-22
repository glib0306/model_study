import React, { useEffect, useState } from 'react';
import { Alert, Box, Button, Stack, Switch, TextField, Typography } from '@mui/material';
import { api, DataTable, ErrorBox, fmtBytes, fmtDate, KeyValues, PageHeader, Section, useAction, useApi } from '../../components/kit';
import { useTx } from '../../lib/ui-text';

interface Setting { key: string; value: unknown; default: unknown; updatedBy: string | null; updatedAt: string | null }

const HELP: Record<string, string> = {
  'monitoring.alerts': 'Alert thresholds for the hardware monitor.',
  'approval.requireEvaluation': 'A model version needs a finished evaluation before it can be approved.',
  'approval.regressionThreshold': 'A learning cycle whose new model scores lower than the current one by more than this needs an override.',
  'deployment.requireApproval': 'New deployments wait for a second person to approve them.',
  'drift.psiThreshold': 'Population stability index that raises a drift warning.',
  'learning.minFeedbackForCycle': 'Accepted feedback items needed before a learning cycle can start.',
  'retention.jobLogDays': 'Days to keep job logs.',
  'retention.monitoringDays': 'Days to keep hardware samples.',
};

/** An editor that keeps the value's JSON type: switch, number, or one number field per key of an object. */
function SettingEditor({ s, onSave, busy }: { s: Setting; onSave: (v: unknown) => void; busy: boolean }) {
  const tx = useTx();
  const [draft, setDraft] = useState<any>(s.value);
  useEffect(() => { setDraft(s.value); }, [s.value]);
  const changed = JSON.stringify(draft) !== JSON.stringify(s.value);
  let editor: React.ReactNode;
  if (typeof s.default === 'boolean') {
    editor = <Switch checked={!!draft} onChange={(e) => setDraft(e.target.checked)} inputProps={{ 'aria-label': s.key }} />;
  } else if (typeof s.default === 'number') {
    editor = <TextField size="small" type="number" value={draft} onChange={(e) => setDraft(e.target.value === '' ? '' : Number(e.target.value))} sx={{ width: 140 }} inputProps={{ 'aria-label': s.key, step: 'any' }} />;
  } else if (s.default && typeof s.default === 'object') {
    editor = (
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
        {Object.keys(s.default as object).map((k) => (
          <TextField key={k} size="small" type="number" label={k} value={draft ? draft[k] : ''} sx={{ width: 130 }} inputProps={{ step: 'any' }}
            onChange={(e) => setDraft({ ...draft, [k]: e.target.value === '' ? '' : Number(e.target.value) })} />
        ))}
      </Box>
    );
  } else {
    editor = <TextField size="small" value={String(draft)} onChange={(e) => setDraft(e.target.value)} />;
  }
  const bad = typeof s.default === 'number' ? typeof draft !== 'number' || !Number.isFinite(draft)
    : s.default && typeof s.default === 'object' ? Object.values(draft || {}).some((v) => typeof v !== 'number' || !Number.isFinite(v as number)) : false;
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
      {editor}
      <Button size="small" variant="contained" disabled={!changed || bad || busy} onClick={() => onSave(draft)}>{tx('Save')}</Button>
      {JSON.stringify(s.value) !== JSON.stringify(s.default) && <Button size="small" disabled={busy} onClick={() => onSave(s.default)}>{tx('Reset to default')}</Button>}
    </Box>
  );
}

export default function SystemSettings() {
  const tx = useTx();
  const settings = useApi<{ settings: Setting[]; runtime: Record<string, unknown> }>('/admin/settings');
  const storage = useApi<{ root: string; dirs: Array<{ dir: string; bytes: number }> }>('/admin/storage');
  const notes = useApi<{ notifications: Array<{ id: number; level: string; title: string; body: string | null; link: string | null; created_at: string }> }>('/notifications');
  const act = useAction();
  const save = (key: string, value: unknown) => act.run(async () => {
    await api(`/admin/settings/${encodeURIComponent(key)}`, { method: 'PUT', body: { value } }); settings.reload();
  }, tx('Saved'));
  const total = storage.data ? storage.data.dirs.reduce((n, d) => n + d.bytes, 0) : 0;
  const rt = settings.data ? settings.data.runtime : null;

  return (
    <Stack spacing={2}>
      <PageHeader title={tx('System Settings')} subtitle={tx('Policy settings take effect at once. Each change is written to the audit log.')} />
      {act.view}
      <ErrorBox error={settings.error} />
      <Section title={tx('Policies')}>
        <DataTable rows={settings.data ? settings.data.settings : null} rowKey={(s) => s.key} cols={[
          { key: 'key', label: tx('Setting'), render: (s) => (<Box><Typography variant="body2" sx={{ fontFamily: 'monospace' }}>{s.key}</Typography>
            <Typography variant="caption" color="text.secondary">{tx(HELP[s.key] || '')}</Typography></Box>) },
          { key: 'value', label: tx('Value'), render: (s) => <SettingEditor s={s} busy={act.busy} onSave={(v) => save(s.key, v)} /> },
          { key: 'updated', label: tx('Last change'), render: (s) => (s.updatedAt ? `${fmtDate(s.updatedAt)} (${s.updatedBy || '?'})` : tx('default')) },
        ]} />
      </Section>
      {rt && (
        <Section title={tx('Runtime configuration')}>
          <Alert severity="info" sx={{ mb: 1 }}>{tx('These come from backend/.env and need a backend restart to change.')}</Alert>
          <KeyValues items={[
            [tx('Storage root'), String(rt.storageRoot)], [tx('Python'), String(rt.pythonExe)],
            [tx('Parallel CPU jobs'), String(rt.maxCpuJobs)], [tx('Parallel GPU jobs'), String(rt.maxGpuJobs)],
            [tx('GPU jobs enabled'), rt.gpuEnabled ? tx('yes') : tx('no')], [tx('VRAM reserve (MB)'), String(rt.vramReserveMb)],
            [tx('Upload limit (MB)'), String(rt.uploadMaxMb)],
          ]} />
        </Section>
      )}
      <Section title={tx('Storage')} actions={<Button size="small" disabled={act.busy} onClick={() => act.run(async () => {
        const r = await api<{ removed: number }>('/admin/storage/clean-temporary', { method: 'POST', body: {} });
        storage.reload();
        return r;
      }, tx('Temporary files older than one day were removed'))}>{tx('Clean temporary files')}</Button>}>
        <ErrorBox error={storage.error} />
        {storage.data && <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>{storage.data.root} · {tx('total')} {fmtBytes(total)}</Typography>}
        <DataTable rows={storage.data ? storage.data.dirs : null} rowKey={(d) => d.dir} cols={[
          { key: 'dir', label: tx('Folder') },
          { key: 'bytes', label: tx('Size'), align: 'right', render: (d) => fmtBytes(d.bytes) },
          { key: 'share', label: tx('Share'), align: 'right', render: (d) => (total ? `${((d.bytes / total) * 100).toFixed(1)}%` : '') },
        ]} />
      </Section>
      <Section title={tx('Recent notifications')}>
        <DataTable rows={notes.data ? notes.data.notifications.slice(0, 30) : null} empty={tx('No notifications')} cols={[
          { key: 'created_at', label: tx('Time'), render: (n) => fmtDate(n.created_at) },
          { key: 'level', label: tx('Level'), render: (n) => <Alert severity={(['success', 'info', 'warning', 'error'].includes(n.level) ? n.level : 'info') as any} icon={false} sx={{ py: 0, px: 1 }}>{tx(n.level)}</Alert> },
          { key: 'title', label: tx('Message'), render: (n) => (n.link ? <a href={n.link}>{n.title}</a> : n.title) },
        ]} />
      </Section>
    </Stack>
  );
}
