import React, { useState } from 'react';
import { useRouter } from 'next/router';
import { Box, Button, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow } from '@mui/material';
import { A, ErrorBox, fmtBytes, fmtNum, PageHeader, StatusChip, useApi } from '../../components/kit';
import { ModelVersionSelect } from '../../components/pickers';
import { useTx } from '../../lib/ui-text';

export default function CompareModels() {
  const tx = useTx();
  const router = useRouter();
  const ids = String(router.query.ids || '').split(',').filter(Boolean);
  const [add, setAdd] = useState<number | ''>('');
  const { data, error } = useApi<{ versions: any[] }>(ids.length >= 2 ? `/models/compare?ids=${ids.join(',')}` : null);
  const setIds = (next: string[]) => router.replace(`/models/compare?ids=${next.join(',')}`);

  const vs = data ? data.versions : [];
  const metricNames = Array.from(new Set(vs.flatMap((v) => (v.evaluation ? v.evaluation.metrics.filter((m: any) => m.language_code === '*').map((m: any) => m.name) : []))));
  const langs = Array.from(new Set(vs.flatMap((v) => (v.evaluation ? v.evaluation.metrics.filter((m: any) => m.language_code !== '*').map((m: any) => m.language_code) : [])))).sort();
  const metric = (v: any, lang: string, name: string) => { const m = v.evaluation && v.evaluation.metrics.find((x: any) => x.language_code === lang && x.name === name); return m ? m.value : null; };
  const best = (vals: Array<number | null>, higher = true) => { const n = vals.filter((x): x is number => x !== null); return n.length ? (higher ? Math.max(...n) : Math.min(...n)) : null; };
  const row = (label: string, cells: React.ReactNode[]) => <TableRow key={label}><TableCell sx={{ color: 'text.secondary' }}>{label}</TableCell>{cells.map((c, i) => <TableCell key={i}>{c}</TableCell>)}</TableRow>;
  const numRow = (label: string, vals: Array<number | null>, higher = true, digits = 4) => {
    const b = best(vals, higher);
    return row(label, vals.map((x) => <span style={{ fontWeight: x !== null && x === b && vals.length > 1 ? 700 : 400 }}>{fmtNum(x, digits)}</span>));
  };

  return (
    <Stack spacing={2}>
      <PageHeader title={tx('Model Comparison')} subtitle={tx('Best value in each row is bold. Metrics come from each version\'s latest evaluation; compare only evaluations on the same data.')} />
      <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
        <ModelVersionSelect label={tx('Add version')} value={add} onChange={(id) => setAdd(id)} />
        <Button disabled={!add} onClick={() => { if (add) setIds(Array.from(new Set([...ids, String(add)])).slice(-6)); setAdd(''); }}>{tx('Add')}</Button>
        {ids.length > 0 && <Button onClick={() => setIds([])}>{tx('Clear')}</Button>}
      </Box>
      <ErrorBox error={ids.length < 2 ? tx('Pick at least two versions') : error} />
      {vs.length > 0 && (
        <TableContainer component={Paper} variant="outlined">
          <Table size="small">
            <TableHead><TableRow><TableCell />{vs.map((v) => <TableCell key={v.id}><A href={`/models/versions/${v.id}`}>{v.modelName} v{v.versionNo} #{v.id}</A></TableCell>)}</TableRow></TableHead>
            <TableBody>
              {row(tx('Lifecycle'), vs.map((v) => <StatusChip status={v.lifecycle} />))}
              {row(tx('Format'), vs.map((v) => v.format))}
              {row(tx('Source'), vs.map((v) => tx(v.source)))}
              {row(tx('Size'), vs.map((v) => fmtBytes(v.sizeBytes)))}
              {row(tx('Languages'), vs.map((v) => v.languages.join(', ')))}
              {row(tx('Evaluation data'), vs.map((v) => (v.evaluation ? `dataset v#${v.evaluation.dataset_version_id} / ${v.evaluation.split}` : '-')))}
              {metricNames.map((n) => numRow(`${n} (${tx('overall')})`, vs.map((v) => metric(v, '*', n)), !/loss|rmse|mae|error/.test(n)))}
              {langs.map((l) => numRow(`accuracy (${l})`, vs.map((v) => metric(v, l, 'accuracy'))))}
              {numRow(`${tx('Latency')} p50 ms`, vs.map((v) => (v.benchmark ? v.benchmark.latency_p50_ms : null)), false, 2)}
              {numRow(`${tx('Items/s')}`, vs.map((v) => (v.benchmark ? v.benchmark.throughput_per_s : null)), true, 1)}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </Stack>
  );
}
