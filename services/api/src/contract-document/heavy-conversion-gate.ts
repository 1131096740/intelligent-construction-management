import { ConcurrencyGate, parsePositiveIntEnv, type AcquireOptions } from "../common/concurrency-gate";

export const HEAVY_CONVERSION_BUSY_MESSAGE = "文档 PDF 转换服务正忙，请稍后重试";

/**
 * Process-wide single-slot concurrency gate shared by `docx4j` (JVM ~1 GiB peak)
 * and LibreOffice (`soffice`) conversions so parallel document conversions never
 * collide and OOM the single-host 3.6 GiB server.
 */
export const heavyDocumentConversionGate = new ConcurrencyGate({
  name: "heavy-document-conversion",
  maxConcurrency: parsePositiveIntEnv(process.env.HEAVY_DOC_CONVERSION_MAX_CONCURRENCY, 1, {
    min: 1,
    max: 4
  }),
  maxQueueSize: parsePositiveIntEnv(process.env.HEAVY_DOC_CONVERSION_MAX_QUEUE, 8, {
    min: 0,
    max: 32
  }),
  queueTimeoutMs: parsePositiveIntEnv(process.env.HEAVY_DOC_CONVERSION_QUEUE_TIMEOUT_MS, 60_000, {
    min: 100,
    max: 300_000
  }),
  busyMessage: HEAVY_CONVERSION_BUSY_MESSAGE
});

export function withHeavyDocumentConversionGate<T>(
  task: () => Promise<T>,
  options: AcquireOptions = {}
): Promise<T> {
  return heavyDocumentConversionGate.run(task, options);
}
