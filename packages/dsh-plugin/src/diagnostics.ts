/**
 * Diagnostics.
 *
 * Every degraded surface emits exactly one actionable warning. Diagnostics
 * never include prompt text, task text, or secrets.
 */

export interface DshPluginLogger {
  warn?: (message: string) => void;
  info?: (message: string) => void;
  debug?: (message: string) => void;
}

export interface DiagnosticSink {
  logger?: DshPluginLogger;
}

export function diagnostic(sink: DiagnosticSink, message: string): void {
  const text = `[phronia-dsh] ${message}`;
  if (process.env.PHRONIA_DSH_DEBUG === "1") {
    process.stderr.write(`${text}\n`);
  }
  if (typeof sink.logger?.warn === "function") {
    sink.logger.warn(text);
    return;
  }
  process.stderr.write(`${text}\n`);
}

export function diagnoseOnce(
  seen: Set<string>,
  sink: DiagnosticSink,
  key: string,
  message: string,
): void {
  if (seen.has(key)) return;
  seen.add(key);
  diagnostic(sink, message);
}
