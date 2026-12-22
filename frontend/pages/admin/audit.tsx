import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import { api, errorText } from '../../lib/api';
import { useSession } from '../../lib/session';

interface Entry {
  id: number; userId: number | null; username: string | null; action: string; entityType: string | null;
  entityId: string | null; details: unknown; ipAddress: string | null; createdAt: string;
}

export default function AuditPage() {
  const { t } = useSession();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [action, setAction] = useState('');
  const [error, setError] = useState<string | null>(null);

  const fetchPage = useCallback(async (before: number | null) => {
    const params = new URLSearchParams({ limit: '100' });
    if (action) params.set('action', action);
    if (before) params.set('before', String(before));
    try {
      const res = await api<{ entries: Entry[]; nextBefore: number | null }>(`/audit-logs?${params.toString()}`);
      setEntries((prev) => (before ? [...prev, ...res.entries] : res.entries));
      setNextBefore(res.nextBefore);
      setError(null);
    } catch (err) { setError(errorText(err)); }
  }, [action]);

  useEffect(() => { fetchPage(null); }, [fetchPage]);

  return (
    <Stack spacing={2}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
        <Typography variant="h5" sx={{ flexGrow: 1 }}>{t('audit.title')}</Typography>
        <TextField size="small" label={t('audit.filterAction')} placeholder="user." value={action} onChange={(e) => setAction(e.target.value)} />
      </Box>
      {error && <Alert severity="error">{error}</Alert>}
      <TableContainer component={Paper}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>{t('audit.time')}</TableCell>
              <TableCell>{t('audit.user')}</TableCell>
              <TableCell>{t('audit.action')}</TableCell>
              <TableCell>{t('audit.entity')}</TableCell>
              <TableCell>{t('audit.details')}</TableCell>
              <TableCell>{t('audit.ip')}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {entries.map((e) => (
              <TableRow key={e.id}>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{new Date(e.createdAt).toISOString().replace('T', ' ').slice(0, 19)}</TableCell>
                <TableCell>{e.username || (e.userId === null ? 'system' : `#${e.userId}`)}</TableCell>
                <TableCell><code>{e.action}</code></TableCell>
                <TableCell>{e.entityType ? `${e.entityType} ${e.entityId || ''}` : ''}</TableCell>
                <TableCell sx={{ maxWidth: 360, fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all' }}>{e.details ? JSON.stringify(e.details) : ''}</TableCell>
                <TableCell>{e.ipAddress}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {nextBefore && <Button onClick={() => fetchPage(nextBefore)}>{t('common.loadMore')}</Button>}
    </Stack>
  );
}
