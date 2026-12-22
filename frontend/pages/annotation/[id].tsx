import React, { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { Alert, Box, Button, Checkbox, Chip, FormControlLabel, MenuItem, Paper, Stack, Tab, Tabs, TextField, Typography } from '@mui/material';
import { api, DataTable, ErrorBox, JobProgress, KeyValues, PageHeader, Section, StatusChip, useAction, useApi } from '../../components/kit';
import { useTx } from '../../lib/ui-text';
import { useSession } from '../../lib/session';

const PAGE = 10;

export default function AnnotationWorkspace() {
  const tx = useTx();
  const { can } = useSession();
  const router = useRouter();
  const id = router.query.id as string | undefined;
  const { data, error, reload } = useApi<any>(id ? `/annotation/tasks/${id}` : null);
  const [tab, setTab] = useState(0);
  const [offset, setOffset] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const items = useApi<any>(id ? `/annotation/tasks/${id}/items?offset=${offset}&limit=${PAGE}${showAll ? '&all=true' : ''}` : null);
  const agreement = useApi<any>(id && tab === 2 ? `/annotation/tasks/${id}/agreement` : null);
  const users = useApi<{ users: any[] }>(can('users.read') && tab === 1 ? '/users?limit=200' : null);
  const act = useAction();
  const [assignee, setAssignee] = useState<number | ''>('');
  const [jobId, setJobId] = useState<number | null>(null);
  const [exportVersion, setExportVersion] = useState<number | null>(null);
  const [requireReview, setRequireReview] = useState(false);
  const [labelColumn, setLabelColumn] = useState('label');
  const [cursor, setCursor] = useState(0);

  const label = useCallback(async (index: number, value: string) => {
    await act.run(async () => {
      await api(`/annotation/tasks/${id}/items/${index}`, { method: 'PUT', body: { label: value } });
      items.reload();
    });
  }, [act, id, items]);

  // Keyboard labelling: 1-9 picks a label for the focused item, j/k move.
  useEffect(() => {
    if (tab !== 0 || !data || !items.data) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'TEXTAREA') return;
      const list = items.data.items;
      if (e.key === 'j') setCursor((c) => Math.min(list.length - 1, c + 1));
      else if (e.key === 'k') setCursor((c) => Math.max(0, c - 1));
      else if (/^[1-9]$/.test(e.key)) {
        const l = data.task.labels[Number(e.key) - 1];
        if (l && list[cursor]) { label(list[cursor].index, l); setCursor((c) => Math.min(list.length - 1, c + 1)); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tab, data, items.data, cursor, label]);

  if (!data) return <ErrorBox error={error} />;
  const t = data.task;
  const reviewer = can('annotation.review');

  return (
    <Stack spacing={2}>
      <PageHeader title={t.name} subtitle={<Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}><StatusChip status={t.status} />
        <Typography variant="body2">{data.completedItems} / {t.item_count} {tx('items complete')}</Typography></Box>}>
        {reviewer && t.status === 'open' && <Button onClick={() => act.run(async () => { await api(`/annotation/tasks/${t.id}/close`, { method: 'POST' }); reload(); })}>{tx('Close task')}</Button>}
      </PageHeader>
      {act.view}
      {t.instructions && <Alert severity="info" sx={{ whiteSpace: 'pre-wrap' }}>{t.instructions}</Alert>}
      <Tabs value={tab} onChange={(_e, v) => setTab(v)}>
        <Tab label={tx('Label')} /><Tab label={tx('Team')} disabled={!reviewer} /><Tab label={tx('Review and export')} disabled={!reviewer} />
      </Tabs>

      {tab === 0 && (
        <Stack spacing={1}>
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
            <Typography variant="body2" color="text.secondary" sx={{ flexGrow: 1 }}>{tx('Keys: 1-9 choose a label for the highlighted item, j / k move.')}</Typography>
            {reviewer && <FormControlLabel label={tx('Show all annotators')} control={<Checkbox checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />} />}
            <Button disabled={offset === 0} onClick={() => { setOffset(Math.max(0, offset - PAGE)); setCursor(0); }}>{tx('Previous')}</Button>
            <Button disabled={!items.data || offset + PAGE >= items.data.total} onClick={() => { setOffset(offset + PAGE); setCursor(0); }}>{tx('Next')}</Button>
          </Box>
          <ErrorBox error={items.error} />
          {items.data && items.data.items.map((it: any, i: number) => {
            const mine = showAll ? null : it.labels[0];
            return (
              <Paper key={it.index} variant="outlined" sx={{ p: 1.5, borderColor: i === cursor ? 'primary.main' : 'divider', borderWidth: i === cursor ? 2 : 1 }} onClick={() => setCursor(i)}>
                <Typography variant="caption" color="text.secondary">#{it.index}</Typography>
                <Typography sx={{ my: 0.5, whiteSpace: 'pre-wrap' }} lang={it.row && it.row.language ? String(it.row.language) : undefined}>{String(it.text ?? '')}</Typography>
                <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', alignItems: 'center' }}>
                  {t.labels.map((l: string, k: number) => {
                    const chosen = it.labels.some((x: any) => x.label === l && (!showAll || x.username));
                    return <Chip key={l} label={`${k + 1}. ${l}`} color={chosen ? 'primary' : 'default'} variant={chosen ? 'filled' : 'outlined'} onClick={() => label(it.index, l)} disabled={t.status !== 'open'} />;
                  })}
                  {showAll && it.labels.map((x: any) => <Chip key={x.id} size="small" variant="outlined" label={`${x.username}: ${x.label} (${tx(x.status)})`} />)}
                  {mine && <StatusChip status={mine.status} />}
                </Box>
              </Paper>
            );
          })}
        </Stack>
      )}

      {tab === 1 && (
        <Section title={tx('Assigned annotators')}>
          <Stack spacing={1.5}>
            <DataTable rows={data.assignees} cols={[
              { key: 'username', label: tx('User') }, { key: 'display_name', label: tx('Name') }, { key: 'labels', label: tx('Labels'), align: 'right' },
              { key: 'rm', label: '', render: (u) => <Button size="small" onClick={() => act.run(async () => { await api(`/annotation/tasks/${t.id}/assign/${u.id}`, { method: 'DELETE' }); reload(); })}>{tx('Remove')}</Button> },
            ]} />
            {users.data && (
              <Box sx={{ display: 'flex', gap: 1 }}>
                <TextField select size="small" label={tx('User')} value={assignee} onChange={(e) => setAssignee(Number(e.target.value))} sx={{ minWidth: 240 }}>
                  {users.data.users.filter((u: any) => u.isActive).map((u: any) => <MenuItem key={u.id} value={u.id}>{u.username} ({u.displayName})</MenuItem>)}
                </TextField>
                <Button disabled={!assignee} onClick={() => act.run(async () => { await api(`/annotation/tasks/${t.id}/assign`, { method: 'POST', body: { user_ids: [assignee] } }); setAssignee(''); reload(); })}>{tx('Assign')}</Button>
              </Box>
            )}
          </Stack>
        </Section>
      )}

      {tab === 2 && (
        <Stack spacing={2}>
          <Section title={tx('Label distribution')}>
            <DataTable rows={data.distribution} rowKey={(r) => `${r.label}-${r.status}`} cols={[{ key: 'label', label: tx('Label') }, { key: 'status', label: tx('Status'), render: (r) => <StatusChip status={r.status} /> }, { key: 'n', label: tx('Count'), align: 'right' }]} />
          </Section>
          <Section title={tx('Agreement')}>
            {agreement.data && (
              <>
                <KeyValues items={[[tx('Items with 2+ labels'), agreement.data.items], [tx('Percent agreement'), agreement.data.percent !== null ? `${agreement.data.percent}%` : '-'], ["Fleiss' kappa", agreement.data.fleissKappa ?? '-']]} />
                {agreement.data.disagreements.length > 0 && <DataTable rows={agreement.data.disagreements} rowKey={(r) => r.index} cols={[{ key: 'index', label: '#' }, { key: 'labels', label: tx('Labels'), render: (r) => r.labels.join(', ') }]} />}
              </>
            )}
          </Section>
          <Section title={tx('Review')}>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>{tx('Accept or reject all labels on the current page of the Label tab (with "Show all annotators" on).')}</Typography>
            <Box sx={{ display: 'flex', gap: 1 }}>
              {(['accepted', 'rejected'] as const).map((d) => (
                <Button key={d} variant="outlined" color={d === 'accepted' ? 'success' : 'error'} disabled={!items.data || act.busy} onClick={() => act.run(async () => {
                  const ids = items.data.items.flatMap((it: any) => it.labels.map((l: any) => l.id));
                  if (!ids.length) throw new Error(tx('No labels on this page'));
                  await api(`/annotation/tasks/${t.id}/review`, { method: 'POST', body: { record_ids: ids, decision: d } });
                  items.reload(); reload();
                }, tx('Saved'))}>{d === 'accepted' ? tx('Accept page') : tx('Reject page')}</Button>
              ))}
            </Box>
          </Section>
          <Section title={tx('Export')}>
            <Stack spacing={1}>
              <Typography variant="body2" color="text.secondary">{tx('Majority vote per item. Ties are skipped. The result is a new labeled dataset version.')}</Typography>
              <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
                <TextField size="small" label={tx('Label column')} value={labelColumn} onChange={(e) => setLabelColumn(e.target.value)} />
                <FormControlLabel label={tx('Only reviewer-accepted labels')} control={<Checkbox checked={requireReview} onChange={(e) => setRequireReview(e.target.checked)} />} />
                <Button variant="contained" disabled={act.busy} onClick={() => act.run(async () => {
                  const r = await api<any>(`/annotation/tasks/${t.id}/export`, { method: 'POST', body: { require_review: requireReview, label_column: labelColumn } });
                  setJobId(r.jobId); setExportVersion(r.versionId);
                }, tx('Export started'))}>{tx('Export')}</Button>
              </Box>
              <JobProgress jobId={jobId} onDone={(j) => { reload(); if (j.status === 'succeeded' && exportVersion) router.push(`/datasets/versions/${exportVersion}`); }} />
              {t.result_dataset_version_id && <Button href={`/datasets/versions/${t.result_dataset_version_id}`}>{tx('Open exported version')}</Button>}
            </Stack>
          </Section>
        </Stack>
      )}
    </Stack>
  );
}
