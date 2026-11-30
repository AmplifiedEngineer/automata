import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {BasicTracerProvider,BatchSpanProcessor}:typeof import("@opentelemetry/sdk-trace-base")=require("@opentelemetry/sdk-trace-base");
const {OTLPTraceExporter}:typeof import("@opentelemetry/exporter-trace-otlp-http")=require("@opentelemetry/exporter-trace-otlp-http");
export function tracing() {
  const provider =
    process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || process.env.OTEL_EXPORTER_OTLP_ENDPOINT
      ? new BasicTracerProvider({
          spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter({url:process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT}))],
        })
      : undefined;
  return { tracer: provider?.getTracer("ae-workbench"), shutdown: async () => {if(provider){await provider.forceFlush();await provider.shutdown();}} };
}
