import React, { useState } from 'react';
import { useRouter } from 'next/router';
import { Alert, Button, Paper, TextField, Typography } from '@mui/material';
import { api, errorText } from '../lib/api';
import { useSession } from '../lib/session';

export default function ChangePassword() {
  const { me, t, refresh } = useSession();
  const router = useRouter();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (next !== confirm) { setError(t('auth.mismatch')); return; }
    try {
      await api('/auth/password/change', { method: 'POST', body: { currentPassword: current, newPassword: next } });
      setDone(true);
      setCurrent(''); setNext(''); setConfirm('');
      const wasForced = me?.mustChangePassword;
      await refresh();
      if (wasForced) router.replace('/');
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <Paper component="form" onSubmit={submit} sx={{ p: 3, maxWidth: 460 }}>
      <Typography variant="h5" gutterBottom>{t('auth.changePassword')}</Typography>
      {me?.mustChangePassword && <Alert severity="warning" sx={{ mb: 2 }}>{t('auth.mustChange')}</Alert>}
      {done && <Alert severity="success" sx={{ mb: 2 }}>{t('auth.changed')}</Alert>}
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      <TextField label={t('auth.currentPassword')} type="password" value={current} onChange={(e) => setCurrent(e.target.value)} fullWidth margin="dense" autoComplete="current-password" required />
      <TextField label={t('auth.newPassword')} type="password" value={next} onChange={(e) => setNext(e.target.value)} fullWidth margin="dense" autoComplete="new-password" required helperText={t('auth.passwordRules')} />
      <TextField label={t('auth.confirmPassword')} type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} fullWidth margin="dense" autoComplete="new-password" required />
      <Button type="submit" variant="contained" sx={{ mt: 2 }}>{t('common.save')}</Button>
    </Paper>
  );
}
