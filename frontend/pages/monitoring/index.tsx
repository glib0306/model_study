import React, { useMemo, useState } from 'react';
import { Alert, Box, Grid, LinearProgress, Paper, Stack, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { DataTable, ErrorBox, fmtNum, KeyValues, PageHeader, Section, StatusChip, useApi, useInterval } from '../../components/kit';
import LineChart, { Series } from '../../components/LineChart';
import { useTx } from '../../lib/ui-text';

interface Sample {
  time: number; cpu_percent: number | null; cpu_per_core?: number[]; cpu_temp_c?: number | null;
  ram_used_mb: number | null; ram_total_mb: number | null; disk_free_gb: number | null; disk_total_gb?: number | null;
  disk_read_mb_s?: number | null; disk_write_mb_s?: number | null;
  gpu: null | { name?: string; util_percent?: number | null; vram_used_mb?: number | null; vram_total_mb?: number | null; temp_c?: number | null; driver?: string; error?: string };
  running_jobs?: { cpu: number; gpu: number }; source: string;
}
interface SystemView {
  latest: Sample | null; recent: Sample[];
  host: { hostname: string; platform: string; cpus: number; cpuModel: string; node: string };
  jobs: { cpu: number; gpu: number }; gpu: { available: boolean; vramFreeMb: number | null };
}
interface HistoryRow {
  sampled_at: string; cpu_percent: number | null; ram_used_mb: number | null; ram_total_mb: number | null; gpu_percent: number | null;
  vram_used_mb: number | null; vram_total_mb: number | null; gpu_temp_c: number | null; disk_free_gb: number | null; running_jobs: number | null;
}

/** One uniform row for both the live ring buffer and stored history. */
interface Point { t: number; cpu: number | null; ram: number | null; gpu: number | null; vram: number | null; gpuTemp: number | null; disk: number | null }

const pct = (used: number | null | undefined, total: number | null | undefined) => (used != null && total ? (used / total) * 100 : null);
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

function Meter({ label, value, detail }: { label: string; value: number | null; detail?: string }) {
  return (
    <Paper variant="outlined" sx={{ p: 1.5, height: '100%' }}>
      <Typography variant="caption" color="text.secondary">{label}</Typography>
      <Typography variant="h5">{value === null ? '-' : `${value.toFixed(0)}%`}</Typography>
      <LinearProgress variant="determinate" value={value === null ? 0 : Math.min(100, value)} aria-label={`${label} ${value === null ? 'n/a' : value.toFixed(0)}%`}
        color={value !== null && value >= 90 ? 'error' : 'primary'} sx={{ height: 6, borderRadius: 1, my: 0.5 }} />
      {detail && <Typography variant="caption" color="text.secondary">{detail}</Typography>}
    </Paper>
  );
}

export default function SystemMonitoring() {
  const tx = useTx();
  const [range, setRange] = useState<'live' | '6' | '24' | '168'>('live');
  const sys = useApi<SystemView>('/monitoring/system');
  const hist = useApi<{ points: HistoryRow[] }>(range === 'live' ? null : `/monitoring/history?hours=${range}`);
  const jobs = useApi<{ byStatus: Array<{ status: string; n: number }>; byType: Array<{ type: string; n: number; failed: number; avgSeconds: number | null }> }>('/monitoring/jobs');
  useInterval(sys.reload, 5000);
  useInterval(hist.reload, range === 'live' ? null : 60000);
  useInterval(jobs.reload, 30000);

  const latest = sys.data ? sys.data.latest : null;
  const points: Point[] = useMemo(() => {
    if (range === 'live') {
      return (sys.data ? sys.data.recent : []).map((s) => ({
        t: s.time * 1000, cpu: s.cpu_percent, ram: pct(s.ram_used_mb, s.ram_total_mb),
        gpu: s.gpu ? num(s.gpu.util_percent) : null, vram: s.gpu ? pct(s.gpu.vram_used_mb, s.gpu.vram_total_mb) : null,
        gpuTemp: s.gpu ? num(s.gpu.temp_c) : null, disk: s.disk_free_gb,
      }));
    }
    return (hist.data ? hist.data.points : []).map((r) => ({
      t: new Date(r.sampled_at).getTime(), cpu: num(r.cpu_percent), ram: pct(num(r.ram_used_mb), num(r.ram_total_mb)),
      gpu: num(r.gpu_percent), vram: pct(num(r.vram_used_mb), num(r.vram_total_mb)), gpuTemp: num(r.gpu_temp_c), disk: num(r.disk_free_gb),
    }));
  }, [range, sys.data, hist.data]);

  const series = (name: string, key: keyof Point): Series => ({ name, points: points.map((p) => ({ x: p.t, y: p[key] as number | null })) });
  const fmtTime = (x: number) => {
    const d = new Date(x);
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    return range === '168' ? `${d.getMonth() + 1}/${d.getDate()} ${hm}` : range === 'live' ? `${hm}:${String(d.getSeconds()).padStart(2, '0')}` : hm;
  };
  const hasGpu = points.some((p) => p.gpu !== null || p.vram !== null) || !!(latest && latest.gpu && !latest.gpu.error);
  const g = latest && latest.gpu;

  return (
    <Stack spacing={2}>
      <PageHeader title={tx('System Resources')} subtitle={tx('CPU, memory, disk and GPU usage of this machine. Live figures refresh every 5 seconds.')}>
        <ToggleButtonGroup size="small" exclusive value={range} onChange={(_e, v) => v && setRange(v)} aria-label={tx('Time range')}>
          <ToggleButton value="live">{tx('Live')}</ToggleButton>
          <ToggleButton value="6">6h</ToggleButton>
          <ToggleButton value="24">24h</ToggleButton>
          <ToggleButton value="168">7d</ToggleButton>
        </ToggleButtonGroup>
      </PageHeader>
      <ErrorBox error={sys.error || hist.error} />
      {latest && latest.source === 'node' && <Alert severity="warning">{tx('The Python sampler is not running, so only CPU and RAM are shown (Node fallback). Check the Python path in backend/.env.')}</Alert>}

      <Grid container spacing={2}>
        <Grid item xs={6} md={3}><Meter label={tx('CPU')} value={latest ? latest.cpu_percent : null}
          detail={sys.data ? `${sys.data.host.cpus} ${tx('cores')}${latest && latest.cpu_temp_c != null ? `, ${latest.cpu_temp_c.toFixed(0)} °C` : ''}` : undefined} /></Grid>
        <Grid item xs={6} md={3}><Meter label={tx('RAM')} value={latest ? pct(latest.ram_used_mb, latest.ram_total_mb) : null}
          detail={latest && latest.ram_total_mb ? `${((latest.ram_used_mb || 0) / 1024).toFixed(1)} / ${(latest.ram_total_mb / 1024).toFixed(1)} GB` : undefined} /></Grid>
        <Grid item xs={6} md={3}><Meter label={tx('Disk used')} value={latest && latest.disk_total_gb && latest.disk_free_gb != null ? 100 - (latest.disk_free_gb / latest.disk_total_gb) * 100 : null}
          detail={latest && latest.disk_free_gb != null ? `${latest.disk_free_gb.toFixed(1)} GB ${tx('free')}` : undefined} /></Grid>
        <Grid item xs={6} md={3}><Meter label={tx('GPU')} value={g && !g.error ? num(g.util_percent) : null}
          detail={g ? (g.error ? g.error : `${g.name || ''}${g.temp_c != null ? `, ${g.temp_c} °C` : ''}`) : tx('No NVIDIA GPU detected')} /></Grid>
      </Grid>

      <Grid container spacing={2}>
        <Grid item xs={12} lg={6}><Section title={tx('CPU and RAM (%)')}>
          <LineChart title={tx('CPU and RAM (%)')} series={[series(tx('CPU'), 'cpu'), series(tx('RAM'), 'ram')]} yMin={0} yMax={100} formatX={fmtTime} formatY={(y) => `${y.toFixed(0)}%`} />
        </Section></Grid>
        <Grid item xs={12} lg={6}><Section title={tx('Free disk space (GB)')}>
          <LineChart title={tx('Free disk space (GB)')} series={[series(tx('Free disk (GB)'), 'disk')]} yMin={0} formatX={fmtTime} formatY={(y) => y.toFixed(0)} />
        </Section></Grid>
        {hasGpu && <Grid item xs={12} lg={6}><Section title={tx('GPU and VRAM (%)')}>
          <LineChart title={tx('GPU and VRAM (%)')} series={[series(tx('GPU'), 'gpu'), series(tx('VRAM'), 'vram')]} yMin={0} yMax={100} formatX={fmtTime} formatY={(y) => `${y.toFixed(0)}%`} />
        </Section></Grid>}
        {hasGpu && <Grid item xs={12} lg={6}><Section title={tx('GPU temperature (°C)')}>
          <LineChart title={tx('GPU temperature (°C)')} series={[series(tx('GPU temperature'), 'gpuTemp')]} formatX={fmtTime} formatY={(y) => y.toFixed(0)} />
        </Section></Grid>}
      </Grid>

      <Grid container spacing={2}>
        <Grid item xs={12} md={6}><Section title={tx('Host')}>
          {sys.data && <KeyValues items={[
            [tx('Host name'), sys.data.host.hostname], [tx('Operating system'), sys.data.host.platform], [tx('CPU model'), sys.data.host.cpuModel],
            [tx('Node.js'), sys.data.host.node], [tx('Running jobs'), `${sys.data.jobs.cpu} CPU / ${sys.data.jobs.gpu} GPU`],
            [tx('GPU scheduling'), sys.data.gpu.available ? `${tx('available')}, ${sys.data.gpu.vramFreeMb ?? '?'} MB ${tx('VRAM free')}` : tx('not available')],
            [tx('GPU driver'), g && g.driver ? g.driver : '-'],
            [tx('Disk I/O (MB/s)'), latest && latest.disk_read_mb_s != null ? `${fmtNum(latest.disk_read_mb_s, 1)} ${tx('read')} / ${fmtNum(latest.disk_write_mb_s, 1)} ${tx('write')}` : '-'],
          ]} />}
          {latest && latest.cpu_per_core && latest.cpu_per_core.length > 0 && (
            <Box sx={{ mt: 1.5 }}>
              <Typography variant="caption" color="text.secondary">{tx('Per core (%)')}</Typography>
              <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(70px, 1fr))', gap: 0.5, mt: 0.5 }}>
                {latest.cpu_per_core.map((c, i) => (
                  <Box key={i} title={`${tx('Core')} ${i}: ${c.toFixed(0)}%`}>
                    <Typography variant="caption">#{i} {c.toFixed(0)}%</Typography>
                    <LinearProgress variant="determinate" value={Math.min(100, c)} sx={{ height: 4, borderRadius: 1 }} aria-label={`${tx('Core')} ${i} ${c.toFixed(0)}%`} />
                  </Box>
                ))}
              </Box>
            </Box>
          )}
        </Section></Grid>
        <Grid item xs={12} md={6}><Section title={tx('Jobs in the last 7 days')}>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mb: 1 }}>
            {(jobs.data ? jobs.data.byStatus : []).map((s) => <Box key={s.status} sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}><StatusChip status={s.status} /><Typography variant="body2">{s.n}</Typography></Box>)}
          </Box>
          <DataTable rows={jobs.data ? jobs.data.byType : null} empty={tx('No jobs yet')} cols={[
            { key: 'type', label: tx('Type') },
            { key: 'n', label: tx('Count'), align: 'right' },
            { key: 'failed', label: tx('Failed'), align: 'right' },
            { key: 'avgSeconds', label: tx('Average time (s)'), align: 'right', render: (r) => (r.avgSeconds === null ? '' : r.avgSeconds.toFixed(1)) },
          ]} />
        </Section></Grid>
      </Grid>
    </Stack>
  );
}
