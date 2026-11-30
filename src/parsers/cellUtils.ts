import { Atom, UnitCell } from './types';

export type Vec3 = [number, number, number];
export type LatticeVectors = [Vec3, Vec3, Vec3];

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export function cellParamsToVectors(
  a: number,
  b: number,
  c: number,
  alphaDeg: number,
  betaDeg: number,
  gammaDeg: number
): LatticeVectors {
  const alpha = alphaDeg * DEG_TO_RAD;
  const beta = betaDeg * DEG_TO_RAD;
  const gamma = gammaDeg * DEG_TO_RAD;

  const cosA = Math.cos(alpha);
  const cosB = Math.cos(beta);
  const cosG = Math.cos(gamma);
  const sinG = Math.sin(gamma);

  const v1: Vec3 = [a, 0, 0];
  const v2: Vec3 = [b * cosG, b * sinG, 0];

  const cx = c * cosB;
  const cy = Math.abs(sinG) > 1e-12 ? (c * (cosA - cosB * cosG)) / sinG : 0;
  const czSq = Math.max(0, c * c - cx * cx - cy * cy);
  const cz = Math.sqrt(czSq);
  const v3: Vec3 = [cx, cy, cz];

  return [v1, v2, v3];
}

export function vectorsToCellParams(
  v1: Vec3,
  v2: Vec3,
  v3: Vec3,
  spaceGroup?: string
): UnitCell {
  const norm = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
  const dot = (u: Vec3, v: Vec3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const a = norm(v1);
  const b = norm(v2);
  const c = norm(v3);

  const safeAngle = (u: Vec3, v: Vec3, nu: number, nv: number): number => {
    if (nu <= 1e-12 || nv <= 1e-12) {
      return 90;
    }
    const cos = Math.max(-1, Math.min(1, dot(u, v) / (nu * nv)));
    return Math.acos(cos) * RAD_TO_DEG;
  };

  return {
    a,
    b,
    c,
    alpha: safeAngle(v2, v3, b, c),
    beta: safeAngle(v1, v3, a, c),
    gamma: safeAngle(v1, v2, a, b),
    vectors: [v1, v2, v3],
    spaceGroup
  };
}

export function getCellVectors(cell: UnitCell): LatticeVectors {
  if (cell.vectors) {
    return cell.vectors;
  }
  return cellParamsToVectors(cell.a, cell.b, cell.c, cell.alpha, cell.beta, cell.gamma);
}

export function fractionalToCartesian(
  fx: number,
  fy: number,
  fz: number,
  vectors: LatticeVectors
): Vec3 {
  const [a, b, c] = vectors;
  return [
    fx * a[0] + fy * b[0] + fz * c[0],
    fx * a[1] + fy * b[1] + fz * c[1],
    fx * a[2] + fy * b[2] + fz * c[2]
  ];
}

export function cartesianToFractional(
  x: number,
  y: number,
  z: number,
  vectors: LatticeVectors
): Vec3 {
  // Columns of M are lattice vectors a, b, c: r = M * f => f = M^-1 * r
  const [a, b, c] = vectors;
  const m00 = a[0],
    m01 = b[0],
    m02 = c[0];
  const m10 = a[1],
    m11 = b[1],
    m12 = c[1];
  const m20 = a[2],
    m21 = b[2],
    m22 = c[2];

  const c00 = m11 * m22 - m12 * m21;
  const c01 = -(m10 * m22 - m12 * m20);
  const c02 = m10 * m21 - m11 * m20;

  const det = m00 * c00 + m01 * c01 + m02 * c02;
  if (Math.abs(det) < 1e-12) {
    return [0, 0, 0];
  }

  const c10 = -(m01 * m22 - m02 * m21);
  const c11 = m00 * m22 - m02 * m20;
  const c12 = -(m00 * m21 - m01 * m20);

  const c20 = m01 * m12 - m02 * m11;
  const c21 = -(m00 * m12 - m02 * m10);
  const c22 = m00 * m11 - m01 * m10;

  const invDet = 1 / det;
  // M^-1 = adj(M) / det = C^T / det
  return [
    (c00 * x + c10 * y + c20 * z) * invDet,
    (c01 * x + c11 * y + c21 * z) * invDet,
    (c02 * x + c12 * y + c22 * z) * invDet
  ];
}

export function computeBoundingBoxCell(
  atoms: Atom[],
  paddingAngstrom = 10.0
): { cell: UnitCell; shift: Vec3 } {
  const real = atoms.filter((a) => !a.isGhost);
  const list = real.length > 0 ? real : atoms;
  if (list.length === 0) {
    const a = Math.max(10, paddingAngstrom);
    return {
      cell: {
        a,
        b: a,
        c: a,
        alpha: 90,
        beta: 90,
        gamma: 90,
        vectors: [
          [a, 0, 0],
          [0, a, 0],
          [0, 0, a]
        ]
      },
      shift: [0, 0, 0]
    };
  }

  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (const a of list) {
    if (a.x < minX) minX = a.x;
    if (a.y < minY) minY = a.y;
    if (a.z < minZ) minZ = a.z;
    if (a.x > maxX) maxX = a.x;
    if (a.y > maxY) maxY = a.y;
    if (a.z > maxZ) maxZ = a.z;
  }

  const lx = Math.max(2.0, maxX - minX + paddingAngstrom);
  const ly = Math.max(2.0, maxY - minY + paddingAngstrom);
  const lz = Math.max(2.0, maxZ - minZ + paddingAngstrom);
  const halfPad = paddingAngstrom / 2;

  return {
    cell: {
      a: lx,
      b: ly,
      c: lz,
      alpha: 90,
      beta: 90,
      gamma: 90,
      vectors: [
        [lx, 0, 0],
        [0, ly, 0],
        [0, 0, lz]
      ]
    },
    shift: [-minX + halfPad, -minY + halfPad, -minZ + halfPad]
  };
}
