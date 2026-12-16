import { randomUUID } from 'node:crypto';
import { avatarActionDestination, avatarActions } from '../../../src/lesson/room-state.ts';
import type { AvatarAction, AvatarActionOutcome, AvatarState } from '../../../src/lesson/room-state.ts';
import type { FunctionTool } from './tools.ts';

export const avatarActionTool: FunctionTool = {
  type: 'function',
  name: 'play_avatar_action',
  description: 'Perform a gesture or move in the lesson as Jiwon. Left and right are from the learner’s perspective.',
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

const stageActions: readonly [RegExp, AvatarAction][] = [
  [/^claps(?: (?:her hands|softly|briefly|enthusiastically))?$/i, 'clap'],
  [/^waves(?: (?:hello|goodbye))?$/i, 'wave'],
  [/^strikes (?:a |her )?(?:victory )?pose$/i, 'victory_pose'],
  [/^(?:(?:does|performs) (?:a )?back[ -]?flip|back[ -]?flips)$/i, 'backflip'],
  [/^(?:steps|moves|walks) (?:to (?:the )?)?left$/i, 'step_left'],
  [/^(?:steps|moves|walks) (?:to (?:the )?)?right$/i, 'step_right'],
  [/^(?:returns|steps|moves|walks) (?:back )?to (?:the )?cent(?:er|re)$/i, 'return_to_center'],
];

export function extractAvatarStageDirections(reply: string) {
  let action: AvatarAction | undefined;
  // Only read marked asides in the model's reply, leaving spoken or quoted phrases alone.
  const english = reply.replace(
    /(?<![^\s.,!?;:])(?:(\*{1,2}|_)([^*_\n]+)\1|\[([^\]\n]+)\]|\(([^)\n]+)\))(?=$|[\s.,!?;:])/g,
    (marker, _emphasis, italic, bracketed, parenthetical) => {
      const direction = (italic ?? bracketed ?? parenthetical).trim().replace(/[.!]+$/, '');
      const match = stageActions.find(([pattern]) => pattern.test(direction));
      if (!match) return marker;
      action ??= match[1];
      return '';
    },
  );
  return action && {
    action,
    english: english.replace(/\s+/g, ' ').replace(/\s+([.,!?;:])/g, '$1')
      .replace(/([.!?])[.,;:]+/g, '$1').replace(/^[.,!?;:\s]+/, '').trim(),
  };
}

const laterGesture = /\b(?:next (?:time|turn)|later|from now on|going forward|when(?:ever)?|if|after|until|as soon as|once (?:i|you|we|they|the))\b/i;

export function requestedWaveOrClap(transcript: string): AvatarAction | undefined {
  const request = transcript.trim().toLowerCase().replace(/[.!?]+$/, '').replace(/[,\s]+/g, ' ')
    .replace(/^(?:(?:hey|hi|okay|ok|jiwon|please) )+/, '')
    .replace(/^(?:(?:can|could|would|will) you|i (?:want|would like) you to) /, '')
    .replace(/^please /, '')
    .replace(/(?: (?:please|for me|right now|now|again))+$/, '');
  if (laterGesture.test(request) || /\b(?:and|or|not|never|no|don['’]t)\b/.test(request)) return;

  if (/^wave(?: (?:your hands?|hello|goodbye|at me|cheerfully))?$/.test(request)) return 'wave';
  if (/^clap(?: (?:your hands|a few times|once|twice))?$/.test(request)) return 'clap';
  if (/\b(?:word|phrase|sentence|translation)\b/.test(request)) return;
  const namedGesture = /^(?:do|give(?: me)?) (?:a few|a|another|some|one|the) (?:[a-z-]+ ){0,3}(wave|claps?)$/.exec(request);
  if (namedGesture) return namedGesture[1] === 'wave' ? 'wave' : 'clap';
}

export function promisesImmediateAvatarAction(reply: string) {
  return reply.split(/[.!?]+/).some((sentence) => {
    // A conditional or future gesture belongs to a later turn.
    if (laterGesture.test(sentence)) return false;
    const commitment = /\bi(?:['’]ll| will)\s+(.+)/i.exec(sentence)?.[1];
    return commitment?.split(/\s+and\s+/i).some((clause) =>
      /^(?:now )?(?:try (?:to )?)?(?:clap|wave|(?:strike|do) (?:a |my )?(?:victory )?pose|(?:(?:do|perform) )?(?:(?:a|another) )?back[ -]?flip|(?:step|move|walk) (?:back |a little )?(?:to (?:the )?)?(?:left|right|cent(?:er|re)))\b/i.test(clause),
    );
  });
}
