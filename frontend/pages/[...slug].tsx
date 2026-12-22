import { useRouter } from 'next/router';
import { Paper, Typography } from '@mui/material';
import { useSession } from '../lib/session';
import { NAV } from '../lib/nav';

/** Any navigation target whose phase has not been built yet lands here. */
export default function NotBuilt() {
  const { t } = useSession();
  const router = useRouter();
  const item = NAV.flatMap((s) => s.items).find((i) => i.href === router.asPath.split('?')[0]);
  return (
    <Paper sx={{ p: 3, maxWidth: 560 }}>
      <Typography variant="h5" gutterBottom>{item ? t(item.key) : t('todo.title')}</Typography>
      <Typography color="text.secondary">{item ? t('todo.body', { n: item.phase }) : t('todo.title')}</Typography>
    </Paper>
  );
}
