/**
 * Structural host-service types.
 *
 * `@phronia/dsh` does not depend on `@deepseek-ai/*` at runtime, so the host
 * API is described structurally using the documented dsh shapes.
 *
 * `ToolDefinition` (official dsh shape):
 * `{ name, description, parameters, output: { schema }, execute(args, exec),
 *    isConcurrencySafe? }`
 */

export type DisposableLike =
  | (() => void)
  | { dispose?: () => void }
  | undefined;

export type DshEventHandler = (
  payload: unknown,
  next?: () => unknown,
) => unknown;

export interface DshToolOutput {
  schema?: unknown;
  render?: (args: unknown, value: unknown) => unknown;
}

export interface DshToolDefinition {
  name: string;
  description: string;
  parameters: unknown;
  output: DshToolOutput;
  execute: (args: unknown, exec?: unknown) => unknown;
  isConcurrencySafe?: (args: unknown) => boolean;
  /** Host-enforced cooperative timeout budget in milliseconds. */
  timeoutMs?: number;
}

export interface DshToolsService {
  register?: (definition: DshToolDefinition) => DisposableLike;
}
