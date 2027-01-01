import { createFetchInstrumentation } from './trace/instrumentation.ts';
import { createQuickJsSpanExporter } from './trace/QuickJsSpanExporter.ts';
import { createSimpleSpanProcessor } from './trace/SimpleSpanProcessor.ts';
import {
  createTracerProvider,
  setGlobalTracerProvider,
} from './trace/TracerProvider.ts';

const { OTEL_SERVICE_NAME, OTEL_SERVICE_NAMESPACE, HOSTNAME } = process.env;
const resource = {
  'service.name': OTEL_SERVICE_NAME || 'nginx',
  'service.version': ngx.version,
  ...(OTEL_SERVICE_NAMESPACE && {
    'service.namespace': OTEL_SERVICE_NAMESPACE,
  }),
  ...(HOSTNAME && { 'service.instance.id': HOSTNAME }),
};
const exporter = createQuickJsSpanExporter();
const processor = createSimpleSpanProcessor(exporter);
setGlobalTracerProvider(
  createTracerProvider(resource).addSpanProcessor(processor),
);
createFetchInstrumentation();

export default {};
