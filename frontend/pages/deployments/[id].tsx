import React, { useMemo, useState } from 'react';
import { useRouter } from 'next/router';
import { Alert, Box, Button, Grid, Stack, TextField, Typography } from '@mui/material';
import { A, api, ConfirmDialog, DataTable, ErrorBox, fmtDate, fmtNum, Json, KeyValues, PageHeader, Section, StatusChip, useAction, useApi, useInterval } from '../../components/kit';
import LineChart from '../../components/LineChart';
import { useTx } from '../../lib/ui-text';
import { useSession } from '../../lib/session';

export default function DeploymentDetail() {
  const tx = useTx();
  const { can } = useSession();
  const router = useRouter();
  const id = router.query.id as string | undefined;
  const { data, error, reload } = useApi<any>(id ? `/deployments/${id}` : null);
  const health = useApi<any>(id ? `/deployments/${id}/health` : null);
  useInterval(() => { reload(); health.reload(); }, 10000);
  const act = useAction();
  const [input, setInput] = useState('["This phone is excellent", "这部手机太差了", "배터리가 너무 빨리 닳아요"]');
  const [pred, setPred] = useState<any>(null);
  const [rollback, setRollback] = useState(false);
  const [fb, setFb] = useState<{ text: string; predicted: string } | null>(null);
  const [correct, setCorrect] = useState('');

  const charts = useMemo(() => {
    if (!data) return null;
    const pts = data.metrics.map((m: any) => ({ x: new Date(m.window_start).getTime(), m }));
    return {
      latency: [{ name: 'p50', points: pts.map((p: any) => ({ x: p.x, y: p.m.latency_p50_ms })) }, { name: 'p95', points: pts.map((p: any) => ({ x: p.x, y: p.m.latency_p95_ms })) }],
      requests: [{ name: tx('requests'), points: pts.map((p: any) => ({ x: p.x, y: p.m.requests })) }, { name: tx('errors'), points: pts.map((p: any) => ({ x: p.x, y: p.m.errors })) }],
    };
  }, [data, tx]);

  if (!data) return <ErrorBox error={error} />;
  const d = data.deployment;
  const call = (a: string) => act.run(async () => { await api(`/deployments/${d.id}/${a}`, { method: 'POST', body: {} }); reload(); health.reload(); }, tx('Done'));
  const timeFmt = (x: number) => new Date(x).toISOString().slice(11, 16);
  // mars-sklearn services return { labels }, ONNX services return each output by name (sklearn exports name it 'label').
  const predLabels: string[] | null = pred ? (Array.isArray(pred.labels) ? pred.labels : Array.isArray(pred.label) ? pred.label : null) : null;
  let inputs: string[] = [];
  try { const p = JSON.parse(input); if (Array.isArray(p)) inputs = p.map(String); } catch { inputs = []; }

  return (
    <Stack spacing={2}>
      <PageHeader title={`${d.name} #${d.id}`} subtitle={<Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}><StatusChip status={d.status} /><A href={`/models/versions/${d.modelVersionId}`}>{d.modelName} v{d.versionNo}</A></Box>}>
        {can('deployments.approve') && d.status === 'pending_approval' && <Button variant="contained" color="success" onClick={() => call('approve')}>{tx('Approve')}</Button>}
        {can('deployments.manage') && ['approved', 'stopped', 'failed'].includes(d.status) && <Button variant="contained" onClick={() => call('start')}>{tx('Start')}</Button>}
        {can('deployments.manage') && d.status === 'running' && <Button color="error" onClick={() => call('stop')}>{tx('Stop')}</Button>}
        {can('deployments.manage') && d.previousDeploymentId && <Button color="warning" onClick={() => setRollback(true)}>{tx('Roll back')}</Button>}
      </PageHeader>
      {act.view}
      {act.busy && <Alert severity="info">{tx('Starting an inference service can take up to two minutes while the model loads.')}</Alert>}
      {d.lastError && <ErrorBox error={d.lastError} />}
      <Grid container spacing={2}>
        <Grid item xs={12} md={5}>
          <Section title={tx('Service')}>
            <KeyValues items={[[tx('Health'), health.data ? <StatusChip status={health.data.status === 'ok' ? 'running' : health.data.status} /> : ''], [tx('Device'), d.provider],
              [tx('Port'), d.port && `127.0.0.1:${d.port}`], [tx('Format'), d.format], [tx('Replaces'), d.previousDeploymentId && <A href={`/deployments/${d.previousDeploymentId}`}>#{d.previousDeploymentId}</A>],
              [tx('Approved'), d.approvedAt && `${fmtDate(d.approvedAt)} ${d.approvedBy || ''}`], [tx('Started'), fmtDate(d.startedAt)], [tx('Stopped'), fmtDate(d.stoppedAt)],
              [tx('Created'), `${fmtDate(d.createdAt)} ${d.createdBy || ''}`]]} />
            {health.data && health.data.model && <Json value={health.data.model} max={160} />}
          </Section>
        </Grid>
        <Grid item xs={12} md={7}>
          <Section title={tx('Inference test')}>
            <Stack spacing={1}>
              <TextField multiline minRows={3} label={tx('Inputs (JSON list of texts, or object keyed by input name)')} value={input} onChange={(e) => setInput(e.target.value)} inputProps={{ style: { fontFamily: 'monospace', fontSize: 13 } }} />
              <Box><Button variant="contained" disabled={d.status !== 'running' || !can('onnx.run') || act.busy} onClick={() => act.run(async () => {
                let parsed: unknown;
                try { parsed = JSON.parse(input); } catch { throw new Error(tx('Inputs must be valid JSON')); }
                setPred(await api(`/deployments/${d.id}/predict`, { method: 'POST', body: { inputs: parsed } }));
              })}>{tx('Predict')}</Button></Box>
              {predLabels && inputs.length === predLabels.length ? (
                <DataTable rows={inputs.map((t, i) => ({ t, l: predLabels[i] }))} rowKey={(_r, i) => i} cols={[{ key: 't', label: tx('Input') }, { key: 'l', label: tx('Prediction') },
                  { key: 'fb', label: '', render: (r) => <Button size="small" onClick={() => { setFb({ text: r.t, predicted: String(r.l) }); setCorrect(''); }}>{tx('Wrong?')}</Button> }]} />
              ) : pred && <Json value={pred} />}
              {fb && (
                <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
                  <Typography variant="body2">{tx('Correct label for')} “{fb.text.slice(0, 40)}”</Typography>
                  <TextField size="small" value={correct} onChange={(e) => setCorrect(e.target.value)} />
                  <Button disabled={!correct.trim()} onClick={() => act.run(async () => {
                    await api('/learning/feedback', { method: 'POST', body: { deployment_id: d.id, input_text: fb.text, predicted_label: fb.predicted, correct_label: correct } }); setFb(null);
                  }, tx('Feedback recorded'))}>{tx('Send feedback')}</Button>
                </Box>
              )}
            </Stack>
          </Section>
        </Grid>
      </Grid>
      {charts && data.metrics.length > 0 ? (
        <Grid container spacing={2}>
          <Grid item xs={12} md={6}><Section title={tx('Latency (ms)')}><LineChart title={tx('Latency per minute, ms')} series={charts.latency} formatX={timeFmt} xLabel="UTC" /></Section></Grid>
          <Grid item xs={12} md={6}><Section title={tx('Requests')}><LineChart title={tx('Requests and errors per minute')} series={charts.requests} formatX={timeFmt} xLabel="UTC" yMin={0} /></Section></Grid>
        </Grid>
      ) : <Typography variant="body2" color="text.secondary">{tx('Metrics are collected every minute while the service handles requests.')}</Typography>}
      <Section title={tx('Drift')}>
        <DataTable rows={data.drift} rowKey={(_r, i) => i} empty={tx('No drift detected')} cols={[{ key: 'created_at', label: tx('Time'), render: (x) => fmtDate(x.created_at) }, { key: 'kind', label: tx('Kind') },
          { key: 'score', label: 'PSI', align: 'right', render: (x) => fmtNum(x.score, 3) }, { key: 'threshold', label: tx('Threshold'), align: 'right' }]} />
      </Section>
      <Section title={tx('Events')}>
        <DataTable rows={data.events} rowKey={(_r, i) => i} cols={[{ key: 'created_at', label: tx('Time'), render: (e) => fmtDate(e.created_at) }, { key: 'event', label: tx('Event'), render: (e) => tx(e.event) },
          { key: 'username', label: tx('User') }, { key: 'details', label: tx('Details'), render: (e) => (e.details ? <code style={{ fontSize: 12 }}>{JSON.stringify(e.details).slice(0, 200)}</code> : '') }]} />
      </Section>
      <ConfirmDialog open={rollback} onClose={() => setRollback(false)} title={tx('Roll back')} danger confirmLabel={tx('Roll back')}
        body={tx('Starts deployment #{p} again and stops this one.', { p: d.previousDeploymentId })}
        onConfirm={async () => { const r = await api<{ activeDeploymentId: number }>(`/deployments/${d.id}/rollback`, { method: 'POST', body: {} }); router.push(`/deployments/${r.activeDeploymentId}`); }} />
    </Stack>
  );
}
