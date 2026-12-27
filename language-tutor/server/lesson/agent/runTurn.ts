import { InworldRealtimeError, requestOutput, sendToolOutput } from '../inworld/socket.ts';
import { LessonPlanFormatError } from '../lessonPlan.ts';
import { LearningMemoryFormatError } from '../learningMemory.ts';
import { AssessmentFormatError } from '../assessment.ts';
import { responseInstructions } from './prompts.ts';
import type { AgentStage } from './tools.ts';
import { agentTools } from './tools.ts';
import type { RoomTurn } from './whiteboardTools.ts';

const maxRoomCalls = 6;

function readRoomActions(output: string) {
  const value = JSON.parse(output);
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, 'roomActions')) return null;
  if (Object.keys(value).length !== 1 || !Array.isArray(value.roomActions) ||
    !value.roomActions.length || value.roomActions.length > maxRoomCalls) throw new Error('Invalid room actions.');
  return value.roomActions.map((action: { name?: unknown; arguments?: unknown } | null) => {
    if (typeof action?.name !== 'string' || !action.arguments ||
      typeof action.arguments !== 'object' || Array.isArray(action.arguments)) throw new Error('Invalid room action.');
    return { name: action.name, arguments: JSON.stringify(action.arguments) };
  });
}

export async function runAgentTurn<T>(
  socket: WebSocket, signal: AbortSignal, stage: AgentStage, useTools: boolean,
  instructions: string, parse: (output: string) => T, roomTurn?: RoomTurn,
) {
  const { finalTool: tool, actions, maxTokens } = stage;
  const actionNames = new Set(actions.map(({ name }) => name));
  let roomCallsRemaining = maxRoomCalls;
  const seenCalls = new Set<string>();
  let roomResults: object[] = [];

  function executeAction(name: string, argumentsJson: string) {
    if (!roomTurn) throw new InworldRealtimeError(tool.name, 'room state unavailable');
    const source = useTools ? 'native' : 'structured';
    if (roomCallsRemaining === 0) {
      const error = 'Room tool limit reached for this turn.';
      roomTurn.calls.push({ name, source, error });
      return { ok: false, error, roomState: roomTurn.snapshot() };
    }
    roomCallsRemaining--;
    if (actionNames.has(name)) return roomTurn.execute(name, argumentsJson, source);
    const error = 'This tool is unavailable in this stage.';
    roomTurn.calls.push({ name, source, error });
    return { ok: false, error, roomState: roomTurn.snapshot() };
  }

  while (true) {
    const roomActions = roomTurn && roomCallsRemaining > 0 ? actions : [];
    const tools = useTools ? [tool, ...roomActions] : [];
    const prompt = responseInstructions(instructions, tool, useTools, roomTurn?.snapshot(), roomActions, roomResults);
    const inheritSessionTools = useTools && stage === agentTools.coaching && roomActions === stage.actions;
    const response = await requestOutput(socket, signal, tool.name, tools, prompt, maxTokens, inheritSessionTools);
    for (const call of response.calls) {
      if (seenCalls.has(call.id)) throw new InworldRealtimeError(tool.name, 'reused tool call ID');
      seenCalls.add(call.id);
    }

    // Keep the assessment open until the model has read the results of its room calls.
    if (roomActions.length && response.calls.some((call) => call.name !== tool.name)) {
      for (const call of response.calls) {
        if (call.name === tool.name) {
          sendToolOutput(socket, call, { ok: false, error: 'Submit the assessment after reviewing the room tool results.' });
        } else {
          sendToolOutput(socket, call, executeAction(call.name, call.arguments));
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
      if (!useTools && roomActions.length) {
        const requestedActions = readRoomActions(output);
        if (requestedActions) {
          roomResults = requestedActions.map((action: { name: string; arguments: string }) => ({
            name: action.name, result: executeAction(action.name, action.arguments),
          }));
          continue;
        }
      }
      value = parse(output);
    } catch (error) {
      const mode = useTools ? 'native' : 'structured text';
      const diagnostic = error instanceof LessonPlanFormatError || error instanceof LearningMemoryFormatError || error instanceof AssessmentFormatError ? error.message
        : error instanceof SyntaxError ? 'Invalid JSON.' : 'Response validation failed.';
      throw new InworldRealtimeError(tool.name,
        `model output did not match the lesson format; ${mode}, ${output.length} characters; ${diagnostic}`);
    }
    if (call) sendToolOutput(socket, call, { received: true });
    return value;
  }
}
