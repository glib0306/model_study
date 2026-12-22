import React from 'react';
import { useRouter } from 'next/router';
import { Alert, Stack } from '@mui/material';
import { A, ErrorBox, PageHeader, Section, useApi } from '../components/kit';
import OnnxTools from '../components/OnnxTools';
import { ModelVersionSelect } from '../components/pickers';
import { useTx } from '../lib/ui-text';

/** ONNX Studio (section 20). Also serves the Optimization, Quantization and Performance pages via ?tab=. */
export function OnnxStudio({ title, tab = 0 }: { title?: string; tab?: number }) {
  const tx = useTx();
  const router = useRouter();
  const vid = router.query.vid ? Number(router.query.vid) : '';
  const initialTab = router.query.tab ? Number(router.query.tab) : tab;
  const { data, error, reload } = useApi<any>(vid ? `/models/versions/${vid}` : null);
  return (
    <Stack spacing={2}>
      <PageHeader title={title || tx('ONNX Studio')} subtitle={tx('Run, benchmark, optimize and quantize ONNX models on this machine. Results are saved as new versions.')} />
      <ModelVersionSelect label={tx('ONNX model version')} query="format=onnx" value={vid} onChange={(id) => router.replace({ pathname: router.pathname, query: id ? { vid: id, tab: initialTab } : {} })} />
      {!vid && <Alert severity="info">{tx('Pick an ONNX version. Import one under Model Import, or train a model: training exports ONNX automatically.')}</Alert>}
      <ErrorBox error={error} />
      {data && (
        <Section title={`${data.model.name} v${data.version.versionNo}`} actions={<A href={`/models/versions/${data.version.id}`}>{tx('Open version')}</A>}>
          <OnnxTools key={`${data.version.id}-${initialTab}`} versionId={data.version.id} inputs={data.version.inputs} onChanged={reload} initialTab={initialTab} />
        </Section>
      )}
    </Stack>
  );
}

export default function OnnxPage() {
  return <OnnxStudio />;
}
