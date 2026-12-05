import { randomUUID } from 'node:crypto';
import { avatarActionDestination, avatarActions } from '../../../src/lesson/room-state.ts';
import type { AvatarActionOutcome, AvatarState } from '../../../src/lesson/room-state.ts';
import type { FunctionTool } from './tools.ts';

export const avatarActionTool: FunctionTool = {
  type: 'function',
  name: 'play_avatar_action',
  description: 'Queue a gesture or movement for Jiwon. Steps use the learner’s screen direction. Queued means the browser still has to play it.',
  parameters: {
    type: 'object', additionalProperties: false, required: ['action'],
    properties: { action: { type: 'string', enum: avatarActions } },
  },
};

export function queueAvatarAction(current: AvatarState | undefined, args: Record<string, unknown>) {
  const action = avatarActions.find((name) => name === args.action);
  if (Object.keys(args).length !== 1 || !action) return { error: 'Choose one supported avatar action.' };
  if (current?.action.status === 'queued') return { error: 'Jiwon is already performing an action. Wait for it to finish.' };
  const position = current?.position ?? 'center';
  if (['step_left', 'step_right', 'return_to_center'].includes(action) && avatarActionDestination(action, position) === position) {
    return { error: `Jiwon is already at the ${position} of the stage.` };
  }
  const avatar: AvatarState = { position, action: { id: randomUUID(), name: action, status: 'queued' } };
  return { avatar };
}

export function acknowledgeAvatarAction(avatar: AvatarState, outcome: AvatarActionOutcome): AvatarState {
  if (avatar.action.status !== 'queued') return avatar;
  return {
    position: outcome === 'completed' ? avatarActionDestination(avatar.action.name, avatar.position) : avatar.position,
    action: { ...avatar.action, status: outcome },
  };
}
