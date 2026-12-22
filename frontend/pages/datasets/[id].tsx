import React, { useState } from 'react';
import { useRouter } from 'next/router';
import { Box, Button, Checkbox, LinearProgress, Stack, TextField, Typography } from '@mui/material';
import { A, api, DataTable, ErrorBox, FilePicker, fmtBytes, fmtDate, JobProgress, PageHeader, Section, StatusChip, uploadFile, useAction, useApi } from '../../components/kit';
import { useTx } from '../../lib/ui-text';
import { useSession } from '../../lib/session';

export default function DatasetDetail() {
  const tx = useTx();
  const { can } = useSession();
  const router = useRouter();
  const id = router.query.id as string | undefined;
  const { data, error, reload } = useApi<{ dataset: any; versions: any[] }>(id ? `/datasets/${id}` : null);
  const [file, setFile] = useState<File | null>(null);
  const [cols, setCols] = useState({ text_column: 'text', label_column: 'label', language_column: '' });
  const [progress, setProgress] = useState<number | null>(null);
  const [jobId, setJobId] = useState<number | null>(null);
  const [uploadErr, setUploadErr] = useState<string | null>(null);
  const [merge, setMerge] = useState<number[]>([]);
  const act = useAction();

  if (!data) return <ErrorBox error={error} />;
  const d = data.dataset;
  const doImport = async () => {
    if (!file) return;
    setUploadErr(null); setProgress(0);
    const q = new URLSearchParams(Object.entries(cols).filter(([, v]) => v.trim()) as Array<[string, string]>);
    try {
      const r = await uploadFile<{ versionId: number; profileJobId: number | null }>(`/datasets/${d.id}/import?${q.toString()}`, file, setProgress);
      setJobId(r.profileJobId); reload();
    } catch (e) { setUploadErr((e as Error).message); } finally { setProgress(null); }
  };

  return (
    <Stack spacing={2}>
      <PageHeader title={d.name} subtitle={d.description}>
        {can('datasets.manage') && merge.length >= 2 && (
          <Button variant="contained" disabled={act.busy} onClick={() => act.run(async () => {
            const r = await api<{ jobId: number }>(`/datasets/${d.id}/merge`, { method: 'POST', body: { version_ids: merge, drop_duplicates: true, add_source_column: true } });
            setJobId(r.jobId); setMerge([]); reload();
          })}>{tx('Merge selected')} ({merge.length})</Button>
        )}
      </PageHeader>
      {act.view}
      {can('datasets.manage') && (
        <Section title={tx('Import file')}>
          <Stack spacing={1.5}>
            <Typography variant="body2" color="text.secondary">{tx('CSV, TSV, JSON, JSONL, TXT, XML, XLSX, DOCX, PDF, or a ZIP of media files. UTF-8 text is expected.')}</Typography>
            <FilePicker label={tx('Choose file')} accept=".csv,.tsv,.json,.jsonl,.txt,.xml,.xlsx,.docx,.pdf,.zip" onFile={setFile} />
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              <TextField size="small" label={tx('Text column')} value={cols.text_column} onChange={(e) => setCols({ ...cols, text_column: e.target.value })} />
              <TextField size="small" label={tx('Label column')} value={cols.label_column} onChange={(e) => setCols({ ...cols, label_column: e.target.value })} />
              <TextField size="small" label={tx('Language column (optional)')} value={cols.language_column} onChange={(e) => setCols({ ...cols, language_column: e.target.value })} />
              <Button variant="contained" disabled={!file || progress !== null} onClick={doImport}>{tx('Import')}</Button>
            </Box>
            {progress !== null && <LinearProgress variant="determinate" value={progress * 100} aria-label={tx('Upload progress')} />}
            <ErrorBox error={uploadErr} />
          </Stack>
        </Section>
      )}
      <JobProgress jobId={jobId} onDone={reload} />
      <Section title={tx('Versions')}>
        <DataTable rows={data.versions} cols={[
          { key: 'pick', label: '', render: (v) => (v.status === 'ready' ? <Checkbox size="small" inputProps={{ 'aria-label': `merge v${v.versionNo}` }} checked={merge.includes(v.id)} onChange={(e) => setMerge((m) => (e.target.checked ? [...m, v.id] : m.filter((x) => x !== v.id)))} /> : null) },
          { key: 'versionNo', label: tx('Version'), render: (v) => <A href={`/datasets/versions/${v.id}`}>v{v.versionNo} (#{v.id})</A> },
          { key: 'operation', label: tx('Operation'), render: (v) => tx(v.operation) },
          { key: 'status', label: tx('Status'), render: (v) => <StatusChip status={v.status} /> },
          { key: 'parentVersionId', label: tx('Parent'), render: (v) => (v.parentVersionId ? `#${v.parentVersionId}` : '') },
          { key: 'rowCount', label: tx('Rows'), align: 'right' },
          { key: 'sizeBytes', label: tx('Size'), align: 'right', render: (v) => fmtBytes(v.sizeBytes) },
          { key: 'columns', label: tx('Columns'), render: (v) => [v.textColumn, v.labelColumn, v.languageColumn].filter(Boolean).join(' / ') },
          { key: 'createdAt', label: tx('Created'), render: (v) => `${fmtDate(v.createdAt)} ${v.createdBy || ''}` },
        ]} />
      </Section>
    </Stack>
  );
}
