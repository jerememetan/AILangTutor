import { randomUUID } from 'node:crypto';
import type { FunctionTool } from '../agent/tools.ts';

type RealtimeErrorDetails = { type?: string; code?: string | number; param?: string; message?: string };
type RealtimeEvent = {
  type: string;
  item_id?: string;
  transcript?: string;
  response_id?: string;
  output_index?: number;
  response?: {
    id: string;
    status: string;
    metadata?: Record<string, string>;
    status_details?: { reason?: string; error?: RealtimeErrorDetails };
  };
  error?: RealtimeErrorDetails;
  name?: string;
  arguments?: string;
  call_id?: string;
  text?: string;
};

type ToolCall = { id: string; name: string; arguments: string; index: number };

export class InworldRealtimeError extends Error {
  constructor(stage: string, detail: string) {
    super('Inworld Realtime failed during ' + stage + ' (' + detail + ').');
  }
}

export class ToolCallingRestrictedError extends InworldRealtimeError {}

function toolCallingRestricted(error: RealtimeErrorDetails | undefined) {
  return typeof error?.message === 'string' && /tool calling is currently restricted on your plan/i.test(error.message);
}

function diagnosticCode(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 9999) return String(value);
  if (typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,48}$/.test(value)) return value;
}

function outputBudgetDiagnostic(error?: RealtimeErrorDetails) {
  // The provider's full error message can include private request data. Report the known field only.
  return typeof error?.message === 'string' && /max[_ ](?:output[_ ]|completion[_ ])?tokens|output token (?:limit|budget|maximum)/i.test(error.message)
    ? 'provider mentioned the output-token limit' : undefined;
}

export function send(socket: WebSocket, event: object) {
  socket.send(JSON.stringify(event));
}

export function exchange<T>(
  socket: WebSocket,
  signal: AbortSignal,
  stage: string,
  receive: (event: RealtimeEvent) => T | undefined,
  start?: () => void,
): Promise<T> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  return new Promise((resolve, reject) => {
    const listeners = new AbortController();
    const finish = () => listeners.abort();
    const fail = (error: unknown) => { finish(); reject(error); };
    const options = { signal: listeners.signal };
    socket.addEventListener('error', (event) => {
      const { error } = event as ErrorEvent;
      const code = diagnosticCode(error?.cause?.code ?? error?.code);
      fail(new InworldRealtimeError(stage, code ? 'WebSocket error ' + code : 'WebSocket error'));
    }, options);
    socket.addEventListener('close', (event) => {
      const code = diagnosticCode(event.code);
      fail(new InworldRealtimeError(stage, code ? 'WebSocket closed with code ' + code : 'WebSocket closed'));
    }, options);
    deadline.addEventListener('abort', () => {
      fail(signal.aborted ? signal.reason : new InworldRealtimeError(stage, 'timed out waiting for Inworld'));
    }, options);
    socket.addEventListener('message', (message: MessageEvent) => {
      try {
        if (typeof message.data !== 'string') return;
        const event = JSON.parse(message.data) as RealtimeEvent;
        if (event.type === 'error') {
          if (toolCallingRestricted(event.error)) {
            throw new ToolCallingRestrictedError(stage, 'tool calling is restricted');
          }
          const details = [...[event.error?.type, event.error?.code, event.error?.param].map(diagnosticCode), outputBudgetDiagnostic(event.error)].filter(Boolean);
          throw new InworldRealtimeError(stage, ['request rejected', ...details].join(', '));
        }
        const result = receive(event);
        if (result !== undefined) { finish(); resolve(result); }
      } catch (error) {
        fail(error);
      }
    }, options);
    try {
      deadline.throwIfAborted();
      start?.();
    } catch (error) {
      fail(error);
    }
  });
}

export function requestOutput(
  socket: WebSocket, signal: AbortSignal, stage: string, tools: FunctionTool[],
  instructions: string, maxTokens: number, inheritSessionTools: boolean,
) {
  const requestId = randomUUID();
  let responseId: string | undefined;
  const calls = new Map<string, ToolCall>();
  const textParts: string[] = [];
  return exchange(socket, signal, `${stage} [max_output_tokens=${maxTokens}]`, (event) => {
    if (event.type === 'response.created' && event.response && event.response.metadata?.request_id === requestId) {
      responseId = event.response.id;
    }
    if (!responseId) return;
    if (tools.length && event.type === 'response.function_call_arguments.done' && event.response_id === responseId) {
      if (!event.name || !event.call_id || typeof event.arguments !== 'string') {
        throw new InworldRealtimeError(stage, 'invalid tool call');
      }
      if (!calls.has(event.call_id)) {
        calls.set(event.call_id, {
          id: event.call_id, name: event.name, arguments: event.arguments, index: event.output_index ?? calls.size,
        });
      }
    }
    if (!tools.length && event.type === 'response.output_text.done' && event.response_id === responseId &&
      typeof event.text === 'string') {
      textParts.push(event.text);
    }
    if (event.type === 'response.done' && event.response?.id === responseId) {
      if (event.response.status !== 'completed') {
        const details = event.response.status_details;
        if (toolCallingRestricted(details?.error)) {
          throw new ToolCallingRestrictedError(stage, 'tool calling is restricted');
        }
        const codes = [...[event.response.status, details?.reason, details?.error?.type, details?.error?.code, details?.error?.param]
          .map(diagnosticCode), outputBudgetDiagnostic(details?.error)].filter(Boolean);
        throw new InworldRealtimeError(stage, ['model response did not complete', ...codes].join(', '));
      }
      return { calls: [...calls.values()].sort((a, b) => a.index - b.index), text: textParts.join('').trim() };
    }
  }, () => send(socket, {
    type: 'response.create',
    response: {
      output_modalities: ['text'],
      ...(tools.length ? { tool_choice: 'required' } : {}),
      ...(tools.length && !inheritSessionTools ? { tools } : {}),
      max_output_tokens: maxTokens,
      metadata: { request_id: requestId },
      instructions,
    },
  }));
}

export function sendToolOutput(socket: WebSocket, call: ToolCall, result: object) {
  send(socket, {
    type: 'conversation.item.create',
    item: { type: 'function_call_output', call_id: call.id, output: JSON.stringify(result) },
  });
}
