// OpenTelemetry tracing setup (optional)

let sdk: any = null;
let tracer: any = null;
let traceApi: any = null;
let SpanStatusCode: any = null;
let otelAvailable = false;

try {
  const otel = require("@opentelemetry/api");
  traceApi = otel.trace;
  SpanStatusCode = otel.SpanStatusCode;
  tracer = traceApi.getTracer("nix-super-skill");
  otelAvailable = true;
} catch (e) {
  // OpenTelemetry not available
  otelAvailable = false;
}

export function initTracing(serviceName: string = "nix-super-skill"): void {
  if (!otelAvailable || sdk) return;

  try {
    const sdkNode = require("@opentelemetry/sdk-node");
    const resources = require("@opentelemetry/resources");
    const semanticConventions = require("@opentelemetry/semantic-conventions");
    const pinoInstrumentation = require("@opentelemetry/instrumentation-pino");

    sdk = new sdkNode.NodeSDK({
      resource: new resources.Resource({
        [semanticConventions.SemanticResourceAttributes.SERVICE_NAME]: serviceName,
      }),
      instrumentations: [new pinoInstrumentation.PinoInstrumentation()],
    });

    sdk.start();

    process.on("SIGTERM", () => {
      sdk?.shutdown().catch(console.error);
    });
    // Suppress unused variable warnings
    void sdkNode;
    void resources;
    void semanticConventions;
    void pinoInstrumentation;
  } catch (e) {
    // Failed to initialize, disable tracing
    otelAvailable = false;
  }
}

export interface SpanAttributes {
  [key: string]: string | number | boolean | undefined;
}

export async function withSpan<T>(
  name: string,
  fn: (span: any) => Promise<T>,
  attributes?: SpanAttributes
): Promise<T> {
  if (!otelAvailable || !tracer) {
    // No-op span
    const mockSpan = {
      setAttribute: () => {},
      setStatus: () => {},
      recordException: () => {},
      end: () => {},
    };
    return fn(mockSpan);
  }

  return tracer.startActiveSpan(name, { attributes }, async (span: any) => {
    try {
      const result = await fn(span);
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (error) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: String(error) });
      span.recordException(error as Error);
      throw error;
    } finally {
      span.end();
    }
  });
}

export function getCurrentTraceId(): string | undefined {
  if (!traceApi) return undefined;
  return traceApi.getSpan(traceApi.context.active())?.spanContext().traceId;
}