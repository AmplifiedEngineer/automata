import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const {
  TracerProvider,
  BatchSpanProcessor,
}: typeof import("@opentelemetry/sdk-trace") = require("@opentelemetry/sdk-trace");
const {
  OTLPTraceExporter,
}: typeof import("@opentelemetry/exporter-trace-otlp-http") = require("@opentelemetry/exporter-trace-otlp-http");
export function tracing() {
  const tracesEndpoint = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim();
  const baseEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim().replace(/\/+$/, "");
  const endpoint =
    tracesEndpoint ||
    (baseEndpoint
      ? baseEndpoint.endsWith("/v1/traces")
        ? baseEndpoint
        : baseEndpoint + "/v1/traces"
      : undefined);
  const provider = endpoint
    ? new TracerProvider({
        spanProcessors: [
          new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: endpoint }) }),
        ],
      })
    : undefined;
  return {
    tracer: provider?.getTracer(process.env.OTEL_SERVICE_NAME || "ae-automata"),
    endpoint,
    sampler: process.env.OTEL_TRACES_SAMPLER || "parentbased_always_on",
    samplerArg: process.env.OTEL_TRACES_SAMPLER_ARG || null,
    shutdown: async () => {
      if (provider) {
        await provider.forceFlush();
        await provider.shutdown();
      }
    },
  };
}
