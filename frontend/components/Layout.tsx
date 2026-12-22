import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import {
  AppBar, Box, Chip, CircularProgress, Collapse, Divider, Drawer, IconButton, List, ListItemButton,
  ListItemText, ListSubheader, Menu, MenuItem, Select, Toolbar, Tooltip, Typography,
} from '@mui/material';
import ExpandLess from '@mui/icons-material/ExpandLess';
import ExpandMore from '@mui/icons-material/ExpandMore';
import AccountCircle from '@mui/icons-material/AccountCircle';
import Translate from '@mui/icons-material/Translate';
import { useSession } from '../lib/session';
import { CURRENT_PHASE, NAV } from '../lib/nav';
import { Lang, LANGUAGES } from '../lib/messages';

const DRAWER_WIDTH = 280;
const PUBLIC_ROUTES = new Set(['/login']);

export default function Layout({ children }: { children: React.ReactNode }) {
  const { me, loading, t, lang, setLang, logout, can } = useSession();
  const router = useRouter();
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({ 'nav.admin': true });
  const isPublic = PUBLIC_ROUTES.has(router.pathname);

  // Route guard: signed-out users go to /login; flagged users must change their password first.
  useEffect(() => {
    if (loading) return;
    if (!me && !isPublic) router.replace(`/login?next=${encodeURIComponent(router.asPath)}`);
    else if (me && me.mustChangePassword && router.pathname !== '/change-password') router.replace('/change-password');
  }, [loading, me, isPublic, router]);

  if (isPublic) return <>{children}</>;
  if (loading || !me) {
    return <Box sx={{ display: 'flex', justifyContent: 'center', mt: 20 }}><CircularProgress /></Box>;
  }

  const restricted = me.mustChangePassword;

  // Exact match on path and query first; a bare path matches only when no item has the exact URL.
  const current = router.asPath.split('#')[0];
  const exact = NAV.some((sec) => sec.items.some((it) => it.href === current));
  const isSelected = (href: string) => href === current || (!exact && !href.includes('?') && router.pathname === href);

  return (
    <Box sx={{ display: 'flex' }}>
      <AppBar position="fixed" sx={{ zIndex: (th) => th.zIndex.drawer + 1 }}>
        <Toolbar variant="dense">
          <Typography variant="h6" sx={{ fontWeight: 700, letterSpacing: 2, mr: 2 }}>{t('app.name')}</Typography>
          <Typography variant="body2" sx={{ opacity: 0.8, flexGrow: 1, display: { xs: 'none', md: 'block' } }}>{t('app.tagline')}</Typography>
          <Translate fontSize="small" sx={{ mr: 1 }} aria-hidden />
          <Select
            size="small"
            value={lang}
            onChange={(e) => setLang(e.target.value as Lang)}
            inputProps={{ 'aria-label': t('common.language') }}
            sx={{ color: 'inherit', mr: 1, '.MuiOutlinedInput-notchedOutline': { borderColor: 'rgba(255,255,255,0.4)' }, '.MuiSvgIcon-root': { color: 'inherit' } }}
          >
            {LANGUAGES.map((l) => <MenuItem key={l.code} value={l.code}>{l.label}</MenuItem>)}
          </Select>
          <Tooltip title={me.displayName}>
            <IconButton color="inherit" onClick={(e) => setMenuAnchor(e.currentTarget)} aria-label={me.username}><AccountCircle /></IconButton>
          </Tooltip>
          <Menu anchorEl={menuAnchor} open={!!menuAnchor} onClose={() => setMenuAnchor(null)}>
            <MenuItem disabled>{me.displayName} ({me.username})</MenuItem>
            <MenuItem onClick={() => { setMenuAnchor(null); router.push('/change-password'); }}>{t('auth.changePassword')}</MenuItem>
            <MenuItem onClick={async () => { setMenuAnchor(null); await logout(); router.replace('/login'); }}>{t('auth.signOut')}</MenuItem>
          </Menu>
        </Toolbar>
      </AppBar>

      <Drawer variant="permanent" sx={{ width: DRAWER_WIDTH, flexShrink: 0, '& .MuiDrawer-paper': { width: DRAWER_WIDTH, boxSizing: 'border-box' } }}>
        <Toolbar variant="dense" />
        <Box component="nav" aria-label="main" sx={{ overflowY: 'auto' }}>
          <List dense>
            <Link href="/" passHref legacyBehavior>
              <ListItemButton component="a" selected={router.pathname === '/'} disabled={restricted}>
                <ListItemText primary={t('nav.dashboard')} />
              </ListItemButton>
            </Link>
          </List>
          <Divider />
          {NAV.map((section) => (
            <List dense key={section.key} disablePadding>
              <ListItemButton onClick={() => setOpen((o) => ({ ...o, [section.key]: !o[section.key] }))} aria-expanded={!!open[section.key]}>
                <ListItemText primary={t(section.key)} primaryTypographyProps={{ fontWeight: 600, fontSize: 13, textTransform: 'uppercase' }} />
                {open[section.key] ? <ExpandLess /> : <ExpandMore />}
              </ListItemButton>
              <Collapse in={!!open[section.key]} unmountOnExit>
                <List dense disablePadding subheader={<ListSubheader sx={{ display: 'none' }}>{t(section.key)}</ListSubheader>}>
                  {section.items.map((item) => {
                    const built = item.phase <= CURRENT_PHASE;
                    const allowed = !item.permission || can(item.permission);
                    const label = t(item.key);
                    return (
                      <Link key={item.href} href={item.href} passHref legacyBehavior>
                        <ListItemButton component="a" sx={{ pl: 4 }} selected={isSelected(item.href)} disabled={restricted || !allowed}>
                          <ListItemText primary={label} primaryTypographyProps={{ color: built ? 'text.primary' : 'text.secondary' }} />
                          {!built && <Chip size="small" variant="outlined" label={t('nav.phase', { n: item.phase })} />}
                        </ListItemButton>
                      </Link>
                    );
                  })}
                </List>
              </Collapse>
            </List>
          ))}
        </Box>
      </Drawer>

      <Box component="main" sx={{ flexGrow: 1, p: 3, minWidth: 0 }}>
        <Toolbar variant="dense" />
        {children}
      </Box>
    </Box>
  );
}
