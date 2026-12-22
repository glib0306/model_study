import type { AppProps } from 'next/app';
import Head from 'next/head';
import { createTheme, CssBaseline, ThemeProvider } from '@mui/material';
import { SessionProvider } from '../lib/session';
import Layout from '../components/Layout';

// System font stacks that cover Latin, Cyrillic, Han and Hangul without downloading web fonts (offline).
const FONT = [
  '"Segoe UI"', 'Roboto', '"Helvetica Neue"', 'Arial',
  '"Microsoft YaHei"', '"Microsoft JhengHei"', '"Malgun Gothic"', '"Noto Sans CJK SC"', 'sans-serif',
].join(',');

const theme = createTheme({
  palette: { primary: { main: '#8a2c1d' }, secondary: { main: '#2d5d7b' }, background: { default: '#f6f5f3' } },
  typography: { fontFamily: FONT },
  components: { MuiButton: { defaultProps: { disableElevation: true } } },
});

export default function MarsApp({ Component, pageProps }: AppProps) {
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <Head><title>MARS</title><meta name="viewport" content="width=device-width, initial-scale=1" /></Head>
      <SessionProvider>
        <Layout><Component {...pageProps} /></Layout>
      </SessionProvider>
    </ThemeProvider>
  );
}
