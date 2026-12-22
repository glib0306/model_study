import React from 'react';
import { MenuItem, TextField } from '@mui/material';
import { useApi } from './kit';

export interface ModelVersionOpt { id: number; model_id: number; model_name: string; version_no: number; format: string; lifecycle: string; label: string; task: string | null; languages: string[] }
export interface DatasetVersionOpt { id: number; dataset_id: number; dataset_name: string; version_no: number; status: string; row_count: number | null; has_splits: boolean; label: string;
  text_column: string | null; label_column: string | null; language_column: string | null }

export function ModelVersionSelect({ label, value, onChange, query = '', allowEmpty, sx }: {
  label: string; value: number | ''; onChange: (id: number | '', opt?: ModelVersionOpt) => void; query?: string; allowEmpty?: boolean; sx?: object;
}) {
  const { data } = useApi<{ versions: ModelVersionOpt[] }>(`/models/versions${query ? `?${query}` : ''}`);
  const opts = data ? data.versions : [];
  return (
    <TextField select size="small" label={label} value={opts.some((o) => o.id === value) ? value : ''} sx={{ minWidth: 280, ...sx }}
      onChange={(e) => { const id = e.target.value === '' ? '' : Number(e.target.value); onChange(id, opts.find((o) => o.id === id)); }}>
      {allowEmpty && <MenuItem value="">-</MenuItem>}
      {opts.map((o) => <MenuItem key={o.id} value={o.id}>{o.label} · {o.lifecycle} · #{o.id}</MenuItem>)}
    </TextField>
  );
}

export function DatasetVersionSelect({ label, value, onChange, splitsOnly, sx }: {
  label: string; value: number | ''; onChange: (id: number | '', opt?: DatasetVersionOpt) => void; splitsOnly?: boolean; sx?: object;
}) {
  const { data } = useApi<{ versions: DatasetVersionOpt[] }>(`/datasets/versions?status=ready${splitsOnly ? '&splits=true' : ''}`);
  const opts = data ? data.versions : [];
  return (
    <TextField select size="small" label={label} value={opts.some((o) => o.id === value) ? value : ''} sx={{ minWidth: 280, ...sx }}
      onChange={(e) => { const id = e.target.value === '' ? '' : Number(e.target.value); onChange(id, opts.find((o) => o.id === id)); }}>
      {opts.map((o) => <MenuItem key={o.id} value={o.id}>{o.label} · {o.row_count ?? '?'} rows{o.has_splits ? ' · split' : ''}</MenuItem>)}
    </TextField>
  );
}
