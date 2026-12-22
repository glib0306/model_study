import React, { useEffect, useState } from 'react';
import { Alert, Box, Chip, Grid, LinearProgress, Paper, Stack, Typography } from '@mui/material';
import { A, DataTable, fmtDate, StatusChip, useApi, useInterval } from '../components/kit';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { useTx } from '../lib/ui-text';

interface Health { status: string; database: string; time: string }
interface Dash {
  models?: { total: number; byLifecycle: Record<string, number>; awaitingApproval: number };
  datasets?: { total: number; versions: number };
  deployments?: { running: number; pendingApproval: number; failed: number };
  learning?: { pendingFeedback: number; cyclesAwaitingApproval: number };
  annotation?: { openTasks: number };
  system?: { latest: any; jobs: { cpu: number; gpu: number }; gpu: { available: boolean; vramFreeMb: number | null } };
  myJobs: Array<{ id: number; type: string; status: string; progress: number; createdAt: string }>;
}

/** A headline number with a link: a stat tile, not a chart. */
function Tile({ label, value, href, sub, warn }: { label: string; value: React.ReactNode; href: string; sub?: React.ReactNode; warn?: boolean }) {
  return (
    <Paper variant="outlined" sx={{ p: 1.5, height: '100%' }}>
      <Typography variant="caption" color="text.secondary">{label}</Typography>
      <Typography variant="h4" color={warn ? 'warning.main' : 'text.primary'}>{value}</Typography>
      {sub && <Typography variant="caption" color="text.secondary" component="div">{sub}</Typography>}
      <A href={href}>→</A>
    </Paper>
  );
}

export default function Dashboard() {
  const { me, t } = useSession();
  const tx = useTx();
  const [health, setHealth] = useState<Health | null>(null);
  const [healthErr, setHealthErr] = useState(false);
  const { data, reload } = useApi<Dash>('/dashboard');
  useInterval(reload, 15000);

  useEffect(() => {
    api<Health>('/health').then(setHealth).catch(() => setHealthErr(true));
  }, []);

  const sys = data && data.system ? data.system.latest : null;
  const ramPct = sys && sys.ram_total_mb ? (sys.ram_used_mb / sys.ram_total_mb) * 100 : null;

  return (
    <Stack spacing={2}>
      <Typography variant="h5">{t('nav.dashboard')}</Typography>
      <Grid container spacing={2}>
        <Grid item xs={12} md={6}>
          <Paper sx={{ p: 2, height: '100%' }}>
            <Typography variant="subtitle2" color="text.secondary">{t('dash.welcome', { name: me ? me.displayName : '' })}</Typography>
            <Typography variant="body2" sx={{ mt: 1 }}>{t('dash.roles')}</Typography>
            <Box sx={{ mt: 0.5, display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>
              {me && me.roles.map((r) => <Chip key={r} size="small" label={r} />)}
            </Box>
          </Paper>
        </Grid>
        <Grid item xs={12} md={6}>
          <Paper sx={{ p: 2, height: '100%' }}>
            <Typography variant="subtitle2" color="text.secondary">{t('dash.health')}</Typography>
            {health && health.database === 'ok' && <Alert severity="success" sx={{ mt: 1 }}>{t('dash.dbOk')}</Alert>}
            {(healthErr || (health && health.database !== 'ok')) && <Alert severity="error" sx={{ mt: 1 }}>{t('dash.dbDown')}</Alert>}
            {sys && (
              <Box sx={{ mt: 1.5, display: 'grid', gridTemplateColumns: '60px 1fr 48px', gap: 0.5, alignItems: 'center' }}>
                {([[tx('CPU'), sys.cpu_percent], [tx('RAM'), ramPct], [tx('GPU'), sys.gpu && !sys.gpu.error ? sys.gpu.util_percent : null]] as Array<[string, number | null]>).map(([l, v]) => (
                  <React.Fragment key={l}>
                    <Typography variant="caption">{l}</Typography>
                    <LinearProgress variant="determinate" value={v === null ? 0 : Math.min(100, v)} aria-label={`${l} ${v === null ? 'n/a' : v.toFixed(0)}%`} sx={{ height: 6, borderRadius: 1 }} />
                    <Typography variant="caption" sx={{ textAlign: 'right' }}>{v === null ? '-' : `${v.toFixed(0)}%`}</Typography>
                  </React.Fragment>
                ))}
              </Box>
            )}
            {data && data.system && <Typography variant="caption" color="text.secondary">{tx('Running jobs')}: {data.system.jobs.cpu} CPU / {data.system.jobs.gpu} GPU · <A href="/monitoring">{tx('System Resources')}</A></Typography>}
          </Paper>
        </Grid>
      </Grid>

      <Grid container spacing={2}>
        {data && data.models && <Grid item xs={6} md={3}><Tile label={tx('Models')} value={data.models.total} href="/models"
          sub={`${data.models.awaitingApproval} ${tx('awaiting approval')}`} warn={data.models.awaitingApproval > 0} /></Grid>}
        {data && data.datasets && <Grid item xs={6} md={3}><Tile label={tx('Datasets')} value={data.datasets.total} href="/datasets" sub={`${data.datasets.versions} ${tx('versions')}`} /></Grid>}
        {data && data.deployments && <Grid item xs={6} md={3}><Tile label={tx('Running deployments')} value={data.deployments.running} href="/deployments"
          sub={`${data.deployments.pendingApproval} ${tx('pending approval')}, ${data.deployments.failed} ${tx('failed')}`} warn={data.deployments.failed > 0} /></Grid>}
        {data && data.learning && <Grid item xs={6} md={3}><Tile label={tx('Feedback to review')} value={data.learning.pendingFeedback} href="/learning/feedback"
          sub={`${data.learning.cyclesAwaitingApproval} ${tx('learning cycles awaiting approval')}`} warn={data.learning.cyclesAwaitingApproval > 0} /></Grid>}
        {data && data.annotation && <Grid item xs={6} md={3}><Tile label={tx('Open annotation tasks')} value={data.annotation.openTasks} href="/annotation" /></Grid>}
      </Grid>

      {data && data.models && Object.keys(data.models.byLifecycle).length > 0 && (
        <Paper variant="outlined" sx={{ p: 2 }}>
          <Typography variant="subtitle2" color="text.secondary" sx={{ mb: 1 }}>{tx('Model versions by lifecycle')}</Typography>
          <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap' }}>
            {Object.entries(data.models.byLifecycle).map(([k, n]) => <Box key={k} sx={{ display: 'flex', gap: 0.5, alignItems: 'center' }}><StatusChip status={k} /><Typography variant="body2">{n}</Typography></Box>)}
          </Box>
        </Paper>
      )}

      <Paper variant="outlined" sx={{ p: 2 }}>
        <Typography variant="subtitle2" color="text.secondary" sx={{ mb: 1 }}>{tx('My recent jobs')}</Typography>
        <DataTable rows={data ? data.myJobs : null} empty={tx('No jobs yet')} cols={[
          { key: 'id', label: '#', render: (j) => <A href={`/jobs?id=${j.id}`}>#{j.id}</A> },
          { key: 'type', label: tx('Type') },
          { key: 'status', label: tx('Status'), render: (j) => <StatusChip status={j.status} /> },
          { key: 'progress', label: tx('Progress'), align: 'right', render: (j) => `${Math.round((j.status === 'succeeded' ? 1 : j.progress || 0) * 100)}%` },
          { key: 'createdAt', label: tx('Created'), render: (j) => fmtDate(j.createdAt) },
        ]} />
      </Paper>
    </Stack>
  );
}
