export type BoardNotes = { markdown: string };

export const avatarActions = ['wave', 'clap', 'victory_pose', 'backflip', 'step_left', 'step_right', 'return_to_center'] as const;
export type AvatarAction = typeof avatarActions[number];
export type AvatarPosition = 'left' | 'center' | 'right';
export type AvatarActionOutcome = 'completed' | 'unavailable';

export type AvatarState = {
  position: AvatarPosition;
  action: { id: string; name: AvatarAction; status: 'queued' | AvatarActionOutcome };
};

export function avatarActionDestination(action: AvatarAction, position: AvatarPosition): AvatarPosition {
  if (action === 'return_to_center') return 'center';
  if (action === 'step_left') return position === 'right' ? 'center' : 'left';
  if (action === 'step_right') return position === 'left' ? 'center' : 'right';
  return position;
}

export type RoomState = {
  whiteboard: { open: boolean; notes: BoardNotes | null };
  avatar?: AvatarState;
};
