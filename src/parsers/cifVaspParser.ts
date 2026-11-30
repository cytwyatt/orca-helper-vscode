import * as path from 'path';
import { computeFormula, lookupElement } from '../data/elements';
import {
  cellParamsToVectors,
  fractionalToCartesian,
  LatticeVectors,
  vectorsToCellParams
} from './cellUtils';
import { inferElementFromAtomName } from './elementInference';
import { Atom, GeometryFrame, OutlineSection, ParsedOrcaData, UnitCell } from './types';

function parseCifFloat(raw: string): number {
  const cleaned = raw.trim().replace(/\([^)]*\)/g, '');
  return parseFloat(cleaned);
}

function unquoteCif(raw: string): string {
  const s = raw.trim();
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    return s.slice(1, -1);
  }
  return s;
}

function tokenizeCifLine(line: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    while (i < n && /\s/.test(line[i])) i++;
    if (i >= n) break;
    if (line[i] === '#') break;
    if (line[i] === "'" || line[i] === '"') {
      const q = line[i++];
      const start = i;
      while (i < n && !(line[i] === q && (i + 1 === n || /\s/.test(line[i + 1])))) {
        i++;
      }
      tokens.push(line.slice(start, i));
      if (i < n && line[i] === q) i++;
    } else {
      const start = i;
      while (i < n && !/\s/.test(line[i])) i++;
      tokens.push(line.slice(start, i));
    }
  }
  return tokens;
}

function resolveCifElement(typeSymbol?: string, label?: string): string {
  if (typeSymbol && typeSymbol !== '.' && typeSymbol !== '?') {
    const cleaned = typeSymbol.replace(/[0-9+-]+$/g, '').trim();
    const el = lookupElement(cleaned);
    if (el) {
      return el.symbol;
    }
  }
  if (label && label !== '.' && label !== '?') {
    return inferElementFromAtomName(label);
  }
  return 'X';
}

export function parseCifContent(content: string, filePath: string): ParsedOrcaData {
  const lines = content.split(/\r?\n/);
  const frames: GeometryFrame[] = [];
  const outline: OutlineSection[] = [];

  let blockName = '';
  let blockStartLine = 0;
  let cellA: number | undefined;
  let cellB: number | undefined;
  let cellC: number | undefined;
  let cellAlpha = 90;
  let cellBeta = 90;
  let cellGamma = 90;
  let spaceGroup: string | undefined;

  let rawSites: {
    element: string;
    label?: string;
    fx?: number;
    fy?: number;
    fz?: number;
    cx?: number;
    cy?: number;
    cz?: number;
    line: number;
  }[] = [];

  const finalizeBlock = () => {
    if (rawSites.length === 0) {
      return;
    }
    let cell: UnitCell | undefined;
    let vectors: LatticeVectors | undefined;
    if (
      cellA !== undefined &&
      cellB !== undefined &&
      cellC !== undefined &&
      cellA > 0 &&
      cellB > 0 &&
      cellC > 0
    ) {
      vectors = cellParamsToVectors(cellA, cellB, cellC, cellAlpha, cellBeta, cellGamma);
      cell = {
        a: cellA,
        b: cellB,
        c: cellC,
        alpha: cellAlpha,
        beta: cellBeta,
        gamma: cellGamma,
        vectors,
        spaceGroup
      };
    }

    const atoms: Atom[] = [];
    for (const s of rawSites) {
      let x: number;
      let y: number;
      let z: number;
      if (s.cx !== undefined && s.cy !== undefined && s.cz !== undefined) {
        x = s.cx;
        y = s.cy;
        z = s.cz;
      } else if (
        s.fx !== undefined &&
        s.fy !== undefined &&
        s.fz !== undefined &&
        vectors
      ) {
        [x, y, z] = fractionalToCartesian(s.fx, s.fy, s.fz, vectors);
      } else {
        continue;
      }
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        continue;
      }
      atoms.push({
        index: atoms.length,
        element: s.element,
        x,
        y,
        z,
        atomName: s.label,
        line: s.line
      });
    }

    if (atoms.length === 0) {
      return;
    }

    const formula = computeFormula(atoms);
    const title = blockName || path.basename(filePath, path.extname(filePath));
    frames.push({
      index: frames.length,
      label: blockName ? `${blockName} (${formula})` : `CIF Structure (${formula})`,
      title,
      atoms,
      cell,
      line: blockStartLine,
      comment: spaceGroup ? `Space group: ${spaceGroup}` : undefined
    });

    outline.push({
      label: blockName ? `data_${blockName}` : `CIF Block ${frames.length}`,
      detail: cell
        ? `${formula} (${atoms.length} atoms | ${cell.a.toFixed(2)}×${cell.b.toFixed(2)}×${cell.c.toFixed(2)} Å)`
        : `${formula} (${atoms.length} atoms)`,
      line: blockStartLine,
      category: 'coords'
    });
  };

  let inLoop = false;
  let loopTags: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    if (/^data_/i.test(trimmed)) {
      finalizeBlock();
      blockName = trimmed.slice(5).trim();
      blockStartLine = i;
      cellA = cellB = cellC = undefined;
      cellAlpha = cellBeta = cellGamma = 90;
      spaceGroup = undefined;
      rawSites = [];
      inLoop = false;
      loopTags = [];
      continue;
    }

    if (/^loop_$/i.test(trimmed)) {
      inLoop = true;
      loopTags = [];
      continue;
    }

    if (trimmed.startsWith('_')) {
      const tokens = tokenizeCifLine(trimmed);
      const tag = tokens[0].toLowerCase();
      if (inLoop && tokens.length === 1) {
        loopTags.push(tag);
        continue;
      }
      // Single key-value pair ends any active loop
      inLoop = false;
      loopTags = [];
      const val = tokens.slice(1).join(' ');
      if (tag === '_cell_length_a') {
        const v = parseCifFloat(val);
        if (Number.isFinite(v)) cellA = v;
      } else if (tag === '_cell_length_b') {
        const v = parseCifFloat(val);
        if (Number.isFinite(v)) cellB = v;
      } else if (tag === '_cell_length_c') {
        const v = parseCifFloat(val);
        if (Number.isFinite(v)) cellC = v;
      } else if (tag === '_cell_angle_alpha') {
        const v = parseCifFloat(val);
        if (Number.isFinite(v)) cellAlpha = v;
      } else if (tag === '_cell_angle_beta') {
        const v = parseCifFloat(val);
        if (Number.isFinite(v)) cellBeta = v;
      } else if (tag === '_cell_angle_gamma') {
        const v = parseCifFloat(val);
        if (Number.isFinite(v)) cellGamma = v;
      } else if (
        tag === '_symmetry_space_group_name_h-m' ||
        tag === '_space_group_name_h-m_alt'
      ) {
        spaceGroup = unquoteCif(val) || undefined;
      }
      continue;
    }

    if (inLoop && loopTags.length > 0) {
      const isAtomSiteLoop = loopTags.some((t) => t.startsWith('_atom_site_'));
      if (!isAtomSiteLoop) {
        continue;
      }

      const tokens = tokenizeCifLine(trimmed);
      if (tokens.length < loopTags.length) {
        continue;
      }

      const idxType = loopTags.indexOf('_atom_site_type_symbol');
      const idxLabel = loopTags.indexOf('_atom_site_label');
      const idxFx = loopTags.indexOf('_atom_site_fract_x');
      const idxFy = loopTags.indexOf('_atom_site_fract_y');
      const idxFz = loopTags.indexOf('_atom_site_fract_z');
      const idxCx = loopTags.indexOf('_atom_site_cartn_x');
      const idxCy = loopTags.indexOf('_atom_site_cartn_y');
      const idxCz = loopTags.indexOf('_atom_site_cartn_z');

      const typeSym = idxType >= 0 ? tokens[idxType] : undefined;
      const label = idxLabel >= 0 ? tokens[idxLabel] : undefined;
      const fx = idxFx >= 0 ? parseCifFloat(tokens[idxFx]) : undefined;
      const fy = idxFy >= 0 ? parseCifFloat(tokens[idxFy]) : undefined;
      const fz = idxFz >= 0 ? parseCifFloat(tokens[idxFz]) : undefined;
      const cx = idxCx >= 0 ? parseCifFloat(tokens[idxCx]) : undefined;
      const cy = idxCy >= 0 ? parseCifFloat(tokens[idxCy]) : undefined;
      const cz = idxCz >= 0 ? parseCifFloat(tokens[idxCz]) : undefined;

      const hasCart = cx !== undefined && cy !== undefined && cz !== undefined && Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz);
      const hasFract = fx !== undefined && fy !== undefined && fz !== undefined && Number.isFinite(fx) && Number.isFinite(fy) && Number.isFinite(fz);
      if (!hasCart && !hasFract) {
        continue;
      }

      rawSites.push({
        element: resolveCifElement(typeSym, label),
        label,
        fx: hasFract ? fx : undefined,
        fy: hasFract ? fy : undefined,
        fz: hasFract ? fz : undefined,
        cx: hasCart ? cx : undefined,
        cy: hasCart ? cy : undefined,
        cz: hasCart ? cz : undefined,
        line: i
      });
    }
  }

  finalizeBlock();

  const lastFrame = frames.length > 0 ? frames[frames.length - 1] : undefined;
  const lastAtoms = lastFrame?.atoms ?? [];

  return {
    filePath,
    fileName: path.basename(filePath),
    fileType: 'cif',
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

export function isVaspPoscarFileName(filePath: string): boolean {
  const base = path.basename(filePath).toLowerCase();
  const ext = path.extname(base);
  if (ext === '.vasp' || ext === '.poscar') {
    return true;
  }
  return (
    base === 'poscar' ||
    base === 'contcar' ||
    base.startsWith('poscar.') ||
    base.startsWith('contcar.')
  );
}

export function parseVaspPoscarContent(content: string, filePath: string): ParsedOrcaData {
  const lines = content.split(/\r?\n/);
  const frames: GeometryFrame[] = [];
  const outline: OutlineSection[] = [];

  if (lines.length < 8) {
    return emptyVaspData(filePath);
  }

  const title = lines[0].trim();
  const scaleRaw = parseFloat(lines[1].trim().split(/\s+/)[0] ?? '');
  if (!Number.isFinite(scaleRaw) || scaleRaw === 0) {
    return emptyVaspData(filePath);
  }

  const parseVec = (line: string): [number, number, number] | undefined => {
    const nums = line
      .trim()
      .split(/\s+/)
      .map((s) => parseFloat(s));
    if (nums.length < 3 || nums.slice(0, 3).some((n) => !Number.isFinite(n))) {
      return undefined;
    }
    return [nums[0], nums[1], nums[2]];
  };

  const rawV1 = parseVec(lines[2]);
  const rawV2 = parseVec(lines[3]);
  const rawV3 = parseVec(lines[4]);
  if (!rawV1 || !rawV2 || !rawV3) {
    return emptyVaspData(filePath);
  }

  let scale = scaleRaw;
  if (scaleRaw < 0) {
    // Negative scale factor in VASP specifies target cell volume = |scaleRaw|
    const det =
      rawV1[0] * (rawV2[1] * rawV3[2] - rawV2[2] * rawV3[1]) -
      rawV1[1] * (rawV2[0] * rawV3[2] - rawV2[2] * rawV3[0]) +
      rawV1[2] * (rawV2[0] * rawV3[1] - rawV2[1] * rawV3[0]);
    const vol = Math.abs(det);
    if (vol <= 1e-12) {
      return emptyVaspData(filePath);
    }
    scale = Math.cbrt(Math.abs(scaleRaw) / vol);
  }

  const vectors: LatticeVectors = [
    [rawV1[0] * scale, rawV1[1] * scale, rawV1[2] * scale],
    [rawV2[0] * scale, rawV2[1] * scale, rawV2[2] * scale],
    [rawV3[0] * scale, rawV3[1] * scale, rawV3[2] * scale]
  ];
  const cell = vectorsToCellParams(vectors[0], vectors[1], vectors[2]);

  // Line 5: either species symbols (VASP 5) or counts (VASP 4)
  let cursor = 5;
  const line5Tokens = lines[cursor].trim().split(/\s+/).filter(Boolean);
  let species: string[] = [];
  let counts: number[] = [];

  if (line5Tokens.length > 0 && line5Tokens.every((t) => /^\d+$/.test(t))) {
    // VASP 4: counts on line 5; try extracting element names from title line 0
    counts = line5Tokens.map((t) => parseInt(t, 10));
    const titleTokens = title.split(/\s+/).filter((t) => Boolean(lookupElement(t)));
    species = counts.map((_, idx) => lookupElement(titleTokens[idx] ?? '')?.symbol ?? `X`);
    cursor = 6;
  } else {
    // VASP 5: species symbols on line 5, counts on line 6
    species = line5Tokens.map((t) => lookupElement(t)?.symbol ?? t);
    cursor = 6;
    if (cursor >= lines.length) {
      return emptyVaspData(filePath);
    }
    counts = lines[cursor]
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => parseInt(t, 10));
    cursor = 7;
  }

  if (counts.length === 0 || counts.some((c) => !Number.isFinite(c) || c < 0)) {
    return emptyVaspData(filePath);
  }

  // Optional "Selective dynamics" line
  if (cursor < lines.length && /^[sS]/.test(lines[cursor].trim())) {
    cursor++;
  }
  if (cursor >= lines.length) {
    return emptyVaspData(filePath);
  }

  const modeLine = lines[cursor].trim();
  const isCartesian = /^[cCkK]/.test(modeLine);
  const coordStartLine = cursor + 1;
  cursor++;

  // Build flat element sequence
  const elemSeq: string[] = [];
  for (let s = 0; s < counts.length; s++) {
    const sym = species[s] ?? 'X';
    for (let c = 0; c < counts[s]; c++) {
      elemSeq.push(sym);
    }
  }

  const atoms: Atom[] = [];
  for (let k = 0; k < elemSeq.length && cursor + k < lines.length; k++) {
    const raw = lines[cursor + k].trim();
    if (!raw) break;
    const nums = raw
      .split(/\s+/)
      .slice(0, 3)
      .map((s) => parseFloat(s));
    if (nums.length < 3 || nums.some((n) => !Number.isFinite(n))) {
      break;
    }
    let x: number;
    let y: number;
    let z: number;
    if (isCartesian) {
      // VASP Cartesian coordinates are scaled by the universal scale factor
      x = nums[0] * scale;
      y = nums[1] * scale;
      z = nums[2] * scale;
    } else {
      [x, y, z] = fractionalToCartesian(nums[0], nums[1], nums[2], vectors);
    }
    atoms.push({
      index: atoms.length,
      element: elemSeq[k],
      x,
      y,
      z,
      line: cursor + k
    });
  }

  if (atoms.length > 0) {
    const formula = computeFormula(atoms);
    frames.push({
      index: 0,
      label: title ? `${title} (${formula})` : `POSCAR (${formula})`,
      title: title || undefined,
      atoms,
      cell,
      line: 0,
      comment: isCartesian ? 'Cartesian' : 'Direct'
    });
    outline.push({
      label: 'Lattice Cell',
      detail: `${cell.a.toFixed(2)} × ${cell.b.toFixed(2)} × ${cell.c.toFixed(2)} Å`,
      line: 2,
      category: 'header'
    });
    outline.push({
      label: `${isCartesian ? 'Cartesian' : 'Direct'} Coordinates`,
      detail: `${formula} (${atoms.length} atoms)`,
      line: coordStartLine,
      category: 'coords'
    });
  }

  return {
    filePath,
    fileName: path.basename(filePath),
    fileType: 'vasp',
    status: 'structure',
    formula: computeFormula(atoms),
    nAtoms: atoms.length,
    nGhostAtoms: 0,
    cell: atoms.length > 0 ? cell : undefined,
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

function emptyVaspData(filePath: string): ParsedOrcaData {
  return {
    filePath,
    fileName: path.basename(filePath),
    fileType: 'vasp',
    status: 'structure',
    formula: 'Empty',
    nAtoms: 0,
    nGhostAtoms: 0,
    frames: [],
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
    outline: []
  };
}
