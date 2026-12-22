import React, { useMemo, useState } from 'react';
import { useRouter } from 'next/router';
import { Box, Button, Checkbox, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { A, DataTable, ErrorBox, fmtBytes, fmtDate, PageHeader, Section, StatusChip, useApi } from '../components/kit';
import { useTx } from '../lib/ui-text';

const LIFECYCLES = ['', 'IMPORTED', 'VALIDATED', 'REGISTERED', 'TRAINED', 'EVALUATED', 'APPROVED', 'DEPLOYED', 'MONITORED', 'RETIRED'];

/** Lineage as columns by generation: roots on the left, derived versions to the right. */
function LineageView({ start }: { start: number }) {
  const tx = useTx();
  const { data, error } = useApi<{ nodes: any[]; edges: any[] }>(`/models/versions/${start}/lineage`);
  const layers = useMemo(() => {
    if (!data) return [];
    const parentsOf = new Map<number, number[]>();
    for (const e of data.edges) if (e.parent) parentsOf.set(e.child, [...(parentsOf.get(e.child) || []), e.parent]);
    const depth = new Map<number, number>();
    const d = (id: number, seen = new Set<number>()): number => {
      if (depth.has(id)) return depth.get(id)!;
      if (seen.has(id)) return 0;
      seen.add(id);
      const ps = parentsOf.get(id) || [];
      const v = ps.length ? Math.max(...ps.map((p) => d(p, seen))) + 1 : 0;
      depth.set(id, v);
      return v;
    };
    const out: any[][] = [];
    for (const n of data.nodes) { const k = d(n.id); (out[k] = out[k] || []).push(n); }
    return out.map((l) => l || []);
  }, [data]);
  if (!data) return <ErrorBox error={error} />;
  const rel = (id: number) => data.edges.filter((e) => e.child === id && e.parent).map((e) => `${e.relation} #${e.parent}`).join(', ');
  return (
    <Box sx={{ display: 'flex', gap: 2, overflowX: 'auto', pb: 1 }}>
      {layers.map((layer, i) => (
        <Stack key={i} spacing={1} sx={{ minWidth: 220 }}>
          <Typography variant="caption" color="text.secondary">{tx('Generation')} {i}</Typography>
          {layer.map((n) => (
            <Box key={n.id} sx={{ border: 2, borderColor: n.id === start ? 'primary.main' : 'divider', borderRadius: 1, p: 1 }}>
              <A href={`/models/versions/${n.id}`}>{n.name} v{n.version_no} #{n.id}</A>
              <Box sx={{ display: 'flex', gap: 0.5, mt: 0.5, alignItems: 'center' }}><StatusChip status={n.lifecycle} /><Typography variant="caption">{n.format}</Typography></Box>
              {rel(n.id) && <Typography variant="caption" color="text.secondary">{rel(n.id)}</Typography>}
            </Box>
          ))}
        </Stack>
      ))}
    </Box>
  );
}

export default function Registry() {
  const tx = useTx();
  const router = useRouter();
  const lineage = router.query.lineage ? Number(router.query.lineage) : null;
  const [lifecycle, setLifecycle] = useState('');
  const [picked, setPicked] = useState<number[]>([]);
  const { data, error } = useApi<{ versions: any[] }>(`/models/versions${lifecycle ? `?lifecycle=${lifecycle}` : ''}`);

  return (
    <Stack spacing={2}>
      <PageHeader title={tx('Model Registry')} subtitle={tx('All versions across models. Pick versions to compare, or open a lineage graph.')}>
        <TextField select size="small" label={tx('Lifecycle')} value={lifecycle} onChange={(e) => setLifecycle(e.target.value)} sx={{ minWidth: 160 }}>
          {LIFECYCLES.map((l) => <MenuItem key={l} value={l}>{l ? tx(l) : tx('Any')}</MenuItem>)}
        </TextField>
        <Button variant="contained" disabled={picked.length < 2} href={`/models/compare?ids=${picked.join(',')}`}>{tx('Compare')} ({picked.length})</Button>
      </PageHeader>
      {lineage && <Section title={`${tx('Lineage')} #${lineage}`}><LineageView start={lineage} /></Section>}
      <ErrorBox error={error} />
      <DataTable rows={data ? data.versions : null} cols={[
        { key: 'pick', label: '', render: (v) => <Checkbox size="small" checked={picked.includes(v.id)} inputProps={{ 'aria-label': `select ${v.label}` }} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, v.id].slice(-6) : p.filter((x) => x !== v.id)))} /> },
        { key: 'label', label: tx('Version'), render: (v) => <A href={`/models/versions/${v.id}`}>{v.model_name} v{v.version_no} #{v.id}</A> },
        { key: 'lifecycle', label: tx('Lifecycle'), render: (v) => <StatusChip status={v.lifecycle} /> },
        { key: 'format', label: tx('Format') }, { key: 'source', label: tx('Source'), render: (v) => tx(v.source) },
        { key: 'languages', label: tx('Languages'), render: (v) => v.languages.join(', ') },
        { key: 'last_evaluation_id', label: tx('Evaluation'), render: (v) => (v.last_evaluation_id ? <A href={`/evaluation/${v.last_evaluation_id}`}>#{v.last_evaluation_id}</A> : '') },
        { key: 'size_bytes', label: tx('Size'), align: 'right', render: (v) => fmtBytes(v.size_bytes) },
        { key: 'lineage', label: '', render: (v) => <Button size="small" onClick={() => router.push(`/registry?lineage=${v.id}`)}>{tx('Lineage')}</Button> },
        { key: 'created_at', label: tx('Created'), render: (v) => fmtDate(v.created_at) },
      ]} />
    </Stack>
  );
}
