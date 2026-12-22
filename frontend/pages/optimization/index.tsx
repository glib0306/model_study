import React from 'react';
import { OnnxStudio } from '../onnx';
import { useTx } from '../../lib/ui-text';

export default function OptimizationPage() {
  const tx = useTx();
  return <OnnxStudio title={tx('ONNX Optimization')} tab={2} />;
}
