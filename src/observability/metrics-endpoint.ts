// Metrics Endpoint - Exposes Prometheus metrics

import { register } from "../core/metrics.js";

export async function generateMetrics(): Promise<string> {
  return await register.metrics();
}

export function getContentType(): string {
  return register.contentType;
}