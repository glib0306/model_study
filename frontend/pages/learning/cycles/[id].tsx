import React, { useState } from 'react';
import { useRouter } from 'next/router';
import { Alert, Box, Button, Checkbox, FormControlLabel, Grid, Stack, Step, StepLabel, Stepper } from '@mui/material';
import { A, api, ConfirmDialog, DataTable, ErrorBox, fmtDate, fmtNum, KeyValues, PageHeader, Section, StatusChip, useApi, useInterval } from '../../../components/kit';
import { useTx } from '../../../lib/ui-text';
import { useSession } from '../../../lib/session';

const STEPS = ['building_dataset', 'training', 'evaluating', 'awaiting_approval', 'approved'];

export default function CycleDetail() {
  const tx = useTx();
  const { can } = useSession();
  const router = useRouter();
  const id = router.query.id as string | undefined;
  const { data, error, reload } = useApi<any>(id ? `/learning/cycles/${id}` : null);
  useInterval(reload, data && ['building_dataset', 'training', 'evaluating'].includes(data.cycle.status) ? 2000 : null);
  const [decide, setDecide] = useState<'approve' | 'reject' | null>(null);
  const [override, setOverride] = useState(false);
  if (!data) return <ErrorBox error={error} />;
  const c = data.cycle;
  const cmp = data.evaluation && data.evaluation.regression;
  const cand = data.evaluation && data.evaluation.results && data.evaluation.results.candidate;
  const base = data.evaluation && data.evaluation.results && data.evaluation.results.baseline;
  const active = STEPS.indexOf(c.status);

  return (
    <Stack spacing={2}>
      <PageHeader title={`${tx('Learning cycle')} #${c.id}: ${c.name}`} subtitle={<StatusChip status={c.status} />}>
        {can('learning.approve') && c.status === 'awaiting_approval' && <Button variant="contained" color="success" onClick={() => setDecide('approve')}>{tx('Approve')}</Button>}
        {can('learning.approve') && ['awaiting_approval', 'failed'].includes(c.status) && <Button color="error" onClick={() => setDecide('reject')}>{tx('Reject')}</Button>}
      </PageHeader>
      <Stepper activeStep={active < 0 ? 0 : active} alternativeLabel>
        {STEPS.map((s) => <Step key={s} completed={c.status === 'approved' || STEPS.indexOf(s) < active}><StepLabel error={c.status === 'failed' && STEPS.indexOf(s) === Math.max(0, active)}>{tx(s)}</StepLabel></Step>)}
      </Stepper>
      {c.status === 'failed' && <Alert severity="error">{tx('The cycle failed. Check the events below and the related job log.')}</Alert>}
      {c.status === 'rejected' && <Alert severity="info">{tx('Rejected. Its feedback was returned to the pool.')}</Alert>}
      {cmp && (cmp.passed ? <Alert severity="success">{tx('No regression against the baseline in any language.')}</Alert>
        : <Alert severity="warning">{tx('Regression against the baseline')}: {cmp.regressions.map((r: any) => `${r.scope} ${r.metric} ${fmtNum(r.delta)}`).join('; ')}</Alert>)}
      <Grid container spacing={2}>
        <Grid item xs={12} md={5}>
          <Section title={tx('Cycle')}>
            <KeyValues items={[
              [tx('Baseline'), <A key="b" href={`/models/versions/${c.baseline_version_id}`}>#{c.baseline_version_id}</A>],
              [tx('Base dataset version'), <A key="d" href={`/datasets/versions/${c.base_dataset_version_id}`}>#{c.base_dataset_version_id}</A>],
              [tx('Learning dataset version'), c.learning_dataset_version_id && <A href={`/datasets/versions/${c.learning_dataset_version_id}`}>#{c.learning_dataset_version_id}</A>],
              [tx('Training run'), c.training_run_id && <A href={`/training/runs/${c.training_run_id}`}>#{c.training_run_id}</A>],
              [tx('Candidate'), c.candidate_version_id && <A href={`/models/versions/${c.candidate_version_id}`}>#{c.candidate_version_id}</A>],
              [tx('Evaluation'), c.candidate_evaluation_id && <A href={`/evaluation/${c.candidate_evaluation_id}`}>#{c.candidate_evaluation_id}</A>],
              [tx('Mode'), c.summary && tx(c.summary.mode)], [tx('Feedback items'), c.summary && c.summary.feedback_count],
              [tx('Created'), `${fmtDate(c.created_at)} ${c.username || ''}`],
            ]} />
          </Section>
        </Grid>
        <Grid item xs={12} md={7}>
          {cand && (
            <Section title={tx('Candidate vs baseline')}>
              <DataTable rows={['*', ...Object.keys(cand.per_language || {}).sort()].map((l) => {
                const cm = l === '*' ? cand.overall : cand.per_language[l];
                const bm = base ? (l === '*' ? base.overall : base.per_language[l]) : null;
                return { l, n: cm && cm.support, cand: cm && cm.f1_macro, base: bm && bm.f1_macro, d: cm && bm ? cm.f1_macro - bm.f1_macro : null };
              })} rowKey={(r) => r.l} cols={[
                { key: 'l', label: tx('Language'), render: (r) => (r.l === '*' ? tx('overall') : r.l) }, { key: 'n', label: 'n', align: 'right' },
                { key: 'base', label: `${tx('Baseline')} F1`, align: 'right' }, { key: 'cand', label: `${tx('Candidate')} F1`, align: 'right' },
                { key: 'd', label: tx('Change'), align: 'right', render: (r) => (r.d === null ? '' : `${r.d >= 0 ? '+' : ''}${fmtNum(r.d)}`) },
              ]} />
            </Section>
          )}
        </Grid>
      </Grid>
      <Section title={tx('Events')}>
        <DataTable rows={data.events} rowKey={(_r, i) => i} cols={[{ key: 'created_at', label: tx('Time'), render: (e) => fmtDate(e.created_at) }, { key: 'event', label: tx('Event'), render: (e) => tx(e.event) },
          { key: 'comment', label: tx('Comment') }, { key: 'username', label: tx('User') }]} />
      </Section>
      <Section title={tx('Feedback in this cycle')}>
        <DataTable rows={data.feedback} cols={[{ key: 'input_text', label: tx('Input text') }, { key: 'language_code', label: tx('Language') }, { key: 'predicted_label', label: tx('Predicted') }, { key: 'correct_label', label: tx('Correct') }]} />
      </Section>
      <ConfirmDialog open={decide === 'approve'} onClose={() => setDecide(null)} title={tx('Approve candidate')} commentLabel={tx('Comment')} commentRequired={cmp && !cmp.passed}
        body={cmp && !cmp.passed ? <Box><Alert severity="warning">{tx('The candidate regressed. Approving needs an explicit override and a reason (10+ characters).')}</Alert>
          <FormControlLabel label={tx('Override the regression check')} control={<Checkbox checked={override} onChange={(e) => setOverride(e.target.checked)} />} /></Box> : tx('The candidate becomes APPROVED and can be deployed. The baseline stays available for rollback.')}
        onConfirm={async (comment) => { await api(`/learning/cycles/${c.id}/approve`, { method: 'POST', body: { comment: comment || undefined, override_regression: override } }); reload(); }} />
      <ConfirmDialog open={decide === 'reject'} onClose={() => setDecide(null)} title={tx('Reject candidate')} commentLabel={tx('Reason')} commentRequired danger
        onConfirm={async (comment) => { await api(`/learning/cycles/${c.id}/reject`, { method: 'POST', body: { comment } }); reload(); }} />
    </Stack>
  );
}
