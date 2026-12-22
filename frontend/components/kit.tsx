/**
 * Shared building blocks for the module pages: data loading, job progress,
 * file upload, status chips, key/value tables and small forms.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress, Paper, Stack, Table, TableBody, TableCell,
  TableContainer, TableHead, TableRow, Typography,
} from '@mui/material';
import { api, errorText } from '../lib/api';
import { useTx } from '../lib/ui-text';

/** Load JSON from the API with loading/error state and a reload function. */
export function useApi<T>(path: string | null, deps: unknown[] = []): { data: T | null; error: string | null; loading: boolean; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    setLoading(true);
    api<T>(path).then((d) => { if (live) { setData(d); setError(null); } }).catch((e) => { if (live) setError(errorText(e)); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, n, ...deps]);
  return { data, error, loading, reload: useCallback(() => setN((x) => x + 1), []) };
}

/** Re-run a callback on an interval while the page is visible. */
export function useInterval(fn: () => void, ms: number | null): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (ms === null) return;
    const id = setInterval(() => { if (document.visibilityState === 'visible') ref.current(); }, ms);
    return () => clearInterval(id);
  }, [ms]);
}

export interface JobInfo { id: number; type: string; status: string; progress: number; message: string | null; error: string | null; result: any }

/** Poll one job until it ends; calls onDone once with the final row. */
export function useJob(jobId: number | null, onDone?: (j: JobInfo) => void): JobInfo | null {
  const [job, setJob] = useState<JobInfo | null>(null);
  const done = useRef<number | null>(null);
  const cb = useRef(onDone);
  cb.current = onDone;
  useEffect(() => { setJob(null); done.current = null; }, [jobId]);
  const poll = useCallback(() => {
    if (!jobId || done.current === jobId) return;
    api<JobInfo>(`/jobs/${jobId}`).then((j) => {
      setJob(j);
      if (['succeeded', 'failed', 'cancelled'].includes(j.status) && done.current !== jobId) {
        done.current = jobId;
        if (cb.current) cb.current(j);
      }
    }).catch(() => undefined);
  }, [jobId]);
  useEffect(() => { poll(); }, [poll]);
  useInterval(poll, jobId ? 1000 : null);
  return job;
}

export function JobProgress({ jobId, onDone, label }: { jobId: number | null; onDone?: (j: JobInfo) => void; label?: string }) {
  const tx = useTx();
  const job = useJob(jobId, onDone);
  if (!jobId) return null;
  const pct = job ? Math.round((job.status === 'succeeded' ? 1 : job.progress) * 100) : 0;
  return (
    <Paper variant="outlined" sx={{ p: 1.5 }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
        <Typography variant="body2">{label || tx('Job')} #{jobId} {job ? `(${job.type})` : ''}</Typography>
        <StatusChip status={job ? job.status : 'queued'} />
      </Box>
      <LinearProgress variant={job && job.status === 'running' && !job.progress ? 'indeterminate' : 'determinate'} value={pct} aria-label={`${pct}%`}
        color={job && job.status === 'failed' ? 'error' : 'primary'} />
      {job && job.message && job.status === 'running' && <Typography variant="caption" color="text.secondary">{job.message}</Typography>}
      {job && job.error && <Alert severity="error" sx={{ mt: 1, whiteSpace: 'pre-wrap' }}>{job.error}</Alert>}
    </Paper>
  );
}

const STATUS_COLOR: Record<string, 'default' | 'primary' | 'success' | 'warning' | 'error' | 'info'> = {
  succeeded: 'success', ready: 'success', running: 'info', approved: 'success', APPROVED: 'success', DEPLOYED: 'primary', MONITORED: 'primary',
  verified: 'success', accepted: 'success', open: 'info', processing: 'info', queued: 'default', starting: 'info', verifying: 'info',
  pending: 'warning', pending_approval: 'warning', awaiting_approval: 'warning', pausing: 'warning', paused: 'warning', EVALUATED: 'info',
  failed: 'error', corrupt: 'error', rejected: 'error', cancelled: 'default', RETIRED: 'default', stopped: 'default',
};
export function StatusChip({ status }: { status: string | null | undefined }) {
  const tx = useTx();
  if (!status) return null;
  return <Chip size="small" color={STATUS_COLOR[status] || 'default'} variant={STATUS_COLOR[status] ? 'filled' : 'outlined'} label={tx(status)} />;
}

export function PageHeader({ title, children, subtitle }: { title: string; subtitle?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', mb: 1 }}>
      <Box sx={{ flexGrow: 1 }}>
        <Typography variant="h5">{title}</Typography>
        {subtitle && <Typography variant="body2" color="text.secondary">{subtitle}</Typography>}
      </Box>
      {children}
    </Box>
  );
}

export function ErrorBox({ error }: { error: string | null | undefined }) {
  return error ? <Alert severity="error" sx={{ whiteSpace: 'pre-wrap' }}>{error}</Alert> : null;
}

export function A({ href, children }: { href: string; children: React.ReactNode }) {
  return <Link href={href} passHref legacyBehavior><Typography component="a" variant="body2" color="primary" sx={{ textDecoration: 'none', '&:hover': { textDecoration: 'underline' } }}>{children}</Typography></Link>;
}

export const fmtDate = (d: string | null | undefined) => (d ? new Date(d).toISOString().replace('T', ' ').slice(0, 19) : '');
export function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = Number(n);
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
}
export const fmtNum = (v: unknown, digits = 4) => (typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toFixed(digits)) : v === null || v === undefined ? '' : String(v));

/** Simple table from rows and column definitions. */
export interface Col<T> { key: string; label: string; render?: (row: T) => React.ReactNode; align?: 'right' | 'left' }
export function DataTable<T extends Record<string, any>>({ rows, cols, empty, dense = true, rowKey }: { rows: T[] | null | undefined; cols: Col<T>[]; empty?: string; dense?: boolean; rowKey?: (r: T, i: number) => React.Key }) {
  const tx = useTx();
  return (
    <TableContainer component={Paper} variant="outlined">
      <Table size={dense ? 'small' : 'medium'}>
        <TableHead><TableRow>{cols.map((c) => <TableCell key={c.key} align={c.align}>{c.label}</TableCell>)}</TableRow></TableHead>
        <TableBody>
          {(rows || []).map((r, i) => (
            <TableRow key={rowKey ? rowKey(r, i) : (r.id ?? i)} hover>
              {cols.map((c) => <TableCell key={c.key} align={c.align} sx={{ maxWidth: 420, overflowWrap: 'anywhere' }}>{c.render ? c.render(r) : fmtNum(r[c.key])}</TableCell>)}
            </TableRow>
          ))}
          {rows && !rows.length && <TableRow><TableCell colSpan={cols.length}><Typography variant="body2" color="text.secondary">{empty || tx('Nothing here yet')}</Typography></TableCell></TableRow>}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

export function KeyValues({ items }: { items: Array<[string, React.ReactNode]> }) {
  return (
    <Table size="small">
      <TableBody>
        {items.filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => (
          <TableRow key={k}><TableCell sx={{ color: 'text.secondary', width: 220, verticalAlign: 'top' }}>{k}</TableCell><TableCell sx={{ overflowWrap: 'anywhere' }}>{v}</TableCell></TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function Json({ value, max = 400 }: { value: unknown; max?: number }) {
  if (value === null || value === undefined) return null;
  return <Box component="pre" sx={{ m: 0, p: 1, bgcolor: 'grey.100', borderRadius: 1, fontSize: 12, maxHeight: max, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{JSON.stringify(value, null, 2)}</Box>;
}

export function Section({ title, children, actions }: { title: string; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', mb: 1, gap: 1 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 600, flexGrow: 1 }}>{title}</Typography>
        {actions}
      </Box>
      {children}
    </Paper>
  );
}

/**
 * Upload one file as raw bytes (the backend's upload contract: octet-stream,
 * X-MARS-Upload: 1, X-File-Name). XHR gives upload progress for large models.
 */
export function uploadFile<T = any>(path: string, file: File, onProgress?: (p: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/v1${path}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-MARS-Upload', '1');
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let body: any = null;
      try { body = JSON.parse(xhr.responseText); } catch { body = null; }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body);
      else reject(new Error(body && body.error ? body.error.message : `Upload failed (HTTP ${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Upload failed: network error'));
    xhr.send(file);
  });
}

export function FilePicker({ accept, onFile, label }: { accept?: string; onFile: (f: File | null) => void; label: string }) {
  const [name, setName] = useState('');
  return (
    <Stack direction="row" spacing={1} alignItems="center">
      <Button variant="outlined" component="label">{label}<input hidden type="file" accept={accept} onChange={(e) => { const f = e.target.files && e.target.files[0]; setName(f ? f.name : ''); onFile(f || null); }} /></Button>
      <Typography variant="body2" color="text.secondary">{name}</Typography>
    </Stack>
  );
}

/** Confirm dialog with an optional required comment. */
export function ConfirmDialog({ open, title, body, onClose, onConfirm, commentLabel, commentRequired, confirmLabel, danger }: {
  open: boolean; title: string; body?: React.ReactNode; onClose: () => void; onConfirm: (comment: string) => Promise<void> | void;
  commentLabel?: string; commentRequired?: boolean; confirmLabel?: string; danger?: boolean;
}) {
  const tx = useTx();
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (open) { setComment(''); setErr(null); } }, [open]);
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          {body}
          {commentLabel && <textarea aria-label={commentLabel} placeholder={commentLabel} value={comment} onChange={(e) => setComment(e.target.value)} rows={3} style={{ width: '100%', fontFamily: 'inherit', fontSize: 14, padding: 8 }} />}
          <ErrorBox error={err} />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{tx('Cancel')}</Button>
        <Button variant="contained" color={danger ? 'error' : 'primary'} disabled={busy || (!!commentRequired && !comment.trim())}
          onClick={async () => { setBusy(true); setErr(null); try { await onConfirm(comment.trim()); onClose(); } catch (e) { setErr(errorText(e)); } finally { setBusy(false); } }}>
          {confirmLabel || tx('Confirm')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Run an API action with busy/error/success state. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>, success?: string): Promise<T | undefined> => {
    setBusy(true); setError(null); setNotice(null);
    try { const r = await fn(); if (success) setNotice(success); return r; } catch (e) { setError(errorText(e)); return undefined; } finally { setBusy(false); }
  }, []);
  const view = (
    <>
      {error && <Alert severity="error" onClose={() => setError(null)} sx={{ whiteSpace: 'pre-wrap' }}>{error}</Alert>}
      {notice && <Alert severity="success" onClose={() => setNotice(null)}>{notice}</Alert>}
    </>
  );
  return { busy, error, run, view, setError };
}

export { api };
