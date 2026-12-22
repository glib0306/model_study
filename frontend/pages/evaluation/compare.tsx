import React from 'react';
import { useRouter } from 'next/router';
import { Alert, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow } from '@mui/material';
import { A, ErrorBox, fmtNum, PageHeader, useApi } from '../../components/kit';
import { useTx } from '../../lib/ui-text';

export default function CompareEvaluations() {
  const tx = useTx();
  const router = useRouter();
  const ids = String(router.query.ids || '');
  const { data, error } = useApi<any>(ids.split(',').filter(Boolean).length >= 2 ? `/evaluations/compare?ids=${ids}` : null);
  if (!data) return <Stack spacing={2}><PageHeader title={tx('Compare evaluations')} /><ErrorBox error={error || tx('Pick at least two evaluations on the Model Evaluation page')} /></Stack>;
  const evs: any[] = data.evaluations;
  const rows: Array<{ lang: string; name: string; vals: Array<number | undefined> }> = [];
  for (const lang of Object.keys(data.metrics).sort((a, b) => (a === '*' ? -1 : b === '*' ? 1 : a.localeCompare(b)))) {
    for (const name of Object.keys(data.metrics[lang]).filter((n) => ['accuracy', 'f1_macro', 'rmse', 'mae', 'r2', 'precision_macro', 'recall_macro'].includes(n))) {
      rows.push({ lang, name, vals: evs.map((e) => data.metrics[lang][name][e.id]) });
    }
  }
  return (
    <Stack spacing={2}>
      <PageHeader title={tx('Compare evaluations')} subtitle={tx('Best value in each row is bold.')} />
      {data.note && <Alert severity="warning">{tx(data.note)}</Alert>}
      <TableContainer component={Paper} variant="outlined">
        <Table size="small">
          <TableHead><TableRow><TableCell>{tx('Language')}</TableCell><TableCell>{tx('Metric')}</TableCell>
            {evs.map((e) => <TableCell key={e.id} align="right"><A href={`/evaluation/${e.id}`}>#{e.id} {e.model_name}</A></TableCell>)}</TableRow></TableHead>
          <TableBody>
            {rows.map((r) => {
              const nums = r.vals.filter((v): v is number => typeof v === 'number');
              const lower = ['rmse', 'mae'].includes(r.name);
              const best = nums.length ? (lower ? Math.min(...nums) : Math.max(...nums)) : null;
              return (
                <TableRow key={`${r.lang}-${r.name}`}>
                  <TableCell>{r.lang === '*' ? tx('overall') : r.lang}</TableCell><TableCell>{r.name}</TableCell>
                  {r.vals.map((v, i) => <TableCell key={i} align="right" sx={{ fontWeight: v === best && nums.length > 1 ? 700 : 400 }}>{fmtNum(v)}</TableCell>)}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
    </Stack>
  );
}
