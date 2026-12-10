// The few quaternion and matrix operations reading, writing and converting VRMA files take, without
// Three.js, so the avatar entry stays light for pages that never draw a 3D model. Quaternions are
// [x, y, z, w]; matrices are column-major 4×4, as glTF stores them. Each matches Three.js's own.

export type Quat = [number, number, number, number];
export type Vec3 = [number, number, number];
export type Mat4 = Float64Array;

type Q = ArrayLike<number>;

/** The quaternion at `offset` of a flat array. */
export const quatAt = (values: Q, offset = 0): Quat => [
  values[offset] ?? 0,
  values[offset + 1] ?? 0,
  values[offset + 2] ?? 0,
  values[offset + 3] ?? 1,
];

/** a × b: b's rotation first, then a's. */
export function multiply(a: Q, b: Q, out: Quat = [0, 0, 0, 1]): Quat {
  const ax = a[0]!;
  const ay = a[1]!;
  const az = a[2]!;
  const aw = a[3]!;
  const bx = b[0]!;
  const by = b[1]!;
  const bz = b[2]!;
  const bw = b[3]!;
  out[0] = ax * bw + aw * bx + ay * bz - az * by;
  out[1] = ay * bw + aw * by + az * bx - ax * bz;
  out[2] = az * bw + aw * bz + ax * by - ay * bx;
  out[3] = aw * bw - ax * bx - ay * by - az * bz;
  return out;
}

/** The inverse of a unit quaternion. */
export function invert(q: Q, out: Quat = [0, 0, 0, 1]): Quat {
  out[0] = -q[0]!;
  out[1] = -q[1]!;
  out[2] = -q[2]!;
  out[3] = q[3]!;
  return out;
}

export function normalize(q: Quat): Quat {
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  if (n === 0) {
    q[0] = 0;
    q[1] = 0;
    q[2] = 0;
    q[3] = 1;
    return q;
  }
  q[0] /= n;
  q[1] /= n;
  q[2] /= n;
  q[3] /= n;
  return q;
}

/** The shorter way from a to b by t. */
export function slerp(a: Q, b: Q, t: number, out: Quat = [0, 0, 0, 1]): Quat {
  const ax = a[0]!;
  const ay = a[1]!;
  const az = a[2]!;
  const aw = a[3]!;
  let bx = b[0]!;
  let by = b[1]!;
  let bz = b[2]!;
  let bw = b[3]!;
  let cos = ax * bx + ay * by + az * bz + aw * bw;
  if (cos < 0) {
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
    cos = -cos;
  }
  if (t === 0 || cos >= 1) {
    out[0] = ax;
    out[1] = ay;
    out[2] = az;
    out[3] = aw;
    return out;
  }
  const sinSq = 1 - cos * cos;
  if (sinSq <= Number.EPSILON) {
    const s = 1 - t;
    out[0] = s * ax + t * bx;
    out[1] = s * ay + t * by;
    out[2] = s * az + t * bz;
    out[3] = s * aw + t * bw;
    return normalize(out);
  }
  const sin = Math.sqrt(sinSq);
  const half = Math.atan2(sin, cos);
  const ra = Math.sin((1 - t) * half) / sin;
  const rb = Math.sin(t * half) / sin;
  out[0] = ax * ra + bx * rb;
  out[1] = ay * ra + by * rb;
  out[2] = az * ra + bz * rb;
  out[3] = aw * ra + bw * rb;
  return out;
}

/** v turned by q. */
export function rotate(q: Q, v: ArrayLike<number>, out: Vec3 = [0, 0, 0]): Vec3 {
  const qx = q[0]!;
  const qy = q[1]!;
  const qz = q[2]!;
  const qw = q[3]!;
  const vx = v[0]!;
  const vy = v[1]!;
  const vz = v[2]!;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  out[0] = vx + qw * tx + qy * tz - qz * ty;
  out[1] = vy + qw * ty + qz * tx - qx * tz;
  out[2] = vz + qw * tz + qx * ty - qy * tx;
  return out;
}

export function compose(t: ArrayLike<number>, q: Q, s: ArrayLike<number>): Mat4 {
  const x = q[0]!;
  const y = q[1]!;
  const z = q[2]!;
  const w = q[3]!;
  const sx = s[0]!;
  const sy = s[1]!;
  const sz = s[2]!;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  return Float64Array.of(
    (1 - (yy + zz)) * sx,
    (xy + wz) * sx,
    (xz - wy) * sx,
    0,
    (xy - wz) * sy,
    (1 - (xx + zz)) * sy,
    (yz + wx) * sy,
    0,
    (xz + wy) * sz,
    (yz - wx) * sz,
    (1 - (xx + yy)) * sz,
    0,
    t[0]!,
    t[1]!,
    t[2]!,
    1,
  );
}

/** a × b. */
export function multiplyMatrices(a: Mat4, b: Mat4): Mat4 {
  const out = new Float64Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row]! * b[col * 4 + k]!;
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

export function transformPoint(m: Mat4, v: ArrayLike<number>, out: Vec3 = [0, 0, 0]): Vec3 {
  const x = v[0]!;
  const y = v[1]!;
  const z = v[2]!;
  const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]! || 1;
  out[0] = (m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w;
  out[1] = (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w;
  out[2] = (m[2]! * x + m[6]! * y + m[10]! * z + m[14]!) / w;
  return out;
}

/** A matrix's translation and rotation, its scale divided out. */
export function decompose(m: Mat4): { readonly position: Vec3; readonly rotation: Quat } {
  let sx = Math.hypot(m[0]!, m[1]!, m[2]!);
  const sy = Math.hypot(m[4]!, m[5]!, m[6]!);
  const sz = Math.hypot(m[8]!, m[9]!, m[10]!);
  const det =
    m[0]! * (m[5]! * m[10]! - m[9]! * m[6]!) -
    m[4]! * (m[1]! * m[10]! - m[9]! * m[2]!) +
    m[8]! * (m[1]! * m[6]! - m[5]! * m[2]!);
  if (det < 0) sx = -sx;
  const ix = sx === 0 ? 0 : 1 / sx;
  const iy = sy === 0 ? 0 : 1 / sy;
  const iz = sz === 0 ? 0 : 1 / sz;
  const m11 = m[0]! * ix;
  const m21 = m[1]! * ix;
  const m31 = m[2]! * ix;
  const m12 = m[4]! * iy;
  const m22 = m[5]! * iy;
  const m32 = m[6]! * iy;
  const m13 = m[8]! * iz;
  const m23 = m[9]! * iz;
  const m33 = m[10]! * iz;
  const rotation: Quat = [0, 0, 0, 1];
  const trace = m11 + m22 + m33;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    rotation[3] = 0.25 / s;
    rotation[0] = (m32 - m23) * s;
    rotation[1] = (m13 - m31) * s;
    rotation[2] = (m21 - m12) * s;
  } else if (m11 > m22 && m11 > m33) {
    const s = 2 * Math.sqrt(1 + m11 - m22 - m33);
    rotation[3] = (m32 - m23) / s;
    rotation[0] = 0.25 * s;
    rotation[1] = (m12 + m21) / s;
    rotation[2] = (m13 + m31) / s;
  } else if (m22 > m33) {
    const s = 2 * Math.sqrt(1 + m22 - m11 - m33);
    rotation[3] = (m13 - m31) / s;
    rotation[0] = (m12 + m21) / s;
    rotation[1] = 0.25 * s;
    rotation[2] = (m23 + m32) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m33 - m11 - m22);
    rotation[3] = (m21 - m12) / s;
    rotation[0] = (m13 + m31) / s;
    rotation[1] = (m23 + m32) / s;
    rotation[2] = 0.25 * s;
  }
  return { position: [m[12]!, m[13]!, m[14]!], rotation };
}

export const identityMatrix = (): Mat4 => compose([0, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
