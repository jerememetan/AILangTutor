import { InworldRealtimeError, requestOutput, sendToolOutput } from '../inworld/socket.ts';
import { responseInstructions } from './prompts.ts';
import type { AgentStage } from './tools.ts';
import type { RoomTurn } from './whiteboardTools.ts';

const maxRoomCalls = 6;

export async function runAgentTurn<T>(
  socket: WebSocket, signal: AbortSignal, stage: AgentStage, useTools: boolean,
  instructions: string, parse: (output: string) => T, roomTurn?: RoomTurn,
) {
  const { finalTool: tool, actions, maxTokens } = stage;
  const actionNames = new Set(actions.map(({ name }) => name));
  let roomCallsRemaining = maxRoomCalls;
  const seenCalls = new Set<string>();
  while (true) {
    const canUseRoom = Boolean(useTools && roomTurn && actions.length && roomCallsRemaining);
    const tools = useTools ? [tool, ...(canUseRoom ? actions : [])] : [];
    const prompt = responseInstructions(instructions, tool, useTools, canUseRoom, roomTurn?.snapshot());
    const response = await requestOutput(socket, signal, tool.name, tools, prompt, maxTokens);
    for (const call of response.calls) {
      if (seenCalls.has(call.id)) throw new InworldRealtimeError(tool.name, 'reused tool call ID');
      seenCalls.add(call.id);
    }

    // Keep the assessment open until the model has read the results of its room calls.
    if (canUseRoom && roomTurn && response.calls.some((call) => call.name !== tool.name)) {
      for (const call of response.calls) {
        if (call.name === tool.name) {
          sendToolOutput(socket, call, { ok: false, error: 'Submit the assessment after reviewing the room tool results.' });
        } else if (roomCallsRemaining > 0) {
          roomCallsRemaining--;
          const result = actionNames.has(call.name)
            ? roomTurn.execute(call.name, call.arguments)
            : { ok: false, error: 'This tool is unavailable in this stage.', roomState: roomTurn.snapshot() };
          sendToolOutput(socket, call, result);
        } else {
          sendToolOutput(socket, call, { ok: false, error: 'Room tool limit reached for this turn.', roomState: roomTurn.snapshot() });
        }
      }
      continue;
    }
    const [call] = response.calls;
    if (useTools && (response.calls.length !== 1 || call?.name !== tool.name)) {
      throw new InworldRealtimeError(tool.name, 'invalid tool call');
    }
    const output = useTools ? call.arguments : response.text.replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
    if (!output) throw new InworldRealtimeError(tool.name, 'model response did not include an answer');
    let value: T;
    try {
      value = parse(output);
    } catch {
      throw new InworldRealtimeError(tool.name, 'model output did not match the lesson format');
    }
    if (call) sendToolOutput(socket, call, { received: true });
    return value;
  }
}
