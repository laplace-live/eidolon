// Unity humanoid AnimationClips (.anim, text YAML) to VRM normalized rotations. Runs in Node and the
// page. A humanoid clip stores muscles, not bones: each value in [-1, 1] maps to an angle through
// Unity's default limits (m >= 0 ? m * max : -m * min), and a bone's local rotation is
// Pre * Swing(y, z) * Twist(x) * Post^-1 with half-angle tangents, as Unity's humanoid does.
// Twist-last bones (hands, feet) apply the twist after the swing, about the parent's axis.
//
// Pre, Post and the signs were fitted to 8 pairs of the same take as muscles and as a T-pose rig's
// bones (2026-11-30). On held-out takes the spine, neck and head match exactly, lower limbs and
// fingers within ~3°, hands within ~7°, and upper arms within ~10°, so a converted clip is close to
// what Unity plays, not exact. Twist muscles land on the distal bone: forearm twist turns the hand,
// lower-leg twist turns the foot.
import { MAX_MOTION_SECONDS, writeVrma } from "./file.ts";
import { invert, multiply, normalize, type Quat, rotate, slerp, type Vec3 } from "./math.ts";

export interface CurveKey {
  readonly t: number;
  readonly v: number;
  readonly inSlope: number;
  readonly outSlope: number;
}

export interface UnityAnim {
  readonly name: string;
  readonly duration: number;
  readonly loop: boolean;
  readonly curves: ReadonlyMap<string, readonly CurveKey[]>;
}

interface BoneMuscles {
  /** Muscle names for the twist (x) and the two swing axes (y, z); null for a missing DOF. */
  readonly muscles: readonly [string | null, string | null, string | null];
  readonly signs: readonly [number, number, number];
  readonly pre: readonly [number, number, number, number];
  readonly post: readonly [number, number, number, number];
  readonly twistLast?: boolean;
}

/** Unity's default muscle limits, degrees (HumanTrait.GetMuscleDefaultMin/Max). */
const LIMITS: Record<string, readonly [number, number]> = (() => {
  const limits: Record<string, readonly [number, number]> = {
    "Spine Front-Back": [-40, 40],
    "Spine Left-Right": [-40, 40],
    "Spine Twist Left-Right": [-40, 40],
    "Chest Front-Back": [-40, 40],
    "Chest Left-Right": [-40, 40],
    "Chest Twist Left-Right": [-40, 40],
    "UpperChest Front-Back": [-20, 20],
    "UpperChest Left-Right": [-20, 20],
    "UpperChest Twist Left-Right": [-20, 20],
    "Neck Nod Down-Up": [-40, 40],
    "Neck Tilt Left-Right": [-40, 40],
    "Neck Turn Left-Right": [-40, 40],
    "Head Nod Down-Up": [-40, 40],
    "Head Tilt Left-Right": [-40, 40],
    "Head Turn Left-Right": [-40, 40],
  };
  for (const S of ["Left", "Right"]) {
    Object.assign(limits, {
      [`${S} Upper Leg Front-Back`]: [-90, 50],
      [`${S} Upper Leg In-Out`]: [-60, 60],
      [`${S} Upper Leg Twist In-Out`]: [-60, 60],
      [`${S} Lower Leg Stretch`]: [-80, 80],
      [`${S} Lower Leg Twist In-Out`]: [-90, 90],
      [`${S} Foot Up-Down`]: [-50, 50],
      [`${S} Foot Twist In-Out`]: [-30, 30],
      [`${S} Toes Up-Down`]: [-50, 50],
      [`${S} Shoulder Down-Up`]: [-15, 30],
      [`${S} Shoulder Front-Back`]: [-15, 15],
      [`${S} Arm Down-Up`]: [-60, 100],
      [`${S} Arm Front-Back`]: [-100, 100],
      [`${S} Arm Twist In-Out`]: [-90, 90],
      [`${S} Forearm Stretch`]: [-80, 80],
      [`${S} Forearm Twist In-Out`]: [-90, 90],
      [`${S} Hand Down-Up`]: [-80, 80],
      [`${S} Hand In-Out`]: [-40, 40],
      [`${S}Hand.Thumb.1 Stretched`]: [-20, 20],
      [`${S}Hand.Thumb.Spread`]: [-25, 25],
      [`${S}Hand.Thumb.2 Stretched`]: [-40, 35],
      [`${S}Hand.Thumb.3 Stretched`]: [-40, 35],
      [`${S}Hand.Index.1 Stretched`]: [-50, 50],
      [`${S}Hand.Index.Spread`]: [-20, 20],
      [`${S}Hand.Index.2 Stretched`]: [-45, 45],
      [`${S}Hand.Index.3 Stretched`]: [-45, 45],
      [`${S}Hand.Middle.1 Stretched`]: [-50, 50],
      [`${S}Hand.Middle.Spread`]: [-7.5, 7.5],
      [`${S}Hand.Middle.2 Stretched`]: [-45, 45],
      [`${S}Hand.Middle.3 Stretched`]: [-45, 45],
      [`${S}Hand.Ring.1 Stretched`]: [-50, 50],
      [`${S}Hand.Ring.Spread`]: [-7.5, 7.5],
      [`${S}Hand.Ring.2 Stretched`]: [-45, 45],
      [`${S}Hand.Ring.3 Stretched`]: [-45, 45],
      [`${S}Hand.Little.1 Stretched`]: [-50, 50],
      [`${S}Hand.Little.Spread`]: [-20, 20],
      [`${S}Hand.Little.2 Stretched`]: [-45, 45],
      [`${S}Hand.Little.3 Stretched`]: [-45, 45],
    });
  }
  return limits;
})();

/** Per bone, in VRM's humanoid order, parents first. */
const BONES: Record<string, BoneMuscles> = {
  spine: {
    muscles: ["Spine Twist Left-Right", "Spine Left-Right", "Spine Front-Back"],
    signs: [1, 1, 1],
    pre: [-0.53952, 0.45707, 0.53952, -0.45708],
    post: [-0.53951, 0.45707, 0.53953, -0.45708],
  },
  chest: {
    muscles: ["Chest Twist Left-Right", "Chest Left-Right", "Chest Front-Back"],
    signs: [1, 1, 1],
    pre: [-0.48448, 0.51504, 0.48449, -0.51505],
    post: [-0.48449, 0.51504, 0.48449, -0.51505],
  },
  upperChest: {
    muscles: ["UpperChest Twist Left-Right", "UpperChest Left-Right", "UpperChest Front-Back"],
    signs: [1, -1, -1],
    pre: [0.55473, -0.43849, 0.55473, -0.43848],
    post: [0.55474, -0.43849, 0.55473, -0.43848],
  },
  neck: {
    muscles: ["Neck Turn Left-Right", "Neck Tilt Left-Right", "Neck Nod Down-Up"],
    signs: [1, 1, 1],
    pre: [-0.55183, 0.44213, 0.55183, -0.44214],
    post: [-0.55183, 0.44213, 0.55184, -0.44214],
  },
  head: {
    muscles: ["Head Turn Left-Right", "Head Tilt Left-Right", "Head Nod Down-Up"],
    signs: [-1, -1, 1],
    pre: [-0.49999, -0.49999, 0.50001, 0.50001],
    post: [-0.49999, -0.49999, 0.50001, 0.50001],
  },
  leftUpperLeg: {
    muscles: ["Left Upper Leg Twist In-Out", "Left Upper Leg In-Out", "Left Upper Leg Front-Back"],
    signs: [1, 1, 1],
    pre: [-0.32349, -0.66061, -0.40067, -0.54627],
    post: [0.50383, 0.5418, 0.53771, 0.40432],
  },
  leftLowerLeg: {
    muscles: [null, null, "Left Lower Leg Stretch"],
    signs: [1, 1, 1],
    pre: [0.04131, 0.65195, -0.08168, -0.75272],
    post: [-0.45068, -0.4729, 0.54637, 0.52415],
  },
  leftFoot: {
    muscles: ["Left Lower Leg Twist In-Out", "Left Foot Twist In-Out", "Left Foot Up-Down"],
    signs: [-1, -1, 1],
    pre: [0.4828, -0.54042, 0.48751, -0.48702],
    post: [0.46682, -0.53416, 0.49203, -0.50463],
    twistLast: true,
  },
  leftToes: {
    muscles: [null, null, "Left Toes Up-Down"],
    signs: [1, 1, -1],
    pre: [-0.00002, -0.65434, 0.00079, 0.7562],
    post: [0.00003, -0.65425, 0.00003, 0.75628],
  },
  leftShoulder: {
    muscles: [null, "Left Shoulder Front-Back", "Left Shoulder Down-Up"],
    signs: [1, 1, 1],
    pre: [0.00251, 0.00861, -0.00248, 0.99996],
    post: [0.00054, 0.0088, -0.00288, 0.99996],
  },
  leftUpperArm: {
    muscles: ["Left Arm Twist In-Out", "Left Arm Front-Back", "Left Arm Down-Up"],
    signs: [1, 1, -1],
    pre: [0.35179, 0.91294, 0.01079, 0.20656],
    post: [0.02514, 0.99922, -0.0137, -0.02703],
  },
  leftLowerArm: {
    muscles: [null, null, "Left Forearm Stretch"],
    signs: [1, 1, -1],
    pre: [0.52003, -0.44981, 0.44756, 0.57177],
    post: [0.68736, -0.01729, -0.01729, 0.7259],
  },
  leftHand: {
    muscles: ["Left Forearm Twist In-Out", "Left Hand In-Out", "Left Hand Down-Up"],
    signs: [1, 1, -1],
    pre: [0.04198, 0.99792, 0.0263, 0.04124],
    post: [0.04481, 0.99839, -0.01181, 0.03256],
    twistLast: true,
  },
  leftIndexProximal: {
    muscles: [null, "LeftHand.Index.Spread", "LeftHand.Index.1 Stretched"],
    signs: [1, -1, 1],
    pre: [-0.04451, -0.01765, 0.35615, -0.9332],
    post: [0.0935, 0.11845, -0.14663, 0.97761],
  },
  leftIndexIntermediate: {
    muscles: [null, null, "LeftHand.Index.2 Stretched"],
    signs: [1, 1, 1],
    pre: [0.13339, 0.14906, -0.84426, 0.4972],
    post: [0.1659, 0.11172, -0.69283, 0.69281],
  },
  leftIndexDistal: {
    muscles: [null, null, "LeftHand.Index.3 Stretched"],
    signs: [1, 1, 1],
    pre: [0.19729, 0.02077, -0.30777, 0.93055],
    post: [0.19382, -0.04284, 0, 0.9801],
  },
  leftMiddleProximal: {
    muscles: [null, "LeftHand.Middle.Spread", "LeftHand.Middle.1 Stretched"],
    signs: [1, -1, 1],
    pre: [-0.04385, -0.00209, 0.26364, -0.96362],
    post: [0.07092, 0.09457, -0.08118, 0.98967],
  },
  leftMiddleIntermediate: {
    muscles: [null, null, "LeftHand.Middle.2 Stretched"],
    signs: [1, 1, 1],
    pre: [0.10546, 0.03604, -0.18486, 0.97642],
    post: [0.1104, 0.01563, 0, 0.99376],
  },
  leftMiddleDistal: {
    muscles: [null, null, "LeftHand.Middle.3 Stretched"],
    signs: [1, 1, 1],
    pre: [0.0996, 0.04956, -0.31136, 0.94376],
    post: [0.10999, 0.01595, 0, 0.9938],
  },
  leftRingProximal: {
    muscles: [null, "LeftHand.Ring.Spread", "LeftHand.Ring.1 Stretched"],
    signs: [1, 1, 1],
    pre: [-0.01511, -0.0464, 0.30478, -0.95117],
    post: [0.03393, 0.08309, -0.1063, 0.99028],
  },
  leftRingIntermediate: {
    muscles: [null, null, "LeftHand.Ring.2 Stretched"],
    signs: [1, 1, 1],
    pre: [0.02814, 0.08152, -0.11849, 0.9892],
    post: [0.03752, 0.07755, 0, 0.99628],
  },
  leftRingDistal: {
    muscles: [null, null, "LeftHand.Ring.3 Stretched"],
    signs: [1, 1, 1],
    pre: [0.06942, 0.05493, 0.44838, 0.88945],
    post: [0.08381, 0.03125, 0.70427, 0.70427],
  },
  leftLittleProximal: {
    muscles: [null, "LeftHand.Little.Spread", "LeftHand.Little.1 Stretched"],
    signs: [1, 1, 1],
    pre: [-0.01391, -0.07594, 0.25416, -0.96408],
    post: [0.03159, 0.13818, -0.08657, 0.98611],
  },
  leftLittleIntermediate: {
    muscles: [null, null, "LeftHand.Little.2 Stretched"],
    signs: [1, 1, 1],
    pre: [-0.1761, 0.07877, -0.80603, 0.55956],
    post: [-0.15938, 0.10843, -0.69385, 0.69384],
  },
  leftLittleDistal: {
    muscles: [null, null, "LeftHand.Little.3 Stretched"],
    signs: [1, 1, 1],
    pre: [-0.09307, 0.16944, -0.30745, 0.93172],
    post: [-0.03539, 0.18978, 0, 0.98119],
  },
  leftThumbMetacarpal: {
    muscles: [null, "LeftHand.Thumb.Spread", "LeftHand.Thumb.1 Stretched"],
    signs: [1, 1, 1],
    pre: [-0.64836, 0.47387, -0.09869, -0.58766],
    post: [0.74436, -0.36848, -0.09601, 0.54857],
  },
  leftThumbProximal: {
    muscles: [null, null, "LeftHand.Thumb.2 Stretched"],
    signs: [1, 1, 1],
    pre: [0.72023, -0.16084, -0.21825, 0.63857],
    post: [0.7128, -0.19107, -0.19112, 0.64721],
  },
  leftThumbDistal: {
    muscles: [null, null, "LeftHand.Thumb.3 Stretched"],
    signs: [1, 1, -1],
    pre: [-0.59899, 0.31082, -0.05192, 0.73614],
    post: [-0.64736, 0.1912, -0.19116, 0.71262],
  },
  rightUpperLeg: {
    muscles: [
      "Right Upper Leg Twist In-Out",
      "Right Upper Leg In-Out",
      "Right Upper Leg Front-Back",
    ],
    signs: [-1, 1, -1],
    pre: [0.64316, 0.33441, -0.56012, -0.40098],
    post: [-0.52953, -0.51642, 0.41906, 0.5266],
  },
  rightLowerLeg: {
    muscles: [null, null, "Right Lower Leg Stretch"],
    signs: [1, 1, -1],
    pre: [0.49018, -0.43183, 0.58996, -0.47454],
    post: [0.65308, -0.01571, 0.75696, 0.01571],
  },
  rightFoot: {
    muscles: ["Right Lower Leg Twist In-Out", "Right Foot Twist In-Out", "Right Foot Up-Down"],
    signs: [-1, 1, -1],
    pre: [0.49202, 0.53571, -0.47456, -0.4957],
    post: [-0.47996, -0.52734, 0.48116, 0.50994],
    twistLast: true,
  },
  rightToes: {
    muscles: [null, null, "Right Toes Up-Down"],
    signs: [1, 1, 1],
    pre: [0.62215, -0.00159, 0.7829, 0.00255],
    post: [0.62222, -0.00362, 0.78282, 0.00357],
  },
  rightShoulder: {
    muscles: [null, "Right Shoulder Front-Back", "Right Shoulder Down-Up"],
    signs: [1, 1, 1],
    pre: [0.99971, 0.01898, 0.01487, -0.00013],
    post: [0.9997, 0.01943, 0.01493, 0.00022],
  },
  rightUpperArm: {
    muscles: ["Right Arm Twist In-Out", "Right Arm Front-Back", "Right Arm Down-Up"],
    signs: [1, 1, -1],
    pre: [-0.23119, 0.01348, -0.91614, 0.32719],
    post: [-0.01055, -0.02024, 0.99974, -0.00117],
  },
  rightLowerArm: {
    muscles: [null, null, "Right Forearm Stretch"],
    signs: [1, 1, 1],
    pre: [-0.51993, -0.44993, 0.44769, -0.57167],
    post: [0.68736, 0.01729, 0.01729, 0.7259],
  },
  rightHand: {
    muscles: ["Right Forearm Twist In-Out", "Right Hand In-Out", "Right Hand Down-Up"],
    signs: [-1, 1, 1],
    pre: [-0.99714, -0.02584, 0.0539, 0.04635],
    post: [0.99814, 0.03383, -0.05056, 0.00435],
    twistLast: true,
  },
  rightIndexProximal: {
    muscles: [null, "RightHand.Index.Spread", "RightHand.Index.1 Stretched"],
    signs: [1, 1, 1],
    pre: [-0.42045, 0.90532, 0.04378, 0.04118],
    post: [-0.21575, 0.96119, 0.10529, 0.13596],
  },
  rightIndexIntermediate: {
    muscles: [null, null, "RightHand.Index.2 Stretched"],
    signs: [1, 1, 1],
    pre: [0.94914, 0.24663, 0.00907, -0.1955],
    post: [0.9807, 0, -0.03931, -0.19153],
  },
  rightIndexDistal: {
    muscles: [null, null, "RightHand.Index.3 Stretched"],
    signs: [1, 1, 1],
    pre: [0.93137, 0.30517, 0.02104, -0.19742],
    post: [0.9801, -0.00001, -0.04184, -0.19405],
  },
  rightMiddleProximal: {
    muscles: [null, "RightHand.Middle.Spread", "RightHand.Middle.1 Stretched"],
    signs: [1, 1, 1],
    pre: [-0.52878, 0.84724, 0.02514, 0.04412],
    post: [-0.36381, 0.9189, 0.0869, 0.12532],
  },
  rightMiddleIntermediate: {
    muscles: [null, null, "RightHand.Middle.2 Stretched"],
    signs: [1, 1, 1],
    pre: [0.97641, 0.18496, 0.03581, -0.10554],
    post: [0.99376, 0, 0.01562, -0.11042],
  },
  rightMiddleDistal: {
    muscles: [null, null, "RightHand.Middle.3 Stretched"],
    signs: [1, 1, 1],
    pre: [0.94392, 0.31092, 0.05068, -0.09883],
    post: [0.99385, 0, 0.01717, -0.10939],
  },
  rightRingProximal: {
    muscles: [null, "RightHand.Ring.Spread", "RightHand.Ring.1 Stretched"],
    signs: [1, 1, 1],
    pre: [0.96989, 0.23428, 0.05928, -0.03027],
    post: [0.99391, 0.03333, 0.09184, -0.05097],
  },
  rightRingIntermediate: {
    muscles: [null, null, "RightHand.Ring.2 Stretched"],
    signs: [1, 1, 1],
    pre: [0.98917, 0.11848, 0.08207, -0.02784],
    post: [0.9963, 0, 0.07765, -0.03688],
  },
  rightRingDistal: {
    muscles: [null, null, "RightHand.Ring.3 Stretched"],
    signs: [1, 1, 1],
    pre: [0.94619, 0.31186, 0.0854, -0.01342],
    post: [0.99622, 0.00001, 0.07713, -0.04002],
  },
  rightLittleProximal: {
    muscles: [null, "RightHand.Little.Spread", "RightHand.Little.1 Stretched"],
    signs: [1, 1, 1],
    pre: [0.94573, 0.3094, 0.09708, -0.02082],
    post: [0.97628, 0.14469, 0.15366, -0.04836],
  },
  rightLittleIntermediate: {
    muscles: [null, null, "RightHand.Little.2 Stretched"],
    signs: [1, 1, 1],
    pre: [-0.80657, 0.55954, -0.17388, 0.07824],
    post: [-0.69407, 0.69405, -0.15732, 0.10866],
  },
  rightLittleDistal: {
    muscles: [null, null, "RightHand.Little.3 Stretched"],
    signs: [1, 1, 1],
    pre: [0.93193, 0.30679, 0.16942, 0.0932],
    post: [0.98118, 0, 0.18972, 0.03588],
  },
  rightThumbMetacarpal: {
    muscles: [null, "RightHand.Thumb.Spread", "RightHand.Thumb.1 Stretched"],
    signs: [1, 1, 1],
    pre: [0.58778, -0.1044, -0.45397, -0.66146],
    post: [-0.55094, -0.09081, 0.34706, 0.7535],
  },
  rightThumbProximal: {
    muscles: [null, null, "RightHand.Thumb.2 Stretched"],
    signs: [1, 1, 1],
    pre: [0.60583, -0.29728, -0.62305, -0.39548],
    post: [-0.59278, 0.32251, 0.63914, 0.36891],
  },
  rightThumbDistal: {
    muscles: [null, null, "RightHand.Thumb.3 Stretched"],
    signs: [1, 1, -1],
    pre: [-0.73593, -0.05197, -0.31067, -0.59933],
    post: [0.71245, 0.19104, 0.19107, 0.64762],
  },
};

// Root motion: Unity's body is the centre of mass in a left-handed space (mirror X), and its
// rotation averages the lower and upper body, so the hips turn back by 0.6 of the spine chain.
// Fitted with the bones above: hips within ~4° and ~2 cm.
const SPINE_SHARE = 0.6;
/** The hips below the body centre, in the body's frame, in Unity's normalized (human scale) units. */
const HIPS_FROM_BODY: Vec3 = [0.00254, -0.1825, -0.00449];
/** Rest hips height in the same units: a T-pose with the body centre at Unity's default height. */
const REST_HIPS_Y = 0.8089;

/** A generic T-pose (normalized units): only the hips height changes playback; the rest names nodes. */
const REST: Record<string, readonly [number, number, number]> = (() => {
  const rest: Record<string, readonly [number, number, number]> = {
    hips: [0, REST_HIPS_Y, 0],
    spine: [0, 0.05, 0],
    chest: [0, 0.1, 0],
    upperChest: [0, 0.1, 0],
    neck: [0, 0.12, 0],
    head: [0, 0.09, 0],
  };
  for (const [side, x] of [
    ["left", 1],
    ["right", -1],
  ] as const) {
    Object.assign(rest, {
      [`${side}UpperLeg`]: [0.09 * x, -0.04, 0],
      [`${side}LowerLeg`]: [0, -0.37, 0],
      [`${side}Foot`]: [0, -0.35, 0],
      [`${side}Toes`]: [0, -0.05, 0.1],
      [`${side}Shoulder`]: [0.02 * x, 0.09, 0],
      [`${side}UpperArm`]: [0.1 * x, 0, 0],
      [`${side}LowerArm`]: [0.22 * x, 0, 0],
      [`${side}Hand`]: [0.21 * x, 0, 0],
      [`${side}ThumbMetacarpal`]: [0.02 * x, -0.01, 0.02],
      [`${side}ThumbProximal`]: [0.03 * x, 0, 0.02],
      [`${side}ThumbDistal`]: [0.025 * x, 0, 0.01],
    });
    for (const [finger, z] of [
      ["Index", 0.02],
      ["Middle", 0],
      ["Ring", -0.02],
      ["Little", -0.035],
    ] as const) {
      Object.assign(rest, {
        [`${side}${finger}Proximal`]: [0.08 * x, 0, z],
        [`${side}${finger}Intermediate`]: [0.03 * x, 0, 0],
        [`${side}${finger}Distal`]: [0.02 * x, 0, 0],
      });
    }
  }
  return rest;
})();

function parseNumber(s: string): number {
  if (s === "Infinity") return Infinity;
  if (s === "-Infinity") return -Infinity;
  return Number(s);
}

/** Reads a text-serialized AnimationClip's float curves; binary .anim files aren't supported. */
export function parseUnityAnim(source: string): UnityAnim {
  // A Windows checkout (Git's autocrlf) ends its lines with CRLF, which the patterns below don't take.
  const text = source.replace(/\r\n?/g, "\n");
  if (!text.includes("AnimationClip:")) throw new Error("Not a Unity AnimationClip (.anim) file");
  let section = text.split("  m_FloatCurves:")[1]?.split("  m_PPtrCurves:")[0] ?? "";
  if (!section.includes("attribute:")) {
    section = text.split("  m_EditorCurves:")[1]?.split("  m_EulerEditorCurves:")[0] ?? "";
  }
  const curves = new Map<string, CurveKey[]>();
  // Newer Unity writes `- serializedVersion: 2` before each curve; older versions start at `- curve:`.
  for (const block of section.split(/\n {2}- (?:serializedVersion: \d+\n {4})?curve:/).slice(1)) {
    const attr = /\n {4}attribute: (.*)\n/.exec(block)?.[1]?.trim();
    if (!attr) continue;
    const keys: CurveKey[] = [];
    const re = /time: (\S+)\n\s+value: (\S+)\n\s+inSlope: (\S+)\n\s+outSlope: (\S+)/g;
    for (let m = re.exec(block); m; m = re.exec(block)) {
      keys.push({
        t: Number(m[1]),
        v: Number(m[2]),
        inSlope: parseNumber(m[3]!),
        outSlope: parseNumber(m[4]!),
      });
    }
    if (keys.length) curves.set(attr, keys);
  }
  const stop = Number(/m_StopTime: (\S+)/.exec(text)?.[1] ?? 0);
  const lastKey = Math.max(0, ...[...curves.values()].map((k) => k[k.length - 1]!.t));
  return {
    name: /\n {2}m_Name: (.*)\n/.exec(text)?.[1]?.trim() ?? "",
    duration: stop > 0 ? stop : lastKey,
    loop: /m_LoopTime: 1/.test(text),
    curves,
  };
}

/** Whether the clip animates a humanoid's muscles (not a prop, a material or blend shapes). */
export function isHumanoid(anim: UnityAnim): boolean {
  for (const name of anim.curves.keys()) if (name in LIMITS) return true;
  return false;
}

/** The body part of Unity's avatar masks a bone is in; the hips go with the spine, as "body". */
function partOf(bone: string): string {
  const side = bone.startsWith("left") ? "left" : bone.startsWith("right") ? "right" : "";
  if (/Thumb|Index|Middle|Ring|Little/.test(bone)) return `${side}Fingers`;
  if (/Leg|Foot|Toes/.test(bone)) return `${side}Leg`;
  if (/Shoulder|Arm|Hand/.test(bone)) return `${side}Arm`;
  return bone === "neck" || bone === "head" ? "head" : "body";
}

/** Unity's Hermite curve between keyframes; an infinite tangent holds the value (stepped). */
export function evalCurve(keys: readonly CurveKey[], t: number): number {
  const first = keys[0]!;
  const last = keys[keys.length - 1]!;
  if (t <= first.t) return first.v;
  if (t >= last.t) return last.v;
  let lo = 0;
  let hi = keys.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid]!.t <= t) lo = mid;
    else hi = mid;
  }
  const a = keys[lo]!;
  const b = keys[hi]!;
  if (!Number.isFinite(a.outSlope) || !Number.isFinite(b.inSlope)) return a.v;
  const dt = b.t - a.t;
  const s = (t - a.t) / dt;
  const s2 = s * s;
  const s3 = s2 * s;
  return (
    (2 * s3 - 3 * s2 + 1) * a.v +
    (s3 - 2 * s2 + s) * dt * a.outSlope +
    (-2 * s3 + 3 * s2) * b.v +
    (s3 - s2) * dt * b.inSlope
  );
}

const RAD = Math.PI / 180;

function muscleAngle(name: string | null, value: (name: string) => number): number {
  if (!name) return 0;
  const [min, max] = LIMITS[name]!;
  const m = value(name);
  return (m >= 0 ? m * max : -m * min) * RAD;
}

const pre = new Map<string, Quat>();
const postInv = new Map<string, Quat>();
for (const [bone, def] of Object.entries(BONES)) {
  pre.set(bone, [...def.pre]);
  postInv.set(bone, invert(def.post));
}

/** One bone's normalized local rotation for the muscles `value` reads, written into `out`. */
export function boneRotation(
  bone: string,
  value: (name: string) => number,
  out: Quat = [0, 0, 0, 1],
): Quat {
  const def = BONES[bone];
  if (!def) throw new Error(`No muscles for ${bone}`);
  const x = def.signs[0] * muscleAngle(def.muscles[0], value);
  const y = def.signs[1] * muscleAngle(def.muscles[1], value);
  const z = def.signs[2] * muscleAngle(def.muscles[2], value);
  const tx = Math.tan(x / 2);
  const ty = Math.tan(y / 2);
  const tz = Math.tan(z / 2);
  if (def.twistLast) {
    const twist = normalize([tx, 0, 0, 1]);
    multiply(twist, normalize([0, ty, tz, 1]), out);
  } else {
    // Swing(y, z) * Twist(x), multiplied out.
    out[0] = tx;
    out[1] = ty + tx * tz;
    out[2] = tz - tx * ty;
    out[3] = 1;
    normalize(out);
  }
  multiply(pre.get(bone)!, out, out);
  return multiply(out, postInv.get(bone)!, out);
}

export const MUSCLE_BONES: readonly string[] = Object.keys(BONES);

export interface ConvertedAnim {
  readonly name: string;
  readonly duration: number;
  readonly loop: boolean;
  readonly vrma: Uint8Array;
}

/**
 * A humanoid .anim as a VRMA at `fps`, in Unity's normalized units (the player rescales). Only the
 * body parts it keys move, as under an avatar mask of them: Unity plays a muscle the clip lacks at
 * 0, which bends knees and elbows 80°, so a hand pose played whole would crouch her.
 */
export function unityAnimToVrma(text: string, fps = 30): ConvertedAnim {
  const anim = parseUnityAnim(text);
  if (!isHumanoid(anim)) throw new Error(`${anim.name || "The clip"} animates no humanoid muscles`);
  // Before its frames are allocated: a stop time far out would ask for gigabytes.
  if (!(anim.duration <= MAX_MOTION_SECONDS)) {
    throw new Error(`${anim.name || "The clip"} runs past 10 minutes`);
  }
  const parts = new Set<string>();
  for (const bone of MUSCLE_BONES) {
    if (BONES[bone]!.muscles.some((m) => m !== null && anim.curves.has(m))) parts.add(partOf(bone));
  }
  for (const name of anim.curves.keys()) if (/^Root[TQ]\./.test(name)) parts.add("body");
  const bones = MUSCLE_BONES.filter((bone) => parts.has(partOf(bone)));
  const moved = parts.has("body");
  const frames = Math.max(2, Math.round(anim.duration * fps) + 1);
  const rotations: Record<string, Float32Array> = {};
  for (const bone of bones) rotations[bone] = new Float32Array(frames * 4);
  if (moved) rotations.hips = new Float32Array(frames * 4);
  const hips = new Float32Array(frames * 3);
  const curve = (name: string, t: number, fallback: number) => {
    const keys = anim.curves.get(name);
    return keys ? evalCurve(keys, t) : fallback;
  };
  const q: Quat = [0, 0, 0, 1];
  const spine: Quat = [0, 0, 0, 1];
  const body: Quat = [0, 0, 0, 1];
  const pos: Vec3 = [0, 0, 0];
  const identity: Quat = [0, 0, 0, 1];
  for (let f = 0; f < frames; f++) {
    const t = Math.min(anim.duration, f / fps);
    const value = (name: string) => curve(name, t, 0);
    for (const bone of bones) {
      rotations[bone]!.set(boneRotation(bone, value, q), f * 4);
    }
    if (!moved) continue;
    boneRotation("spine", value, spine);
    multiply(spine, boneRotation("chest", value, q), spine);
    multiply(spine, boneRotation("upperChest", value, q), spine);
    // Unity is left-handed: mirroring X keeps a quaternion's x and w and negates y and z.
    body[0] = curve("RootQ.x", t, 0);
    body[1] = -curve("RootQ.y", t, 0);
    body[2] = -curve("RootQ.z", t, 0);
    body[3] = curve("RootQ.w", t, 1);
    normalize(body);
    invert(slerp(identity, spine, SPINE_SHARE, q), q);
    rotations.hips!.set(normalize(multiply(body, q, q)), f * 4);
    rotate(body, HIPS_FROM_BODY, pos);
    pos[0] += -curve("RootT.x", t, 0);
    pos[1] += curve("RootT.y", t, REST_HIPS_Y - HIPS_FROM_BODY[1]);
    pos[2] += curve("RootT.z", t, 0);
    hips.set(pos, f * 3);
  }
  const rest: Record<string, readonly number[]> = { hips: REST.hips! };
  for (const bone of MUSCLE_BONES) rest[bone] = REST[bone]!;
  return {
    name: anim.name,
    duration: anim.duration,
    loop: anim.loop,
    vrma: writeVrma({
      fps,
      frames,
      rest,
      rotations,
      hips: moved ? hips : undefined,
      generator: "eidolon unity-anim",
    }),
  };
}
