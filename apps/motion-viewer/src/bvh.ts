// A minimal BVH reader with forward kinematics. Rotation channels compose in the order listed
// (R = R_c1 * R_c2 * R_c3); a position channel adds to the joint's offset.
import { Quaternion, Vector3 } from "three";

export interface BvhJoint {
  readonly name: string;
  readonly parent: number;
  offset: [number, number, number];
  readonly channels: string[];
  readonly children: number[];
  /** The first End Site's offset, if any. */
  end: [number, number, number] | null;
  channelOffset: number;
}

export interface Bvh {
  readonly joints: BvhJoint[];
  readonly frames: number;
  readonly frameTime: number;
  readonly channelCount: number;
  readonly data: Float32Array;
}

export interface JointPose {
  readonly q: Quaternion;
  readonly p: Vector3;
}

export function parseBvh(text: string): Bvh {
  const tokens = text.split(/\s+/).filter(Boolean);
  let i = 0;
  const next = () => {
    const t = tokens[i++];
    if (t === undefined) throw new Error("unexpected end of BVH");
    return t;
  };
  const joints: BvhJoint[] = [];
  if (next() !== "HIERARCHY") throw new Error("not a BVH file");
  const readJoint = (parent: number) => {
    const name = next();
    if (next() !== "{") throw new Error(`expected { after ${name}`);
    const joint: BvhJoint = {
      name,
      parent,
      offset: [0, 0, 0],
      channels: [],
      children: [],
      end: null,
      channelOffset: 0,
    };
    const index = joints.push(joint) - 1;
    if (parent >= 0) joints[parent]!.children.push(index);
    for (;;) {
      const t = next();
      if (t === "OFFSET") joint.offset = [+next(), +next(), +next()];
      else if (t === "CHANNELS") {
        const n = +next();
        for (let k = 0; k < n; k++) joint.channels.push(next());
      } else if (t === "JOINT") readJoint(index);
      else if (t === "End") {
        next(); // Site
        next(); // {
        next(); // OFFSET
        const end: [number, number, number] = [+next(), +next(), +next()];
        next(); // }
        joint.end ??= end;
      } else if (t === "}") break;
      else throw new Error(`unexpected BVH token ${t}`);
    }
  };
  if (next() !== "ROOT") throw new Error("expected ROOT");
  readJoint(-1);
  if (next() !== "MOTION") throw new Error("expected MOTION");
  next(); // Frames:
  const frames = +next();
  next(); // Frame
  next(); // Time:
  const frameTime = +next();
  let channelCount = 0;
  for (const j of joints) {
    j.channelOffset = channelCount;
    channelCount += j.channels.length;
  }
  const data = new Float32Array(frames * channelCount);
  for (let k = 0; k < data.length; k++) data[k] = +(tokens[i++] ?? 0);
  return { joints, frames, frameTime, channelCount, data };
}

const AXES: Record<string, Vector3> = {
  X: new Vector3(1, 0, 0),
  Y: new Vector3(0, 1, 0),
  Z: new Vector3(0, 0, 1),
};

/** World rotation and position of every joint at frame `f`, written into `out` when given. */
export function poseAt(bvh: Bvh, f: number, out?: JointPose[]): JointPose[] {
  const base = f * bvh.channelCount;
  const step = new Quaternion();
  const result = out ?? bvh.joints.map(() => ({ q: new Quaternion(), p: new Vector3() }));
  for (const [index, joint] of bvh.joints.entries()) {
    const local = new Quaternion();
    const pos = new Vector3().fromArray(joint.offset);
    for (const [k, ch] of joint.channels.entries()) {
      const v = bvh.data[base + joint.channelOffset + k]!;
      const axis = ch[0]!;
      if (ch.endsWith("rotation")) {
        local.multiply(step.setFromAxisAngle(AXES[axis]!, (v * Math.PI) / 180));
      } else if (ch.endsWith("position")) {
        const c = "XYZ".indexOf(axis);
        pos.setComponent(c, joint.offset[c]! + v);
      }
    }
    const r = result[index]!;
    if (joint.parent < 0) {
      r.q.copy(local);
      r.p.copy(pos);
    } else {
      const parent = result[joint.parent]!;
      r.q.copy(parent.q).multiply(local);
      r.p.copy(pos).applyQuaternion(parent.q).add(parent.p);
    }
  }
  return result;
}

export function jointIndex(bvh: Bvh): Map<string, number> {
  return new Map(bvh.joints.map((j, i) => [j.name, i]));
}
