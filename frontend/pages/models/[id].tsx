import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { Box, Button, Stack, TextField } from '@mui/material';
import { A, api, ConfirmDialog, DataTable, ErrorBox, fmtBytes, fmtDate, KeyValues, PageHeader, Section, StatusChip, useAction, useApi } from '../../components/kit';
import { useTx } from '../../lib/ui-text';
import { useSession } from '../../lib/session';

export default function ModelDetail() {
  const tx = useTx();
  const { can } = useSession();
  const router = useRouter();
  const id = router.query.id as string | undefined;
  const { data, error, reload } = useApi<{ model: any; versions: any[] }>(id ? `/models/${id}` : null);
  const act = useAction();
  const [edit, setEdit] = useState<{ description: string; task: string; family: string; license: string; documentation: string } | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  useEffect(() => {
    if (data) setEdit({ description: data.model.description || '', task: data.model.task || '', family: data.model.family || '', license: data.model.license || '', documentation: data.model.documentation || '' });
  }, [data]);

  if (!data) return <ErrorBox error={error} />;
  const m = data.model;
  return (
    <Stack spacing={2}>
      <PageHeader title={m.name} subtitle={<StatusChip status={m.status} />}>
        {can('models.read') && data.versions.length >= 2 && <Button href={`/models/compare?ids=${data.versions.slice(0, 2).map((v) => v.id).join(',')}`}>{tx('Compare latest two')}</Button>}
        {can('models.delete') && m.status === 'active' && <Button color="error" onClick={() => setArchiveOpen(true)}>{tx('Archive')}</Button>}
      </PageHeader>
      {act.view}
      <Section title={tx('Versions')}>
        <DataTable rows={data.versions} cols={[
          { key: 'version_no', label: tx('Version'), render: (v) => <A href={`/models/versions/${v.id}`}>v{v.version_no} (#{v.id})</A> },
          { key: 'lifecycle', label: tx('Lifecycle'), render: (v) => <StatusChip status={v.lifecycle} /> },
          { key: 'format', label: tx('Format') },
          { key: 'source', label: tx('Source'), render: (v) => tx(v.source) },
          { key: 'framework', label: tx('Framework'), render: (v) => `${v.framework || ''} ${v.framework_version || ''}` },
          { key: 'size_bytes', label: tx('Size'), render: (v) => fmtBytes(v.size_bytes), align: 'right' },
          { key: 'training_capability', label: tx('Training') },
          { key: 'created_at', label: tx('Created'), render: (v) => `${fmtDate(v.created_at)} ${v.created_by || ''}` },
        ]} />
      </Section>
      {edit && (
        <Section title={tx('Model card')} actions={can('models.import') && (
          <Button variant="contained" size="small" disabled={act.busy} onClick={() => act.run(async () => {
            await api(`/models/${m.id}`, { method: 'PATCH', body: { description: edit.description || null, task: edit.task || null, family: edit.family || null, license: edit.license || null, documentation: edit.documentation || null } });
            reload();
          }, tx('Saved'))}>{tx('Save')}</Button>)}>
          <Stack spacing={2}>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              <TextField size="small" label={tx('Task')} value={edit.task} onChange={(e) => setEdit({ ...edit, task: e.target.value })} />
              <TextField size="small" label={tx('Family')} value={edit.family} onChange={(e) => setEdit({ ...edit, family: e.target.value })} />
              <TextField size="small" label={tx('License')} value={edit.license} onChange={(e) => setEdit({ ...edit, license: e.target.value })} />
            </Box>
            <TextField size="small" multiline minRows={2} label={tx('Description')} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} />
            <TextField size="small" multiline minRows={4} label={tx('Documentation')} value={edit.documentation} onChange={(e) => setEdit({ ...edit, documentation: e.target.value })} />
            <KeyValues items={[[tx('Owner'), m.owner], [tx('Created'), fmtDate(m.created_at)], [tx('Updated'), fmtDate(m.updated_at)]]} />
          </Stack>
        </Section>
      )}
      <ConfirmDialog open={archiveOpen} onClose={() => setArchiveOpen(false)} danger title={tx('Archive model')} confirmLabel={tx('Archive')}
        body={tx('All versions become RETIRED. Files stay in storage so lineage, evaluations and backups remain valid.')}
        onConfirm={async () => { await api(`/models/${m.id}`, { method: 'DELETE' }); reload(); }} />
    </Stack>
  );
}
