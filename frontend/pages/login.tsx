import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { Alert, Box, Button, MenuItem, Paper, Select, TextField, Typography } from '@mui/material';
import { api, errorText } from '../lib/api';
import { useSession } from '../lib/session';
import { Lang, LANGUAGES } from '../lib/messages';

export default function Login() {
  const { me, refresh, t, lang, setLang } = useSession();
  const router = useRouter();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const next = typeof router.query.next === 'string' && router.query.next.startsWith('/') && !router.query.next.startsWith('//') ? router.query.next : '/';

  useEffect(() => { if (me) router.replace(me.mustChangePassword ? '/change-password' : next); }, [me, next, router]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/auth/login', { method: 'POST', body: { username, password } });
      await refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Box sx={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <Paper component="form" onSubmit={submit} sx={{ p: 4, width: 380 }} elevation={2}>
        <Typography variant="h4" sx={{ fontWeight: 700, letterSpacing: 3 }}>MARS</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>{t('app.tagline')}</Typography>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        <TextField label={t('auth.username')} value={username} onChange={(e) => setUsername(e.target.value)} fullWidth margin="dense" autoFocus autoComplete="username" required />
        <TextField label={t('auth.password')} type="password" value={password} onChange={(e) => setPassword(e.target.value)} fullWidth margin="dense" autoComplete="current-password" required />
        <Button type="submit" variant="contained" fullWidth sx={{ mt: 2 }} disabled={busy}>{t('auth.signIn')}</Button>
        <Select size="small" value={lang} onChange={(e) => setLang(e.target.value as Lang)} fullWidth sx={{ mt: 3 }} inputProps={{ 'aria-label': t('common.language') }}>
          {LANGUAGES.map((l) => <MenuItem key={l.code} value={l.code}>{l.label}</MenuItem>)}
        </Select>
      </Paper>
    </Box>
  );
}
