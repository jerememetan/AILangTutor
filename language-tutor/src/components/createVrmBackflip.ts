import { CubicInterpolant, MathUtils, Quaternion, Vector3, type Object3D } from 'three';
import type { VRM } from '@pixiv/three-vrm';

// Heights and travel are in stage units, joint angles are in degrees.
const poses = [
  // Time  Rise  Travel  Pitch Yaw  Chest Head  Thigh Knee Ankle  Arm Elbow
  [  0,    0,    0,       0,   0,    0,   0,     0,   0,    0,    0,   0 ], // Stand
  [ .14, -.06, -.035,     7,  14,    5,  -5,    19,  33,  -14,  -26,   9 ],
  [ .29, -.19, -.09,     17,  34,   11, -13,    43,  77,  -34,  -44,  14 ], // Load the jump
  [ .46,   0,   .07,   -13,  43,   -8,  -6,     4,   9,   14,  122,   7 ], // Push off
  [ .60,  .48,  .05,   -66,  44,   -9,   2,    38,  62,   12,   98,  24 ],
  [ .76,  .74,  .03,  -166,  44,   15,  18,   101, 142,   14,   38,  66 ], // Tuck
  [ .89,  .71,  .01,  -260,  44,   12,  14,    90, 132,   13,   31,  54 ],
  [1.02,  .43,  0,    -327,  39,    2,  -3,    29,  55,    4,   55,  30 ], // Open for landing
  [1.13,  .02,  0,    -355,  31,    0,  -8,     6,  14,   -6,   71,  19 ],
  [1.26, -.17, -.055, -344,  21,   10, -12,    38,  70,  -30,   53,  32 ], // Absorb impact
  [1.44, -.015,-.015, -359,   6,   -2,   3,     4,   9,   -4,   12,  12 ],
  [1.64,   0,    0,    -360,   0,    0,   0,     0,   0,    0,    0,   0 ], // Stand
] as const;

export const backflipDuration = poses[poses.length - 1][0];
const radians = MathUtils.degToRad;
const sides = ['left', 'right'] as const;
const times = Float32Array.from(poses, ([time]) => time);
const values = Float32Array.from(poses.flatMap(([, ...pose]) => pose));

export default function createVrmBackflip(avatar: VRM, subject: Object3D) {
  const bone = avatar.humanoid.getNormalizedBoneNode.bind(avatar.humanoid);
  const hips = bone('hips');
  const chest = bone('chest') ?? bone('spine');
  const head = bone('head');
  const legs = sides.map((side) => ({
    thigh: bone(`${side}UpperLeg`),
    knee: bone(`${side}LowerLeg`),
    foot: bone(`${side}Foot`),
  }));
  const arms = sides.flatMap((side) => {
    const upper = bone(`${side}UpperArm`);
    const elbow = bone(`${side}LowerArm`);
    const hand = bone(`${side}Hand`);
    if (!upper || !elbow || !hand) return [];
    return [{
      upper, elbow,
      upperAxis: elbow.position.clone().normalize(),
      lowerAxis: hand.position.clone().normalize(),
      outward: Math.sign(elbow.position.x),
    }];
  });
  const tracked = [chest, head, ...legs.map(({ foot }) => foot)].flatMap((joint) =>
    joint ? [{ joint, rest: joint.quaternion.clone() }] : []);
  const forward = avatar.meta.metaVersion === '0' ? -1 : 1;
  const result = new Float32Array(poses[0].length - 1);
  const blend = new CubicInterpolant(times, values, result.length, result);
  const pivot = new Vector3();
  const rotatedPivot = new Vector3();
  const armDirection = new Vector3();
  const armRotation = new Quaternion();
  const inverseArmRotation = new Quaternion();

  return {
    reset() {
      for (const { joint, rest } of tracked) joint.quaternion.copy(rest);
    },
    start() {
      if (hips) subject.worldToLocal(hips.getWorldPosition(pivot));
      else pivot.set(0, 1, 0);
      return (elapsed: number, laneX: number) => {
        const [rise, travel, pitch, turn, chestPitch, chin, thighAngle, kneeAngle, ankle, swing, elbowAngle] =
          blend.evaluate(elapsed) as Float32Array;
        const profile = radians(turn);
        subject.rotation.set(radians(pitch), subject.rotation.y + profile, 0, 'YXZ');
        // Rotate around the pelvis and move it along the jump arc inside the fixed shot.
        rotatedPivot.copy(pivot).applyQuaternion(subject.quaternion);
        subject.position.set(
          laneX + pivot.x - rotatedPivot.x + travel * Math.sin(profile),
          pivot.y - rotatedPivot.y + rise,
          pivot.z - rotatedPivot.z + travel * Math.cos(profile),
        );
        chest?.rotateX(radians(chestPitch * forward));
        head?.rotateX(radians(chin * forward));
        for (const { thigh, knee, foot } of legs) {
          thigh?.rotateX(radians(-Math.max(0, thighAngle) * forward));
          knee?.rotateX(radians(Math.max(0, kneeAngle) * forward));
          foot?.rotateX(radians(ankle * forward));
        }

        const weight = MathUtils.smoothstep(elapsed, 0, .13) * (1 - MathUtils.smoothstep(elapsed, 1.43, backflipDuration));
        const swingAngle = radians(swing);
        const forearmAngle = swingAngle + radians(Math.max(0, elbowAngle));
        for (const { upper, elbow, upperAxis, lowerAxis, outward } of arms) {
          const spread = outward * (.18 + .14 * MathUtils.smoothstep(elapsed, .93, 1.17));
          armDirection.set(spread, -Math.cos(swingAngle), Math.sin(swingAngle) * forward).normalize();
          upper.quaternion.slerp(armRotation.setFromUnitVectors(upperAxis, armDirection), weight);
          inverseArmRotation.copy(upper.quaternion).invert();
          armDirection.set(spread, -Math.cos(forearmAngle), Math.sin(forearmAngle) * forward)
            .normalize().applyQuaternion(inverseArmRotation);
          elbow.quaternion.slerp(armRotation.setFromUnitVectors(lowerAxis, armDirection), weight);
        }
      };
    },
  };
}
