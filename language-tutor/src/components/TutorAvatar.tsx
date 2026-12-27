import type { RefObject } from 'react';
import type { Tutor } from '../data/tutors';
import type { AvatarActionOutcome, AvatarState } from '../lesson/room-state';
import VrmAvatar from './VrmAvatar';
import type { AvatarFraming, ModelStatus } from './VrmAvatar';

type TutorAvatarProps = {
  tutor: Tutor;
  large?: boolean;
  framing?: AvatarFraming;
  showcase?: boolean;
  preloadSources?: string[];
  onPreviewReady?: (id: string) => void;
  pickerRotation?: RefObject<number>;
  mouth?: RefObject<number>;
  onModelStatus?: (status: ModelStatus) => void;
  avatarState?: AvatarState;
  actionReady?: boolean;
  onAvatarActionStart?: (id: string) => void;
  onAvatarActionEnd?: (id: string, outcome: AvatarActionOutcome) => void;
};

export default function TutorAvatar({
  tutor,
  large = false,
  framing = large ? 'call' : undefined,
  showcase = false,
  preloadSources,
  onPreviewReady,
  pickerRotation,
  mouth,
  onModelStatus,
  avatarState,
  actionReady,
  onAvatarActionStart,
  onAvatarActionEnd,
}: TutorAvatarProps) {
  return (
    <div
      className={`avatar-placeholder avatar-${tutor.tone} ${large ? 'avatar-large' : ''}`}
      aria-label={`${tutor.name} 3D avatar preview`}
    >
      {(tutor.modelPath || showcase) && (
        <VrmAvatar
          src={tutor.modelPath}
          framing={framing}
          mouth={mouth}
          previewId={showcase ? tutor.id : undefined}
          preloadSources={preloadSources}
          onPreviewReady={onPreviewReady}
          pickerRotation={pickerRotation}
          onModelStatus={onModelStatus}
          avatarState={avatarState}
          actionReady={actionReady}
          onAvatarActionStart={onAvatarActionStart}
          onAvatarActionEnd={onAvatarActionEnd}
        />
      )}
    </div>
  );
}
