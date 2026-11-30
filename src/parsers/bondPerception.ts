import { lookupElement } from '../data/elements';
import { Atom, Bond } from './types';

const MAX_VALENCE: Record<string, number> = {
  H: 1,
  F: 1,
  Cl: 1,
  Br: 1,
  I: 1,
  O: 2,
  N: 4,
  C: 4,
  B: 4,
  Si: 4,
  P: 5,
  S: 6
};

const CELL_SIZE = 2.8; // Angstrom

/**
 * Perceive covalent bonds from 3D Cartesian coordinates (in Angstrom)
 * using an O(N) 3D voxel spatial hash grid and covalent radii.
 */
export function perceiveBonds(atoms: Atom[], maxAtoms = 20000): Bond[] {
  if (atoms.length < 2 || atoms.length > maxAtoms) {
    return [];
  }

  const radii = new Float64Array(atoms.length);
  const grid = new Map<string, number[]>();

  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i];
    if (a.isGhost) {
      radii[i] = 0;
      continue;
    }
    radii[i] = lookupElement(a.element)?.covalentRadius ?? 0.77;
    const gx = Math.floor(a.x / CELL_SIZE);
    const gy = Math.floor(a.y / CELL_SIZE);
    const gz = Math.floor(a.z / CELL_SIZE);
    const key = `${gx},${gy},${gz}`;
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push(i);
  }

  interface CandidateBond {
    from: number;
    to: number;
    dist: number;
    score: number; // dist / (r_i + r_j)
  }

  const candidates: CandidateBond[] = [];

  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i];
    if (a.isGhost || radii[i] <= 0) {
      continue;
    }
    const gx = Math.floor(a.x / CELL_SIZE);
    const gy = Math.floor(a.y / CELL_SIZE);
    const gz = Math.floor(a.z / CELL_SIZE);

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = grid.get(`${gx + dx},${gy + dy},${gz + dz}`);
          if (!bucket) {
            continue;
          }
          for (let k = 0; k < bucket.length; k++) {
            const j = bucket[k];
            if (j <= i) {
              continue;
            }
            const b = atoms[j];
            if (b.isGhost || radii[j] <= 0) {
              continue;
            }
            const rx = a.x - b.x;
            const ry = a.y - b.y;
            const rz = a.z - b.z;
            const d2 = rx * rx + ry * ry + rz * rz;
            if (d2 < 0.16) {
              // < 0.40 A overlapping / invalid
              continue;
            }
            const rSum = radii[i] + radii[j];
            // Tighter H-H cutoff so geminal hydrogens don't falsely bond
            const maxDist =
              a.element === 'H' && b.element === 'H' ? 1.05 : Math.min(rSum + 0.42, rSum * 1.28);
            if (d2 <= maxDist * maxDist) {
              const dist = Math.sqrt(d2);
              candidates.push({ from: i, to: j, dist, score: dist / rSum });
            }
          }
        }
      }
    }
  }

  // Sort shortest normalized bond lengths first so valence pruning keeps real bonds
  candidates.sort((u, v) => u.score - v.score);

  const deg = new Int32Array(atoms.length);
  const bonds: Bond[] = [];

  for (const c of candidates) {
    const elA = atoms[c.from].element;
    const elB = atoms[c.to].element;
    const maxA = MAX_VALENCE[elA] ?? 12;
    const maxB = MAX_VALENCE[elB] ?? 12;
    if (deg[c.from] >= maxA || deg[c.to] >= maxB) {
      continue;
    }
    deg[c.from]++;
    deg[c.to]++;
    bonds.push({
      from: c.from,
      to: c.to,
      order: 1,
      type: '1'
    });
  }

  bonds.sort((u, v) => (u.from !== v.from ? u.from - v.from : u.to - v.to));
  return bonds;
}

const VALID_SYBYL_RE = /^[A-Z][a-z]?(?:\.[a-zA-Z0-9]+)?$/;

/**
 * Infer a SYBYL atom type for MOL2 output (preserves valid SYBYL types if already present).
 */
export function inferSybylAtomType(
  atomIdx: number,
  atoms: Atom[],
  adj: Map<number, Bond[]>
): string {
  const atom = atoms[atomIdx];
  if (atom.atomType && VALID_SYBYL_RE.test(atom.atomType)) {
    return atom.atomType;
  }

  const el = atom.element;
  const incident = adj.get(atomIdx) ?? [];
  const deg = incident.length;
  const hasAromatic = incident.some((b) => b.order === 1.5 || b.type === 'ar');
  const hasTriple = incident.some((b) => b.order >= 3);
  const hasDouble = incident.some((b) => b.order === 2);

  if (el === 'C') {
    if (hasAromatic) return 'C.ar';
    if (hasTriple || (deg <= 2 && hasDouble)) return 'C.1';
    if (hasDouble || deg === 3) return 'C.2';
    return 'C.3';
  }
  if (el === 'N') {
    if (hasAromatic) return 'N.ar';
    if (hasTriple) return 'N.1';
    // Check amide N bonded to C=O
    for (const b of incident) {
      const otherIdx = b.from === atomIdx ? b.to : b.from;
      if (atoms[otherIdx]?.element === 'C') {
        const cBonds = adj.get(otherIdx) ?? [];
        const hasCarbonylO = cBonds.some((cb) => {
          const oi = cb.from === otherIdx ? cb.to : cb.from;
          return atoms[oi]?.element === 'O' && (cb.order === 2 || (adj.get(oi)?.length ?? 0) === 1);
        });
        if (hasCarbonylO) {
          return 'N.am';
        }
      }
    }
    if (hasDouble) return 'N.2';
    if (deg >= 4) return 'N.4';
    return 'N.3';
  }
  if (el === 'O') {
    if (deg === 1) {
      const otherIdx = incident[0].from === atomIdx ? incident[0].to : incident[0].from;
      const other = atoms[otherIdx];
      if (other?.element === 'C') {
        const cBonds = adj.get(otherIdx) ?? [];
        const terminalOs = cBonds.filter((cb) => {
          const oi = cb.from === otherIdx ? cb.to : cb.from;
          return atoms[oi]?.element === 'O' && (adj.get(oi)?.length ?? 0) === 1;
        });
        if (terminalOs.length >= 2) {
          return 'O.co2';
        }
      }
      if (hasDouble || other?.element === 'C' || other?.element === 'N' || other?.element === 'S' || other?.element === 'P') {
        return 'O.2';
      }
    }
    return 'O.3';
  }
  if (el === 'S') {
    const bondedOs = incident.filter((b) => {
      const oi = b.from === atomIdx ? b.to : b.from;
      return atoms[oi]?.element === 'O' && (adj.get(oi)?.length ?? 0) === 1;
    }).length;
    if (bondedOs >= 2) return 'S.O2';
    if (bondedOs === 1) return 'S.O';
    if (hasDouble) return 'S.2';
    return 'S.3';
  }
  if (el === 'P') {
    return 'P.3';
  }
  return el;
}
