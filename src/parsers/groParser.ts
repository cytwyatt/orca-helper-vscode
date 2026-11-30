import * as path from 'path';
import { computeFormula } from '../data/elements';
import { vectorsToCellParams } from './cellUtils';
import { inferElementFromAtomName } from './elementInference';
import { Atom, GeometryFrame, OutlineSection, ParsedOrcaData, UnitCell } from './types';

const NM_TO_ANGSTROM = 10.0;

function parseGroBoxLine(line: string): UnitCell | undefined {
  const nums = line
    .trim()
    .split(/\s+/)
    .map((s) => parseFloat(s))
    .filter((v) => Number.isFinite(v));
  if (nums.length < 3) {
    return undefined;
  }
  let v1: [number, number, number];
  let v2: [number, number, number];
  let v3: [number, number, number];

  if (nums.length >= 9) {
    // GROMACS box ordering: v1x v2y v3z v1y v1z v2x v2z v3x v3y (in nm)
    v1 = [nums[0] * NM_TO_ANGSTROM, nums[3] * NM_TO_ANGSTROM, nums[4] * NM_TO_ANGSTROM];
    v2 = [nums[5] * NM_TO_ANGSTROM, nums[1] * NM_TO_ANGSTROM, nums[6] * NM_TO_ANGSTROM];
    v3 = [nums[7] * NM_TO_ANGSTROM, nums[8] * NM_TO_ANGSTROM, nums[2] * NM_TO_ANGSTROM];
  } else {
    v1 = [nums[0] * NM_TO_ANGSTROM, 0, 0];
    v2 = [0, nums[1] * NM_TO_ANGSTROM, 0];
    v3 = [0, 0, nums[2] * NM_TO_ANGSTROM];
  }

  const a = Math.hypot(v1[0], v1[1], v1[2]);
  const b = Math.hypot(v2[0], v2[1], v2[2]);
  const c = Math.hypot(v3[0], v3[1], v3[2]);
  if (a <= 1e-6 || b <= 1e-6 || c <= 1e-6) {
    return undefined;
  }
  return vectorsToCellParams(v1, v2, v3);
}

export function parseGroContent(content: string, filePath: string): ParsedOrcaData {
  const lines = content.split(/\r?\n/);
  const frames: GeometryFrame[] = [];
  const outline: OutlineSection[] = [];

  let i = 0;
  while (i < lines.length) {
    // Skip trailing blank lines between frames
    while (i < lines.length && lines[i].trim() === '') {
      i++;
    }
    if (i + 2 >= lines.length) {
      break;
    }

    const frameStartLine = i;
    const title = lines[i].trim();
    const countLine = (lines[i + 1] ?? '').trim();
    if (!/^\d+$/.test(countLine)) {
      i++;
      continue;
    }
    const nAtoms = parseInt(countLine, 10);
    if (nAtoms <= 0 || i + 2 + nAtoms >= lines.length) {
      break;
    }

    const atoms: Atom[] = [];
    let valid = true;

    for (let k = 0; k < nAtoms; k++) {
      const lineIdx = i + 2 + k;
      const raw = lines[lineIdx] ?? '';
      if (raw.length < 25) {
        valid = false;
        break;
      }

      const resId = parseInt(raw.slice(0, 5).trim(), 10);
      const resName = raw.slice(5, 10).trim();
      const atomName = raw.slice(10, 15).trim();
      // Extract floating-point coordinates from col 20 onward (handles arbitrary decimal precision
      // and adjacent negative coordinates like "-10.123-10.456" without spaces)
      const coordFloats = raw.slice(20).match(/[+-]?\d+\.\d+(?:[eE][+-]?\d+)?/g);
      if (!coordFloats || coordFloats.length < 3) {
        valid = false;
        break;
      }

      const x = parseFloat(coordFloats[0]) * NM_TO_ANGSTROM;
      const y = parseFloat(coordFloats[1]) * NM_TO_ANGSTROM;
      const z = parseFloat(coordFloats[2]) * NM_TO_ANGSTROM;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        valid = false;
        break;
      }

      const element = inferElementFromAtomName(atomName, resName);
      atoms.push({
        index: k,
        element,
        x,
        y,
        z,
        atomName: atomName || undefined,
        residueName: resName || undefined,
        residueId: Number.isFinite(resId) ? resId : undefined,
        line: lineIdx
      });
    }

    const boxLine = lines[i + 2 + nAtoms] ?? '';
    const cell = parseGroBoxLine(boxLine);

    if (valid && atoms.length === nAtoms) {
      const frameIdx = frames.length;
      const tMatch = title.match(/\bt=\s*([+-]?\d+(?:\.\d+)?)/i);
      const label = tMatch
        ? `Frame ${frameIdx + 1} (t = ${tMatch[1]} ps)`
        : title
          ? title.length > 48
            ? `Frame ${frameIdx + 1}: ${title.slice(0, 45)}...`
            : frames.length === 0
              ? title
              : `Frame ${frameIdx + 1}: ${title}`
          : `Frame ${frameIdx + 1}`;

      frames.push({
        index: frameIdx,
        label,
        title: title || undefined,
        atoms,
        cell,
        line: frameStartLine,
        comment: title || undefined
      });

      outline.push({
        label: tMatch ? `Frame ${frameIdx + 1} (t=${tMatch[1]})` : `Frame ${frameIdx + 1}`,
        detail: cell
          ? `${nAtoms} atoms | Box ${cell.a.toFixed(1)}×${cell.b.toFixed(1)}×${cell.c.toFixed(1)} Å`
          : `${nAtoms} atoms`,
        line: frameStartLine,
        category: 'coords'
      });
    }

    i += 3 + nAtoms;
  }

  const lastFrame = frames.length > 0 ? frames[frames.length - 1] : undefined;
  const lastAtoms = lastFrame?.atoms ?? [];

  return {
    filePath,
    fileName: path.basename(filePath),
    fileType: 'gro',
    status: 'structure',
    formula: computeFormula(lastAtoms),
    nAtoms: lastAtoms.length,
    nGhostAtoms: lastAtoms.filter((a) => a.isGhost).length,
    cell: lastFrame?.cell,
    frames,
    optCycles: [],
    scfSteps: [],
    orbitals: [],
    mullikenCharges: [],
    loewdinCharges: [],
    hirshfeldCharges: [],
    frequencies: [],
    imaginaryCount: 0,
    excitedStates: [],
    errors: [],
    warnings: [],
    outline
  };
}
