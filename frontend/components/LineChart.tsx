/**
 * Small dependency-free SVG line chart for training curves and resource history.
 * Follows the dataviz method: one y-axis, categorical hues in fixed order
 * (validated reference palette, light mode), 2px lines, recessive grid,
 * legend for 2+ series, crosshair + tooltip on hover, and a table view.
 */
import React, { useMemo, useState } from 'react';
import { Box, Button, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';

export const SERIES_COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const INK_2 = '#666666';
const GRID = '#e6e6e6';

export interface Series { name: string; points: Array<{ x: number; y: number | null }> }

function niceTicks(min: number, max: number, count = 4): number[] {
  if (min === max) { min -= 1; max += 1; }
  const step0 = (max - min) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || step0;
  const out: number[] = [];
  for (let v = Math.floor(min / step) * step; v <= max + step * 1e-9; v += step) out.push(Number(v.toFixed(10)));
  return out;
}

export default function LineChart({ title, series, xLabel, yLabel, height = 220, formatX, formatY, yMin, yMax }: {
  title: string; series: Series[]; xLabel?: string; yLabel?: string; height?: number;
  formatX?: (x: number) => string; formatY?: (y: number) => string; yMin?: number; yMax?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const W = 640;
  const H = height;
  const m = { l: 48, r: 12, t: 8, b: 28 };
  const fx = formatX || ((x: number) => String(Math.round(x * 100) / 100));
  const fy = formatY || ((y: number) => (Math.abs(y) >= 100 ? y.toFixed(0) : y.toFixed(Math.abs(y) >= 1 ? 2 : 3)));

  const { xs, x0, x1, ticks, sx, sy } = useMemo(() => {
    const allX = Array.from(new Set(series.flatMap((s) => s.points.map((p) => p.x)))).sort((a, b) => a - b);
    const ys = series.flatMap((s) => s.points.map((p) => p.y)).filter((v): v is number => v !== null && Number.isFinite(v));
    const lo = yMin !== undefined ? yMin : Math.min(...(ys.length ? ys : [0]));
    const hi = yMax !== undefined ? yMax : Math.max(...(ys.length ? ys : [1]));
    const tk = niceTicks(lo, hi);
    const a = allX[0] ?? 0;
    const b = allX[allX.length - 1] ?? 1;
    const sxF = (x: number) => m.l + ((x - a) / (b - a || 1)) * (W - m.l - m.r);
    const syF = (y: number) => H - m.b - ((y - tk[0]) / (tk[tk.length - 1] - tk[0] || 1)) * (H - m.t - m.b);
    return { xs: allX, x0: a, x1: b, ticks: tk, sx: sxF, sy: syF };
  }, [series, H, yMin, yMax, m.l, m.r, m.t, m.b]);

  if (!series.length || !xs.length) return <Typography variant="body2" color="text.secondary">{title}: no data yet</Typography>;

  const onMove = (e: React.MouseEvent<SVGRectElement>) => {
    const rect = (e.currentTarget as SVGRectElement).getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * (W - m.l - m.r) + m.l;
    let best = 0;
    for (let i = 1; i < xs.length; i++) if (Math.abs(sx(xs[i]) - px) < Math.abs(sx(xs[best]) - px)) best = i;
    setHover(best);
  };
  const hx = hover !== null ? xs[hover] : null;
  const xTicks = xs.length <= 6 ? xs : [x0, xs[Math.floor(xs.length / 3)], xs[Math.floor((2 * xs.length) / 3)], x1];

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
        <Typography variant="subtitle2" sx={{ flexGrow: 1 }}>{title}</Typography>
        {series.length >= 2 && series.map((s, i) => (
          <Box key={s.name} sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
            <Box sx={{ width: 14, height: 2, bgcolor: SERIES_COLORS[i % SERIES_COLORS.length], borderRadius: 1 }} />
            <Typography variant="caption" color="text.secondary">{s.name}</Typography>
          </Box>
        ))}
        <Button size="small" onClick={() => setTable((v) => !v)}>{table ? 'Chart' : 'Table'}</Button>
      </Box>
      {table ? (
        <Box sx={{ maxHeight: H, overflow: 'auto' }}>
          <Table size="small">
            <TableHead><TableRow><TableCell>{xLabel || 'x'}</TableCell>{series.map((s) => <TableCell key={s.name} align="right">{s.name}</TableCell>)}</TableRow></TableHead>
            <TableBody>
              {xs.map((x) => (
                <TableRow key={x}><TableCell>{fx(x)}</TableCell>
                  {series.map((s) => { const p = s.points.find((q) => q.x === x); return <TableCell key={s.name} align="right">{p && p.y !== null ? fy(p.y) : ''}</TableCell>; })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      ) : (
        <Box sx={{ position: 'relative' }}>
          <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`${title}${yLabel ? `, ${yLabel}` : ''}`} style={{ display: 'block' }}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={m.l} x2={W - m.r} y1={sy(t)} y2={sy(t)} stroke={GRID} strokeWidth={1} />
                <text x={m.l - 6} y={sy(t) + 4} textAnchor="end" fontSize={11} fill={INK_2}>{fy(t)}</text>
              </g>
            ))}
            {xTicks.map((x) => <text key={x} x={sx(x)} y={H - 8} textAnchor="middle" fontSize={11} fill={INK_2}>{fx(x)}</text>)}
            {series.map((s, i) => {
              const pts = s.points.filter((p) => p.y !== null && Number.isFinite(p.y as number)).sort((a, b) => a.x - b.x);
              const d = pts.map((p, j) => `${j ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y as number).toFixed(1)}`).join('');
              const color = SERIES_COLORS[i % SERIES_COLORS.length];
              return (
                <g key={s.name}>
                  <path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                  {pts.length <= 30 && pts.map((p) => <circle key={p.x} cx={sx(p.x)} cy={sy(p.y as number)} r={4} fill={color} stroke="#ffffff" strokeWidth={2} />)}
                </g>
              );
            })}
            {hx !== null && <line x1={sx(hx)} x2={sx(hx)} y1={m.t} y2={H - m.b} stroke={INK_2} strokeWidth={1} strokeDasharray="3 3" />}
            <rect x={m.l} y={m.t} width={W - m.l - m.r} height={H - m.t - m.b} fill="transparent" onMouseMove={onMove} onMouseLeave={() => setHover(null)} />
          </svg>
          {hx !== null && (
            <Box sx={{ position: 'absolute', top: 4, left: `${(sx(hx) / W) * 100}%`, transform: sx(hx) > W / 2 ? 'translateX(-105%)' : 'translateX(5%)',
              bgcolor: 'background.paper', border: 1, borderColor: 'divider', borderRadius: 1, p: 1, pointerEvents: 'none', boxShadow: 1, minWidth: 120 }}>
              <Typography variant="caption" color="text.secondary">{xLabel ? `${xLabel} ` : ''}{fx(hx)}</Typography>
              {series.map((s, i) => {
                const p = s.points.find((q) => q.x === hx);
                return p && p.y !== null ? (
                  <Box key={s.name} sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                    <Box sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: SERIES_COLORS[i % SERIES_COLORS.length] }} />
                    <Typography variant="caption">{s.name}: <b>{fy(p.y)}</b></Typography>
                  </Box>
                ) : null;
              })}
            </Box>
          )}
        </Box>
      )}
    </Box>
  );
}
