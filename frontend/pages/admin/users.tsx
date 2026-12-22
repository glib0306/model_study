import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Checkbox, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel,
  FormGroup, IconButton, Menu, MenuItem, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead,
  TableRow, TextField, Typography,
} from '@mui/material';
import MoreVert from '@mui/icons-material/MoreVert';
import { api, errorText } from '../../lib/api';
import { useSession } from '../../lib/session';
import { LANGUAGES } from '../../lib/messages';

interface User {
  id: number; username: string; displayName: string; email: string | null; preferredLanguage: string;
  isActive: boolean; mustChangePassword: boolean; lastLoginAt: string | null; roles: string[];
}
interface Role { code: string; name: string }

type DialogState =
  | { kind: 'create' }
  | { kind: 'roles'; user: User }
  | { kind: 'reset'; user: User }
  | null;

export default function UsersPage() {
  const { t, can, me } = useSession();
  const [users, setUsers] = useState<User[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [q, setQ] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; user: User } | null>(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ limit: '200' });
      if (q) params.set('q', q);
      if (!showInactive) params.set('active', 'true');
      const res = await api<{ users: User[] }>(`/users?${params.toString()}`);
      setUsers(res.users);
      setError(null);
    } catch (err) { setError(errorText(err)); }
  }, [q, showInactive]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (can('roles.read')) api<{ roles: Role[] }>('/roles').then((r) => setRoles(r.roles)).catch(() => undefined);
  }, [can]);

  async function act(path: string, body: unknown, message: string) {
    setMenu(null);
    try {
      await api(path, { method: 'POST', body });
      setNotice(message);
      await load();
    } catch (err) { setError(errorText(err)); }
  }

  const fmt = (d: string | null) => (d ? new Date(d).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : t('common.never'));

  return (
    <Stack spacing={2}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
        <Typography variant="h5" sx={{ flexGrow: 1 }}>{t('users.title')}</Typography>
        <TextField size="small" label={t('common.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <FormControlLabel control={<Checkbox checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />} label={t('users.showInactive')} />
        {can('users.manage') && <Button variant="contained" onClick={() => setDialog({ kind: 'create' })}>{t('users.new')}</Button>}
      </Box>
      {error && <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>}
      {notice && <Alert severity="success" onClose={() => setNotice(null)}>{notice}</Alert>}

      <TableContainer component={Paper}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>{t('auth.username')}</TableCell>
              <TableCell>{t('users.displayName')}</TableCell>
              <TableCell>{t('users.roles')}</TableCell>
              <TableCell>{t('users.status')}</TableCell>
              <TableCell>{t('users.lastLogin')}</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {users.map((u) => (
              <TableRow key={u.id} hover sx={{ opacity: u.isActive ? 1 : 0.55 }}>
                <TableCell>{u.username}</TableCell>
                <TableCell>{u.displayName}</TableCell>
                <TableCell>{u.roles.map((r) => <Chip key={r} size="small" label={r} sx={{ mr: 0.5, mb: 0.5 }} />)}</TableCell>
                <TableCell>{u.isActive ? t('users.active') : t('users.inactive')}</TableCell>
                <TableCell>{fmt(u.lastLoginAt)}</TableCell>
                <TableCell align="right">
                  <IconButton size="small" aria-label="actions" onClick={(e) => setMenu({ anchor: e.currentTarget, user: u })}><MoreVert fontSize="small" /></IconButton>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>

      <Menu anchorEl={menu ? menu.anchor : null} open={!!menu} onClose={() => setMenu(null)}>
        {menu && can('roles.manage') && <MenuItem onClick={() => { setDialog({ kind: 'roles', user: menu.user }); setMenu(null); }}>{t('users.editRoles')}</MenuItem>}
        {menu && can('users.manage') && <MenuItem onClick={() => { setDialog({ kind: 'reset', user: menu.user }); setMenu(null); }}>{t('users.resetPassword')}</MenuItem>}
        {menu && can('sessions.manage') && <MenuItem onClick={() => act(`/users/${menu.user.id}/sessions/revoke`, undefined, `${menu.user.username}: ${t('users.revokeSessions')}`)}>{t('users.revokeSessions')}</MenuItem>}
        {menu && can('users.manage') && menu.user.id !== (me && me.id) && (menu.user.isActive
          ? <MenuItem onClick={() => act(`/users/${menu.user.id}/deactivate`, undefined, `${menu.user.username}: ${t('users.inactive')}`)}>{t('users.deactivate')}</MenuItem>
          : <MenuItem onClick={() => act(`/users/${menu.user.id}/activate`, undefined, `${menu.user.username}: ${t('users.active')}`)}>{t('users.activate')}</MenuItem>)}
      </Menu>

      {dialog && dialog.kind === 'create' && (
        <CreateDialog roles={roles} canAssign={can('roles.manage')} onClose={() => setDialog(null)} onDone={(u) => { setDialog(null); setNotice(`${u.username}: ${t('common.create')}`); load(); }} />
      )}
      {dialog && dialog.kind === 'roles' && (
        <RolesDialog user={dialog.user} roles={roles} onClose={() => setDialog(null)} onDone={() => { setDialog(null); load(); }} />
      )}
      {dialog && dialog.kind === 'reset' && (
        <ResetDialog user={dialog.user} onClose={() => setDialog(null)} onDone={() => { setDialog(null); setNotice(`${dialog.user.username}: ${t('users.resetPassword')}`); }} />
      )}
    </Stack>
  );
}

function RoleChecks({ roles, value, onChange }: { roles: Role[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <FormGroup>
      {roles.map((r) => (
        <FormControlLabel
          key={r.code}
          control={<Checkbox size="small" checked={value.includes(r.code)} onChange={(e) => onChange(e.target.checked ? [...value, r.code] : value.filter((x) => x !== r.code))} />}
          label={`${r.code} (${r.name})`}
        />
      ))}
    </FormGroup>
  );
}

function CreateDialog({ roles, canAssign, onClose, onDone }: { roles: Role[]; canAssign: boolean; onClose: () => void; onDone: (u: User) => void }) {
  const { t } = useSession();
  const [form, setForm] = useState({ username: '', displayName: '', email: '', password: '', preferredLanguage: 'en', mustChangePassword: true });
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    try {
      const u = await api<User>('/users', {
        method: 'POST',
        body: { ...form, email: form.email || null, roles: canAssign ? chosen : [] },
      });
      onDone(u);
    } catch (err) { setError(errorText(err)); }
  }

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{t('users.new')}</DialogTitle>
      <DialogContent>
        {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}
        <TextField label={t('auth.username')} value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} fullWidth margin="dense" required />
        <TextField label={t('users.displayName')} value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} fullWidth margin="dense" required />
        <TextField label={t('users.email')} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} fullWidth margin="dense" />
        <TextField label={t('users.initialPassword')} type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} fullWidth margin="dense" required helperText={t('auth.passwordRules')} autoComplete="new-password" />
        <TextField select label={t('users.preferredLanguage')} value={form.preferredLanguage} onChange={(e) => setForm({ ...form, preferredLanguage: e.target.value })} fullWidth margin="dense">
          {LANGUAGES.map((l) => <MenuItem key={l.code} value={l.code}>{l.label}</MenuItem>)}
        </TextField>
        <FormControlLabel control={<Checkbox checked={form.mustChangePassword} onChange={(e) => setForm({ ...form, mustChangePassword: e.target.checked })} />} label={t('users.mustChange')} />
        {canAssign && <><Typography variant="subtitle2" sx={{ mt: 1 }}>{t('users.roles')}</Typography><RoleChecks roles={roles} value={chosen} onChange={setChosen} /></>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="contained" onClick={submit}>{t('common.create')}</Button>
      </DialogActions>
    </Dialog>
  );
}

function RolesDialog({ user, roles, onClose, onDone }: { user: User; roles: Role[]; onClose: () => void; onDone: () => void }) {
  const { t } = useSession();
  const [chosen, setChosen] = useState<string[]>(user.roles);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    try { await api(`/users/${user.id}/roles`, { method: 'PUT', body: { roles: chosen } }); onDone(); } catch (err) { setError(errorText(err)); }
  }
  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{t('users.editRoles')}: {user.username}</DialogTitle>
      <DialogContent>
        {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}
        <RoleChecks roles={roles} value={chosen} onChange={setChosen} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="contained" onClick={submit}>{t('common.save')}</Button>
      </DialogActions>
    </Dialog>
  );
}

function ResetDialog({ user, onClose, onDone }: { user: User; onClose: () => void; onDone: () => void }) {
  const { t } = useSession();
  const [pw, setPw] = useState('');
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    try { await api(`/users/${user.id}/password/reset`, { method: 'POST', body: { newPassword: pw } }); onDone(); } catch (err) { setError(errorText(err)); }
  }
  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{t('users.resetPassword')}: {user.username}</DialogTitle>
      <DialogContent>
        {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}
        <TextField label={t('auth.newPassword')} type="password" value={pw} onChange={(e) => setPw(e.target.value)} fullWidth margin="dense" helperText={t('auth.passwordRules')} autoComplete="new-password" />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="contained" onClick={submit}>{t('common.save')}</Button>
      </DialogActions>
    </Dialog>
  );
}
