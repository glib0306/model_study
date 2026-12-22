import React, { useCallback, useEffect, useState } from 'react';
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Checkbox, Chip, FormControlLabel, Stack, Typography,
} from '@mui/material';
import ExpandMore from '@mui/icons-material/ExpandMore';
import { api, errorText } from '../../lib/api';
import { useSession } from '../../lib/session';

interface Role { code: string; name: string; description: string | null; isSystem: boolean; activeUsers: number; permissions: string[] }
interface Permission { code: string; module: string; description: string }

export default function RolesPage() {
  const { t, can } = useSession();
  const [roles, setRoles] = useState<Role[]>([]);
  const [perms, setPerms] = useState<Permission[]>([]);
  const [draft, setDraft] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const editable = can('roles.manage');

  const load = useCallback(async () => {
    try {
      const [r, p] = await Promise.all([api<{ roles: Role[] }>('/roles'), api<{ permissions: Permission[] }>('/permissions')]);
      setRoles(r.roles);
      setPerms(p.permissions);
      setDraft(Object.fromEntries(r.roles.map((x) => [x.code, x.permissions])));
    } catch (err) { setError(errorText(err)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const modules = Array.from(new Set(perms.map((p) => p.module)));

  async function save(code: string) {
    try {
      await api(`/roles/${code}/permissions`, { method: 'PUT', body: { permissions: draft[code] } });
      setNotice(`${code}: ${t('common.save')}`);
      await load();
    } catch (err) { setError(errorText(err)); }
  }

  return (
    <Stack spacing={2}>
      <Typography variant="h5">{t('roles.title')}</Typography>
      {error && <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>}
      {notice && <Alert severity="success" onClose={() => setNotice(null)}>{notice}</Alert>}
      <Box>
        {roles.map((role) => {
          const isSuper = role.code === 'SUPER_ADMIN';
          const current = draft[role.code] || [];
          const dirty = current.slice().sort().join() !== role.permissions.slice().sort().join();
          return (
            <Accordion key={role.code} disableGutters>
              <AccordionSummary expandIcon={<ExpandMore />}>
                <Typography sx={{ fontWeight: 600, width: 220 }}>{role.code}</Typography>
                <Typography color="text.secondary" sx={{ flexGrow: 1 }}>{role.name}</Typography>
                {role.isSystem && <Chip size="small" label={t('roles.system')} sx={{ mr: 1 }} />}
                <Chip size="small" variant="outlined" label={`${t('roles.activeUsers')}: ${role.activeUsers}`} sx={{ mr: 1 }} />
                <Chip size="small" variant="outlined" label={`${t('roles.permissions')}: ${role.permissions.length}`} />
              </AccordionSummary>
              <AccordionDetails>
                {isSuper && <Alert severity="info" sx={{ mb: 1 }}>{t('roles.superFixed')}</Alert>}
                {modules.map((m) => (
                  <Box key={m} sx={{ mb: 1 }}>
                    <Typography variant="caption" color="text.secondary" sx={{ textTransform: 'uppercase' }}>{m}</Typography>
                    <Box sx={{ display: 'flex', flexWrap: 'wrap' }}>
                      {perms.filter((p) => p.module === m).map((p) => (
                        <FormControlLabel
                          key={p.code}
                          sx={{ width: 300 }}
                          title={p.description}
                          control={<Checkbox size="small" disabled={!editable || isSuper} checked={current.includes(p.code)}
                            onChange={(e) => setDraft({ ...draft, [role.code]: e.target.checked ? [...current, p.code] : current.filter((x) => x !== p.code) })} />}
                          label={<Typography variant="body2" component="code">{p.code}</Typography>}
                        />
                      ))}
                    </Box>
                  </Box>
                ))}
                {editable && !isSuper && <Button variant="contained" size="small" disabled={!dirty} onClick={() => save(role.code)}>{t('common.save')}</Button>}
              </AccordionDetails>
            </Accordion>
          );
        })}
      </Box>
    </Stack>
  );
}
