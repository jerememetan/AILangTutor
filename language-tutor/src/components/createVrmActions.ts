import { MathUtils, Matrix4, Object3D, Quaternion, Vector3 } from 'three';
import type { VRM } from '@pixiv/three-vrm';
import { avatarActionDestination } from '../lesson/room-state';
import type { AvatarAction, AvatarPosition } from '../lesson/room-state';
import createVrmBackflip, { backflipDuration } from './createVrmBackflip';

export const stageOffsets = { left: -0.48, center: 0, right: 0.48 } satisfies Record<AvatarPosition, number>;

const seconds = {
  wave: 1.55, clap: 1.55, victory_pose: 1.7, backflip: backflipDuration,
  step_left: 0.95, step_right: 0.95, return_to_center: 0.95,
} satisfies Record<AvatarAction, number>;

const sides = ['left', 'right'] as const;

function aimAt(bone: Object3D, child: Object3D, target: Vector3, weight: number) {
  const direction = bone.parent!.worldToLocal(target.clone()).sub(bone.position).normalize();
  const rotation = new Quaternion().setFromUnitVectors(child.position.clone().normalize(), direction);
  bone.quaternion.slerp(rotation, weight);
}

function reach(arm: Object3D, elbow: Object3D, hand: Object3D, target: Vector3, pole: Vector3, weight: number) {
  const origin = arm.getWorldPosition(new Vector3());
  const joint = elbow.getWorldPosition(new Vector3());
  const tip = hand.getWorldPosition(new Vector3());
  const upper = origin.distanceTo(joint);
  const lower = joint.distanceTo(tip);
  const axis = target.clone().sub(origin);
  const distance = MathUtils.clamp(axis.length(), Math.abs(upper - lower) + .001, upper + lower - .001);
  axis.normalize();
  const along = (distance * distance + upper * upper - lower * lower) / (2 * distance);
  const bend = Math.sqrt(Math.max(0, upper * upper - along * along));
  const elbowTarget = origin.clone().addScaledVector(axis, along)
    .addScaledVector(pole.clone().addScaledVector(axis, -pole.dot(axis)).normalize(), bend);
  aimAt(arm, elbow, elbowTarget, weight);
  aimAt(elbow, hand, target, weight);
}

function createWavePose(avatar: VRM, hand: Object3D) {
  const index = avatar.humanoid.getNormalizedBoneNode('rightIndexProximal');
  const little = avatar.humanoid.getNormalizedBoneNode('rightLittleProximal');
  const middle = avatar.humanoid.getNormalizedBoneNode('rightMiddleIntermediate');
  if (!index || !little || !middle || !hand.parent) return;

  // Use the model's knuckles to identify the palm instead of assuming a wrist axis.
  const fingers = middle.position.clone().normalize();
  const palm = index.position.clone().sub(little.position).cross(fingers).normalize();
  const restBasis = new Quaternion().setFromRotationMatrix(
    new Matrix4().makeBasis(fingers.clone().cross(palm), fingers, palm),
  ).invert();
  const parent = hand.parent;

  return (cameraPosition: Vector3, angle: number, weight: number) => {
    const facing = cameraPosition.clone().sub(hand.getWorldPosition(new Vector3())).normalize();
    const raised = new Vector3(0, 1, 0).addScaledVector(facing, -facing.y).normalize().applyAxisAngle(facing, angle);
    const worldPose = new Quaternion().setFromRotationMatrix(
      new Matrix4().makeBasis(raised.clone().cross(facing), raised, facing),
    ).multiply(restBasis);
    hand.quaternion.slerp(parent.getWorldQuaternion(new Quaternion()).invert().multiply(worldPose), weight);
  };
}

export default function createVrmActions(avatar: VRM, subject: Object3D, cameraPosition: Vector3) {
  const bone = avatar.humanoid.getNormalizedBoneNode.bind(avatar.humanoid);
  const arms = sides.map((side) => ({ arm: bone(`${side}UpperArm`), elbow: bone(`${side}LowerArm`), hand: bone(`${side}Hand`) }));
  const legs = sides.map((side) => ({ thigh: bone(`${side}UpperLeg`), knee: bone(`${side}LowerLeg`) }));
  const backflip = createVrmBackflip(avatar, subject);
  const forwardSign = avatar.meta.metaVersion === '0' ? -1 : 1;
  const waveHand = arms[1].hand;
  const poseWave = waveHand && createWavePose(avatar, waveHand);
  const tracked = [waveHand, ...arms.map(({ elbow }) => elbow), ...legs.flatMap(({ thigh, knee }) => [thigh, knee])].flatMap((joint) =>
    joint ? [{ joint, rest: joint.quaternion.clone() }] : [],
  );
  const up = new Vector3(0, 1, 0);

  function reset() {
    for (const { joint, rest } of tracked) joint.quaternion.copy(rest);
    backflip.reset();
    subject.position.y = 0;
    subject.position.z = 0;
    subject.rotation.x = 0;
  }

  function start(action: AvatarAction, position: AvatarPosition, stageX: (position: AvatarPosition) => number) {
    const destination = avatarActionDestination(action, position);
    const moving = destination !== position;
    const playBackflip = action === 'backflip' ? backflip.start() : undefined;
    let elapsed = 0;

    return {
      destination,
      update(delta: number) {
        elapsed += Math.min(delta, .07);
        const progress = Math.min(1, elapsed / seconds[action]);
        reset();
        const ease = MathUtils.smoothstep(progress, .0, .2) * (1 - MathUtils.smoothstep(progress, .76, 1));
        if (moving) {
          const steps = MathUtils.smoothstep(progress, 0, 1);
          subject.position.x = MathUtils.lerp(stageX(position), stageX(destination), steps);
          subject.position.y = .035 * Math.abs(Math.sin(progress * Math.PI * 2));
          legs.forEach(({ thigh, knee }, index) => {
            const lift = Math.sin(progress * Math.PI * 2 + index * Math.PI) * ease;
            thigh?.rotateZ(lift * .29);
            thigh?.rotateX(Math.max(0, lift) * -.26 * forwardSign);
            knee?.rotateX(Math.max(0, lift) * .55 * forwardSign);
          });
        } else if (playBackflip) {
          playBackflip(elapsed, stageX(position));
        } else {
          const shoulders = arms.map(({ arm }) => arm?.getWorldPosition(new Vector3()));
          const [left, right] = shoulders;
          if (left && right) {
            const center = left.clone().lerp(right, .5);
            const front = new Vector3(0, 0, 1).applyQuaternion(subject.getWorldQuaternion(new Quaternion()));
            arms.forEach(({ arm, elbow, hand }, index) => {
              if (!arm || !elbow || !hand || (action === 'wave' && index === 0)) return;
              const shoulder = shoulders[index]!;
              const outward = shoulder.clone().sub(center).normalize();
              let target;
              if (action === 'clap') {
                const gap = .025 + .17 * (.5 + .5 * Math.cos(progress * Math.PI * 6));
                target = center.clone().addScaledVector(outward, gap).addScaledVector(up, -.20).addScaledVector(front, .41);
              } else {
                const width = action === 'wave' ? .25 + .12 * Math.sin(progress * Math.PI * 7) : .19;
                const height = action === 'wave' ? .20 : .50;
                target = shoulder.clone().addScaledVector(outward, width).addScaledVector(up, height).addScaledVector(front, .10);
              }
              reach(arm, elbow, hand, target, outward.addScaledVector(up, -.9), ease);
            });
            if (action === 'wave') poseWave?.(cameraPosition, .22 * Math.sin(progress * Math.PI * 7), ease);
          }
        }
        return progress === 1;
      },
    };
  }

  return { reset, start };
}
