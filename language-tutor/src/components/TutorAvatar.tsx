import type { RefObject } from 'react';
import type { Tutor } from '../data/tutors';
import VrmAvatar from './VrmAvatar';
import type { ModelStatus } from './VrmAvatar';

type TutorAvatarProps = {
  tutor: Tutor;
  large?: boolean;
  showcase?: boolean;
  preloadSources?: string[];
  onPreviewReady?: (id: string) => void;
  pickerRotation?: RefObject<number>;
  mouth?: RefObject<number>;
  onModelStatus?: (status: ModelStatus) => void;
};

export default function TutorAvatar({
  tutor,
  large = false,
  showcase = false,
  preloadSources,
  onPreviewReady,
  pickerRotation,
  mouth,
  onModelStatus,
}: TutorAvatarProps) {
  return (
    <div
      className={`avatar-placeholder avatar-${tutor.tone} ${large ? 'avatar-large' : ''}`}
      aria-label={`${tutor.name} 3D avatar preview`}
    >
      {(tutor.modelPath || showcase) && (
        <VrmAvatar
          src={tutor.modelPath}
          framing={large ? 'call' : undefined}
          mouth={mouth}
          previewId={showcase ? tutor.id : undefined}
          preloadSources={preloadSources}
          onPreviewReady={onPreviewReady}
          pickerRotation={pickerRotation}
          onModelStatus={onModelStatus}
        />
      )}
    </div>
  );
}
