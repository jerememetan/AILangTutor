import { randomUUID } from 'node:crypto';
import { pcmSampleRate } from '../../src/lesson/lesson-contract.ts';
import type { LevelId, ToolMode } from '../../src/lesson/lesson-contract.ts';
import {
  challengeScenarioInstructions, challengeTurnInstructions, coachingInstructions, lessonPlanRequest, planInstructions,
  jiwonIdentity, whiteboardWriteInstructions,
} from './agent/prompts.ts';
import type { CoachingContext } from './agent/prompts.ts';
import { runAgentTurn } from './agent/runTurn.ts';
import { avatarActionTool, extractAvatarStageDirections, promisesImmediateAvatarAction, requestedWaveOrClap } from './agent/avatarTools.ts';
import { agentTools } from './agent/tools.ts';
import { confirmsWhiteboardWrite, handleWhiteboardCommand, requestsWhiteboardNotes, whiteboardTool } from './agent/whiteboardTools.ts';
import type { RoomTurn } from './agent/whiteboardTools.ts';
import { readAssessment } from './assessment.ts';
import { readChallengeAssessment, readChallengeScenario } from './challenge.ts';
import type { ChallengeAssessment, ChallengeContext, ChallengeGoals, ChallengeScenario } from './challenge.ts';
import { exchange, InworldRealtimeError, send, ToolCallingRestrictedError } from './inworld/socket.ts';
import { readLessonPlan } from './lessonPlan.ts';
import type { LessonPlan } from './lessonPlan.ts';
import type { Assessment } from './session.ts';
import { memoryInstructions, memoryTool, readMemory } from './learningMemory.ts';
import type { MemoryContext } from './learningMemory.ts';

export { InworldRealtimeError } from './inworld/socket.ts';

type ConnectSocket = (url: string, headers: Record<string, string>) => WebSocket;
const connectSocket: ConnectSocket = (url, headers) => {
  // Node's WebSocket supports server-side handshake headers through its Undici options.
  const NodeWebSocket = WebSocket as unknown as new (url: string, options: { headers: typeof headers }) => WebSocket;
  return new NodeWebSocket(url, { headers });
};

const pcm = { type: 'audio/pcm', rate: pcmSampleRate };
const sttModel = 'inworld/inworld-stt-1';
const vocabulary = ['안녕하세요', '한글'];
const hangul = /\p{Script=Hangul}/u;
const hanOrKana = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const audioChunkBytes = pcmSampleRate * 2 / 10;
const writeNotesTool = whiteboardTool('write_whiteboard');
const writeNotesStage = { finalTool: writeNotesTool, actions: [], maxTokens: agentTools.coaching.maxTokens };

export type RealtimeRoom = {
  readonly toolMode: ToolMode;
  plan(level: LevelId, memory?: string): Promise<LessonPlan>;
  remember(previous: string, context: MemoryContext): Promise<string>;
  transcribe(audio: Uint8Array): Promise<string>;
  evaluate(audio: Uint8Array | string, context: CoachingContext, roomTurn?: RoomTurn): Promise<{ transcript: string; result: Assessment | null }>;
  planChallenge(level: LevelId, goals: ChallengeGoals): Promise<ChallengeScenario>;
  assessChallenge(audio: Uint8Array | string, context: ChallengeContext): Promise<{ transcript: string; result: ChallengeAssessment | null }>;
};

export type RealtimeProvider = {
  room(signal: AbortSignal, initialMode?: ToolMode): RealtimeRoom;
};

async function transcribe(socket: WebSocket, signal: AbortSignal, audio: Uint8Array, reviewOnly = false) {
  let committedId: string | undefined;
  const transcript = await exchange(socket, signal, 'speech transcription', (event) => {
    if (event.type === 'input_audio_buffer.committed') committedId = event.item_id;
    if (!committedId || event.item_id !== committedId) return;
    if (event.type === 'conversation.item.input_audio_transcription.failed') {
      throw new InworldRealtimeError('speech transcription', 'Inworld could not transcribe the recording');
    }
    if (event.type === 'conversation.item.input_audio_transcription.completed') {
      return event.transcript?.trim().slice(0, 1500) ?? '';
    }
  }, () => {
    for (let offset = 0; offset < audio.length; offset += audioChunkBytes) {
      const chunk = audio.subarray(offset, offset + audioChunkBytes);
      send(socket, { type: 'input_audio_buffer.append', audio: Buffer.from(chunk).toString('base64') });
    }
    send(socket, { type: 'input_audio_buffer.commit' });
  });
  // Draft audio must not become conversation history before the learner sends it.
  if (reviewOnly && committedId) send(socket, { type: 'conversation.item.delete', item_id: committedId });
  return transcript;
}

function sendLearnerText(socket: WebSocket, text: string) {
  send(socket, {
    type: 'conversation.item.create',
    item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] },
  });
}

export function createRealtimeProvider(env: NodeJS.ProcessEnv, connect = connectSocket, fetcher = fetch): RealtimeProvider | null {
  const apiKey = env.INWORLD_API_KEY;
  if (!apiKey) return null;
  const useHttpTranscription = env.INWORLD_TRANSCRIPTION_TRANSPORT === 'https';
  const model = env.INWORLD_LESSON_MODEL || 'openai/gpt-6-luna';
  const session = {
    type: 'realtime',
    model,
    instructions: jiwonIdentity,
    ...(model === 'openai/gpt-6-luna' && { text_generation_config: { reasoning: { effort: 'NONE' } } }),
    output_modalities: ['text'],
    max_output_tokens: 350,
    audio: {
      input: { format: pcm, transcription: { model: sttModel, prompts: vocabulary }, turn_detection: null },
    },
    providerData: { auto_tool_response: false },
  };

  function encodeWav(audio: Uint8Array) {
    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + audio.byteLength, 4);
    header.write('WAVEfmt ', 8);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20); // PCM
    header.writeUInt16LE(1, 22); // mono
    header.writeUInt32LE(pcmSampleRate, 24);
    header.writeUInt32LE(pcmSampleRate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36);
    header.writeUInt32LE(audio.byteLength, 40);
    return Buffer.concat([header, audio]).toString('base64');
  }

  async function transcribeHttps(audio: string, signal: AbortSignal, language?: string) {
    try {
      const response = await fetcher('https://api.inworld.ai/stt/v1/transcribe', {
        method: 'POST',
        headers: { Authorization: `Basic ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transcribeConfig: { modelId: sttModel, audioEncoding: 'LINEAR16', sampleRateHertz: pcmSampleRate,
            numberOfChannels: 1, ...(language && { language }) },
          audioData: { content: audio },
        }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new InworldRealtimeError('speech transcription', `HTTPS endpoint returned ${response.status}`);
      }
      const transcript = (await response.json())?.transcription?.transcript;
      return typeof transcript === 'string' ? transcript.trim().slice(0, 1500) : '';
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof InworldRealtimeError) throw error;
      throw new InworldRealtimeError('speech transcription', 'HTTPS endpoint could not transcribe the recording');
    }
  }

  async function transcribeLearner(socket: WebSocket, signal: AbortSignal, audio: Uint8Array, reviewOnly = false) {
    if (useHttpTranscription) {
      const wav = encodeWav(audio);
      const automatic = await transcribeHttps(wav, signal);
      if (!hanOrKana.test(automatic)) return automatic;
      try {
        const korean = await transcribeHttps(wav, signal, 'ko-KR');
        if (hangul.test(korean) && !hanOrKana.test(korean)) return korean;
      } catch {
        signal.throwIfAborted();
      }
      return '';
    }
    const transcript = await transcribe(socket, signal, audio, reviewOnly);
    // Keep auto-detection for bilingual conversation, but recheck unexpected script before grading.
    if (!hanOrKana.test(transcript)) return transcript;
    try {
      const response = await fetcher('https://api.inworld.ai/stt/v1/transcribe', {
        method: 'POST',
        headers: { Authorization: `Basic ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transcribeConfig: {
            modelId: sttModel,
            audioEncoding: 'LINEAR16',
            sampleRateHertz: pcmSampleRate,
            numberOfChannels: 1,
            language: 'ko',
          },
          audioData: { content: Buffer.from(audio).toString('base64') },
        }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      });
      if (response.ok) {
        const retry = (await response.json())?.transcription?.transcript;
        const korean = typeof retry === 'string' ? retry.trim().slice(0, 1500) : '';
        if (hangul.test(korean) && !hanOrKana.test(korean)) return korean;
      } else {
        await response.body?.cancel();
      }
    } catch {
      signal.throwIfAborted();
    }
    return '';
  }

  return {
    room(signal, initialMode = 'native') {
      let useTools = initialMode === 'native';
      let socket: WebSocket | undefined;
      let idleTimer: NodeJS.Timeout | undefined;
      let previous = Promise.resolve();
      const disconnect = () => {
        clearTimeout(idleTimer);
        socket?.close();
        socket = undefined;
      };
      signal.addEventListener('abort', disconnect, { once: true });

      async function run<T>(work: (connected: WebSocket, activeSignal: AbortSignal) => Promise<T>) {
        const next = previous.then(async () => {
          clearTimeout(idleTimer);
          const timeout = AbortSignal.timeout(40_000);
          const activeSignal = AbortSignal.any([signal, timeout]);
          try {
            activeSignal.throwIfAborted();
            if (socket?.readyState !== WebSocket.OPEN) {
              const url = `wss://api.inworld.ai/api/v1/realtime/session?key=${randomUUID()}&protocol=realtime`;
              socket = connect(url, { Authorization: `Basic ${apiKey}` });
              const connected = socket;
              await exchange(connected, activeSignal, 'WebSocket connection', (event) => event.type === 'session.created' ? true : undefined);
              await exchange(connected, activeSignal, 'session configuration', (event) => event.type === 'session.updated' ? true : undefined,
                () => send(connected, { type: 'session.update', session: {
                  ...session,
                  ...(useTools && { tools: [agentTools.coaching.finalTool, ...agentTools.coaching.actions] }),
                } }));
            }
            return await work(socket, activeSignal);
          } catch (error) {
            disconnect();
            if (timeout.aborted && !signal.aborted) throw new InworldRealtimeError('lesson request', 'timed out waiting for Inworld');
            throw error;
          } finally {
            // A closed browser tab may leave the room without posting an explicit end request.
            if (socket) idleTimer = setTimeout(disconnect, 120_000).unref();
          }
        });
        previous = next.then(() => {}, () => {});
        return next;
      }

      function planLesson(level: LevelId, memory = '') {
        return run((connected, activeSignal) => {
          sendLearnerText(connected, lessonPlanRequest);
          return runAgentTurn(
            connected, activeSignal, agentTools.lessonPlan, useTools,
            planInstructions(level, memory), (output) => readLessonPlan(output, level),
          );
        });
      }

      return {
        get toolMode(): ToolMode { return useTools ? 'native' : 'restricted'; },
        async plan(level, memory) {
          try {
            return await planLesson(level, memory);
          } catch (error) {
            if (!(error instanceof ToolCallingRestrictedError) || signal.aborted) throw error;
            // The rejected response may still have pending events. Retry on a fresh connection.
            console.info('[Verba] Inworld restricted native tool calls for this lesson. Using structured text actions.');
            useTools = false;
            return planLesson(level, memory);
          }
        },
        transcribe: (audio) => run((connected, activeSignal) => transcribeLearner(connected, activeSignal, audio, true)),
        remember: (previous, context) => run((connected, activeSignal) => runAgentTurn(
          // Use the same output budget as lesson planning. A larger request may be rejected by the workspace.
          connected, activeSignal, { finalTool: memoryTool, actions: [], maxTokens: agentTools.lessonPlan.maxTokens }, useTools,
          memoryInstructions(previous, context), readMemory,
        )),
        evaluate: (audio, context, roomTurn) => run(async (connected, activeSignal) => {
          const transcript = typeof audio === 'string' ? audio : await transcribeLearner(connected, activeSignal, audio);
          if (!transcript) return { transcript, result: null };
          if (!useTools && roomTurn) {
            const boardReply = handleWhiteboardCommand(transcript, roomTurn);
            if (boardReply) return { transcript, result: boardReply };
          }
          if (useHttpTranscription || typeof audio === 'string') sendLearnerText(connected, transcript);

          const instructions = coachingInstructions(context, transcript);
          const assess = (prompt: string) => runAgentTurn(connected, activeSignal, agentTools.coaching, useTools,
            prompt, readAssessment, roomTurn);
          let result = await assess(instructions);
          // Native calls have already executed and Jiwon has received their results.
          if (useTools) return { transcript, result };

          const requestsNotes = roomTurn && requestsWhiteboardNotes(transcript, context.previousReply.english);
          if (roomTurn && !(roomTurn.wroteNotes && roomTurn.snapshot().whiteboard.open) &&
            (requestsNotes || confirmsWhiteboardWrite(result.english))) {
            const write = await runAgentTurn(connected, activeSignal, writeNotesStage, useTools,
              whiteboardWriteInstructions(context, transcript, roomTurn.snapshot()),
              (output) => roomTurn.execute(writeNotesTool.name, output));
            if (write.ok) {
              result = await assess(instructions + '\nThe requested notes have been saved and are visible. Acknowledge them briefly without repeating the write.');
            }
            if (!write.ok || !roomTurn.snapshot().whiteboard.open) {
              result = {
                verdict: 'discussion', evidence: null, english: 'I couldn’t write that on the whiteboard. Could you ask me again?',
                korean: null, gaveExample: false,
              };
            }
          }
          const requestedGesture = requestedWaveOrClap(transcript);
          let stageDirection = extractAvatarStageDirections(result.english);
          if (roomTurn && !roomTurn.queuedAvatar && !requestedGesture && !stageDirection && promisesImmediateAvatarAction(result.english)) {
            result = await assess(instructions + '\nYou said you would do a gesture, but no action was accepted. Use the avatar tool if you mean to do it now. If you meant later, say so naturally.');
            stageDirection = extractAvatarStageDirections(result.english);
            if (!roomTurn.queuedAvatar && !stageDirection && promisesImmediateAvatarAction(result.english)) {
              result = { ...result, english: 'I couldn’t do that just now.' };
            }
          }
          if (stageDirection) {
            result = { ...result, english: stageDirection.english || 'Let’s keep going.' };
          }
          const gesture = requestedGesture ?? stageDirection?.action;
          if (roomTurn && !roomTurn.queuedAvatar && gesture) {
            const action = roomTurn.execute(avatarActionTool.name, JSON.stringify({ action: gesture }));
            if (!action.ok && requestedGesture) result = { ...result, english: 'Give me a moment.' };
          }
          return { transcript, result };
        }),
        planChallenge: (level, goals) => run((connected, activeSignal) => runAgentTurn(
          connected, activeSignal, agentTools.challengePlan, useTools,
          challengeScenarioInstructions(level, goals), (output) => readChallengeScenario(output, goals),
        )),
        assessChallenge: (audio, context) => run(async (connected, activeSignal) => {
          const transcript = typeof audio === 'string' ? audio : await transcribeLearner(connected, activeSignal, audio);
          if (transcript && (useHttpTranscription || typeof audio === 'string')) sendLearnerText(connected, transcript);
          const result = transcript ? await runAgentTurn(
            connected, activeSignal, agentTools.challengeAssessment, useTools,
            challengeTurnInstructions(context, transcript), readChallengeAssessment,
          ) : null;
          return { transcript, result };
        }),
      };
    },
  };
}
