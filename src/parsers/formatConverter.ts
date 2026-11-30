import * as path from 'path';
import { lookupElement } from '../data/elements';
import { inferSybylAtomType, perceiveBonds } from './bondPerception';
import {
  cartesianToFractional,
  computeBoundingBoxCell,
  getCellVectors
} from './cellUtils';
import { Atom, AtomicCharge, Bond, GeometryFrame, ParsedOrcaData } from './types';

export type ConvertTargetFormat =
  | 'orca-inp'
  | 'mol2'
  | 'xyz'
  | 'gjf'
  | 'com'
  | 'pdb'
  | 'sdf'
  | 'mol'
  | 'gro'
  | 'cif'
  | 'vasp';

export type OrcaConvertPresetId =
  | 'opt-freq-r2scan3c'
  | 'opt-freq-b3lyp'
  | 'opt-freq-wb97xd4'
  | 'sp-wb97xd4'
  | 'goat-xtb2'
  | 'preserve'
  | 'minimal';

export type GaussianConvertPresetId =
  | 'opt-freq-b3lyp'
  | 'opt-freq-wb97xd'
  | 'sp-b3lyp'
  | 'sp-wb97xd'
  | 'minimal';

export interface ConvertFormatSpec {
  id: ConvertTargetFormat;
  label: string;
  shortLabel: string;
  ext: string;
  description: string;
  supportsMultiFrame: boolean;
  isQcInput: boolean;
}

export const CONVERT_FORMAT_SPECS: ConvertFormatSpec[] = [
  {
    id: 'orca-inp',
    label: 'ORCA 6 Input (.inp)',
    shortLabel: 'ORCA (.inp)',
    ext: '.inp',
    description: 'ORCA 6 quantum chemistry input with * xyz block',
    supportsMultiFrame: false,
    isQcInput: true
  },
  {
    id: 'xyz',
    label: 'XYZ Coordinates (.xyz)',
    shortLabel: 'XYZ (.xyz)',
    ext: '.xyz',
    description: 'Cartesian coordinates in Angstrom (single or multi-frame)',
    supportsMultiFrame: true,
    isQcInput: false
  },
  {
    id: 'mol2',
    label: 'Tripos MOL2 (.mol2)',
    shortLabel: 'MOL2 (.mol2)',
    ext: '.mol2',
    description: 'Coordinates, SYBYL atom types, bonds, and partial charges',
    supportsMultiFrame: true,
    isQcInput: false
  },
  {
    id: 'gjf',
    label: 'Gaussian Input (.gjf)',
    shortLabel: 'Gaussian (.gjf)',
    ext: '.gjf',
    description: 'Gaussian 16/09 quantum chemistry input file',
    supportsMultiFrame: false,
    isQcInput: true
  },
  {
    id: 'com',
    label: 'Gaussian Input (.com)',
    shortLabel: 'Gaussian (.com)',
    ext: '.com',
    description: 'Gaussian input file with .com extension',
    supportsMultiFrame: false,
    isQcInput: true
  },
  {
    id: 'pdb',
    label: 'Protein Data Bank (.pdb)',
    shortLabel: 'PDB (.pdb)',
    ext: '.pdb',
    description: 'Standard PDB structure / multi-MODEL with CONECT & CRYST1',
    supportsMultiFrame: true,
    isQcInput: false
  },
  {
    id: 'sdf',
    label: 'MDL SDF (.sdf)',
    shortLabel: 'SDF (.sdf)',
    ext: '.sdf',
    description: 'MDL V2000/V3000 structure data file with bonds & formal charges',
    supportsMultiFrame: true,
    isQcInput: false
  },
  {
    id: 'mol',
    label: 'MDL Molfile (.mol)',
    shortLabel: 'MOL (.mol)',
    ext: '.mol',
    description: 'Single-molecule MDL V2000/V3000 Molfile',
    supportsMultiFrame: false,
    isQcInput: false
  },
  {
    id: 'gro',
    label: 'GROMACS Structure (.gro)',
    shortLabel: 'GROMACS (.gro)',
    ext: '.gro',
    description: 'GROMACS coordinates in nm with periodic box vectors',
    supportsMultiFrame: true,
    isQcInput: false
  },
  {
    id: 'cif',
    label: 'Crystallographic CIF (.cif)',
    shortLabel: 'CIF (.cif)',
    ext: '.cif',
    description: 'P1 CIF with unit cell parameters and fractional coordinates',
    supportsMultiFrame: false,
    isQcInput: false
  },
  {
    id: 'vasp',
    label: 'VASP POSCAR (.vasp)',
    shortLabel: 'VASP (.vasp)',
    ext: '.vasp',
    description: 'VASP 5 POSCAR structure with lattice vectors and species counts',
    supportsMultiFrame: false,
    isQcInput: false
  }
];

export interface OrcaPresetSpec {
  id: OrcaConvertPresetId;
  label: string;
  description: string;
  headerLines: string[];
}

export const ORCA_CONVERT_PRESETS: OrcaPresetSpec[] = [
  {
    id: 'opt-freq-r2scan3c',
    label: 'Fast Opt + Freq (r2SCAN-3c)',
    description: '! r2SCAN-3c TightOpt Freq',
    headerLines: ['%pal nprocs 8 end', '%maxcore 4000', '', '! r2SCAN-3c TightOpt Freq']
  },
  {
    id: 'opt-freq-b3lyp',
    label: 'Opt + Freq (B3LYP-D3BJ / def2-TZVP)',
    description: '! B3LYP D3BJ def2-TZVP TightOpt TightSCF Freq',
    headerLines: [
      '%pal nprocs 8 end',
      '%maxcore 4000',
      '',
      '! B3LYP D3BJ def2-TZVP TightOpt TightSCF Freq'
    ]
  },
  {
    id: 'opt-freq-wb97xd4',
    label: 'Opt + Freq (wB97X-D4 / def2-TZVP)',
    description: '! wB97X-D4 def2-TZVP TightOpt TightSCF Freq',
    headerLines: [
      '%pal nprocs 8 end',
      '%maxcore 4000',
      '',
      '! wB97X-D4 def2-TZVP TightOpt TightSCF Freq'
    ]
  },
  {
    id: 'sp-wb97xd4',
    label: 'Single Point (wB97X-D4 / def2-TZVPP)',
    description: '! wB97X-D4 def2-TZVPP TightSCF SP',
    headerLines: ['%pal nprocs 8 end', '%maxcore 4000', '', '! wB97X-D4 def2-TZVPP TightSCF SP']
  },
  {
    id: 'goat-xtb2',
    label: 'Conformational Search (XTB2 GOAT)',
    description: '! XTB2 GOAT',
    headerLines: ['%pal nprocs 8 end', '%maxcore 2000', '', '! XTB2 GOAT']
  },
  {
    id: 'minimal',
    label: 'Minimal ORCA Input (! SP)',
    description: 'Clean minimal header with * xyz coordinates only',
    headerLines: ['! SP']
  }
];

export interface GaussianPresetSpec {
  id: GaussianConvertPresetId;
  label: string;
  description: string;
  route: string;
}

export const GAUSSIAN_CONVERT_PRESETS: GaussianPresetSpec[] = [
  {
    id: 'opt-freq-b3lyp',
    label: 'Opt + Freq (B3LYP-GD3BJ / def2-TZVP)',
    description: '#p B3LYP/def2TZVP EmpiricalDispersion=GD3BJ Opt Freq',
    route: '#p B3LYP/def2TZVP EmpiricalDispersion=GD3BJ Opt Freq'
  },
  {
    id: 'opt-freq-wb97xd',
    label: 'Opt + Freq (wB97XD / def2-TZVP)',
    description: '#p wB97XD/def2TZVP Opt Freq',
    route: '#p wB97XD/def2TZVP Opt Freq'
  },
  {
    id: 'sp-b3lyp',
    label: 'Single Point (B3LYP-GD3BJ / def2-TZVPP)',
    description: '#p B3LYP/def2TZVPP EmpiricalDispersion=GD3BJ',
    route: '#p B3LYP/def2TZVPP EmpiricalDispersion=GD3BJ'
  },
  {
    id: 'sp-wb97xd',
    label: 'Single Point (wB97XD / def2-TZVPP)',
    description: '#p wB97XD/def2TZVPP',
    route: '#p wB97XD/def2TZVPP'
  },
  {
    id: 'minimal',
    label: 'Minimal Gaussian Input (#p SP)',
    description: 'Minimal route section',
    route: '#p SP'
  }
];

export interface ConvertOptions {
  targetFormat: ConvertTargetFormat;
  frameSelection?: 'last' | 'first' | 'all' | number;
  charge?: number;
  multiplicity?: number;
  orcaPreset?: OrcaConvertPresetId;
  gaussianPreset?: GaussianConvertPresetId;
  title?: string;
  includePartialCharges?: boolean;
  perceiveMissingBonds?: boolean;
}

export interface ConvertResult {
  content: string;
  defaultExtension: string;
  frameCount: number;
  atomCount: number;
  inferredCharge?: number;
  inferredMultiplicity?: number;
  warnings: string[];
}

export function getConvertFormatSpec(format: ConvertTargetFormat): ConvertFormatSpec {
  const found = CONVERT_FORMAT_SPECS.find((s) => s.id === format);
  if (!found) {
    throw new Error(`Unsupported target format: ${format}`);
  }
  return found;
}

/**
 * Compute default output path in the SAME directory as the source input file.
 */
export function getSuggestedOutputPath(
  sourceFilePath: string,
  targetFormat: ConvertTargetFormat,
  suffix = ''
): string {
  const spec = getConvertFormatSpec(targetFormat);
  const dir = path.dirname(sourceFilePath);
  const ext = path.extname(sourceFilePath);
  const base = ext ? path.basename(sourceFilePath, ext) : path.basename(sourceFilePath);
  let candidate = path.join(dir, `${base}${suffix}${spec.ext}`);
  if (path.resolve(candidate) === path.resolve(sourceFilePath)) {
    candidate = path.join(dir, `${base}${suffix}_converted${spec.ext}`);
  }
  return candidate;
}

/**
 * Infer a chemically consistent charge and spin multiplicity from parsed molecular data.
 */
export function inferDefaultChargeAndMultiplicity(
  data: ParsedOrcaData,
  frame?: GeometryFrame
): { charge: number; multiplicity: number; reason: string } {
  const targetFrame = frame ?? data.frames[data.frames.length - 1];
  const atoms = targetFrame?.atoms ?? [];

  let charge = 0;
  let chargeSource = 'default neutral';

  if (data.charge !== undefined && Number.isFinite(data.charge)) {
    charge = Math.round(data.charge);
    chargeSource = 'source file';
  } else {
    let hasFormal = false;
    let sumFormal = 0;
    let hasPartial = false;
    let sumPartial = 0;
    for (const a of atoms) {
      if (a.formalCharge !== undefined && Number.isFinite(a.formalCharge)) {
        hasFormal = true;
        sumFormal += a.formalCharge;
      }
      if (a.charge !== undefined && Number.isFinite(a.charge)) {
        hasPartial = true;
        sumPartial += a.charge;
      }
    }
    if (hasFormal) {
      charge = Math.round(sumFormal);
      chargeSource = 'formal charges';
    } else if (hasPartial) {
      const rounded = Math.round(sumPartial);
      if (Math.abs(sumPartial - rounded) < 0.08) {
        charge = rounded;
        chargeSource = 'partial charge sum';
      }
    }
  }

  let totalZ = 0;
  let allKnown = true;
  for (const a of atoms) {
    if (a.isGhost) continue;
    const el = lookupElement(a.element);
    if (!el) {
      allKnown = false;
    } else {
      totalZ += el.z;
    }
  }

  let multiplicity = 1;
  if (data.multiplicity !== undefined && data.multiplicity >= 1) {
    multiplicity = Math.round(data.multiplicity);
    if (allKnown && totalZ > 0) {
      const nElec = totalZ - charge;
      if (nElec >= 0 && (nElec + multiplicity - 1) % 2 !== 0) {
        multiplicity = nElec % 2 === 0 ? 1 : 2;
      }
    }
  } else if (allKnown && totalZ > 0) {
    const nElec = Math.max(0, totalZ - charge);
    multiplicity = nElec % 2 === 0 ? 1 : 2;
  }

  const nElecLabel = allKnown && totalZ > 0 ? `${totalZ - charge} e⁻, ` : '';
  return {
    charge,
    multiplicity,
    reason: `${nElecLabel}charge from ${chargeSource}`
  };
}

function selectFrames(
  data: ParsedOrcaData,
  targetFormat: ConvertTargetFormat,
  selection: ConvertOptions['frameSelection']
): GeometryFrame[] {
  if (data.frames.length === 0) {
    return [];
  }
  const spec = getConvertFormatSpec(targetFormat);
  if (typeof selection === 'number') {
    const clamped = Math.max(0, Math.min(selection, data.frames.length - 1));
    return [data.frames[clamped]];
  }
  if (selection === 'all' && spec.supportsMultiFrame) {
    return data.frames;
  }
  if (selection === 'first') {
    return [data.frames[0]];
  }
  // Default: last frame (final geometry for optimizations / single frame for structures)
  return [data.frames[data.frames.length - 1]];
}

function filterRealAtomsAndRemapBonds(
  frame: GeometryFrame,
  warnings: string[],
  formatLabel: string
): { atoms: Atom[]; bonds?: Bond[]; indexMap: Map<number, number> } {
  const ghostCount = frame.atoms.filter((a) => a.isGhost).length;
  if (ghostCount === 0 || ghostCount === frame.atoms.length) {
    const identity = new Map<number, number>();
    frame.atoms.forEach((a, idx) => identity.set(a.index, idx));
    return { atoms: frame.atoms, bonds: frame.bonds, indexMap: identity };
  }

  warnings.push(`Excluded ${ghostCount} ghost/dummy atom(s) not supported by ${formatLabel}.`);
  const indexMap = new Map<number, number>();
  const realAtoms: Atom[] = [];
  for (const a of frame.atoms) {
    if (a.isGhost) continue;
    const newIdx = realAtoms.length;
    indexMap.set(a.index, newIdx);
    realAtoms.push({ ...a, index: newIdx });
  }

  let remappedBonds: Bond[] | undefined;
  if (frame.bonds) {
    remappedBonds = [];
    for (const b of frame.bonds) {
      const f = indexMap.get(b.from);
      const t = indexMap.get(b.to);
      if (f !== undefined && t !== undefined && f !== t) {
        remappedBonds.push({
          ...b,
          from: Math.min(f, t),
          to: Math.max(f, t)
        });
      }
    }
  }

  return { atoms: realAtoms, bonds: remappedBonds, indexMap };
}

function resolvePartialChargesForFrame(
  data: ParsedOrcaData,
  frame: GeometryFrame,
  realAtoms: Atom[],
  includePartialCharges: boolean
): { values: number[]; chargeType: string } {
  if (!includePartialCharges) {
    return { values: realAtoms.map(() => 0), chargeType: 'NO_CHARGES' };
  }

  // 1. Per-atom charges directly on frame atoms (e.g. MOL2 -> MOL2)
  const hasAtomCharges = realAtoms.some((a) => a.charge !== undefined && Number.isFinite(a.charge));
  if (hasAtomCharges) {
    return {
      values: realAtoms.map((a) => (a.charge !== undefined && Number.isFinite(a.charge) ? a.charge : 0)),
      chargeType: 'USER_CHARGES'
    };
  }

  // 2. Fallback to data-level charges (e.g. ORCA .out Hirshfeld / Mulliken / Loewdin -> MOL2)
  // Only apply if this is the last/only frame
  const isFinalFrame = frame.index === data.frames.length - 1;
  if (isFinalFrame) {
    const candidates: { list?: AtomicCharge[]; label: string }[] = [
      { list: data.fileCharges, label: 'USER_CHARGES' },
      { list: data.hirshfeldCharges, label: 'USER_CHARGES' },
      { list: data.mullikenCharges, label: 'USER_CHARGES' },
      { list: data.loewdinCharges, label: 'USER_CHARGES' }
    ];
    for (const cand of candidates) {
      if (cand.list && cand.list.length > 0) {
        const byOrigIdx = new Map(cand.list.map((c) => [c.atomIndex, c.charge]));
        const matched = frame.atoms.filter((a) => !a.isGhost).map((a) => byOrigIdx.get(a.index) ?? 0);
        if (matched.length === realAtoms.length && matched.some((v) => Math.abs(v) > 1e-6)) {
          return { values: matched, chargeType: cand.label };
        }
      }
    }
  }

  return { values: realAtoms.map(() => 0), chargeType: 'NO_CHARGES' };
}

function buildAdjacency(bonds: Bond[]): Map<number, Bond[]> {
  const adj = new Map<number, Bond[]>();
  for (const b of bonds) {
    let l1 = adj.get(b.from);
    if (!l1) {
      l1 = [];
      adj.set(b.from, l1);
    }
    l1.push(b);
    let l2 = adj.get(b.to);
    if (!l2) {
      l2 = [];
      adj.set(b.to, l2);
    }
    l2.push(b);
  }
  return adj;
}

function makeUniqueAtomNames(atoms: Atom[]): string[] {
  const counters = new Map<string, number>();
  return atoms.map((a) => {
    if (a.atomName && a.atomName.trim()) {
      return a.atomName.trim().replace(/\s+/g, '_').slice(0, 8);
    }
    const cnt = (counters.get(a.element) ?? 0) + 1;
    counters.set(a.element, cnt);
    return `${a.element}${cnt}`;
  });
}

function formatOrcaInput(
  data: ParsedOrcaData,
  frame: GeometryFrame,
  charge: number,
  multiplicity: number,
  presetId: OrcaConvertPresetId,
  title: string
): string {
  const lines: string[] = [];
  lines.push(`# Converted from ${data.fileName} (${title})`);

  if (
    presetId === 'preserve' &&
    data.fileType === 'orca-input' &&
    data.simpleInputKeywords &&
    data.simpleInputKeywords.length > 0
  ) {
    lines.push('%pal nprocs 8 end');
    lines.push('%maxcore 4000');
    lines.push('');
    lines.push(`! ${data.simpleInputKeywords.join(' ')}`);
  } else {
    const preset =
      ORCA_CONVERT_PRESETS.find((p) => p.id === presetId) ?? ORCA_CONVERT_PRESETS[0];
    lines.push(...preset.headerLines);
  }

  lines.push('');
  lines.push(`* xyz ${charge} ${multiplicity}`);
  for (const a of frame.atoms) {
    const tag = a.isGhost ? `${a.element} :` : a.element;
    lines.push(
      `  ${tag.padEnd(4)} ${a.x.toFixed(8).padStart(14)} ${a.y.toFixed(8).padStart(14)} ${a.z.toFixed(8).padStart(14)}`
    );
  }
  lines.push('*');
  return lines.join('\n') + '\n';
}

function formatGaussianInput(
  data: ParsedOrcaData,
  frame: GeometryFrame,
  charge: number,
  multiplicity: number,
  presetId: GaussianConvertPresetId,
  title: string,
  stem: string
): string {
  const preset =
    GAUSSIAN_CONVERT_PRESETS.find((p) => p.id === presetId) ?? GAUSSIAN_CONVERT_PRESETS[0];
  const lines: string[] = [
    '%nprocshared=8',
    '%mem=16GB',
    `%chk=${stem}.chk`,
    preset.route,
    '',
    title || `Converted from ${data.fileName}`,
    '',
    `${charge} ${multiplicity}`
  ];

  for (const a of frame.atoms) {
    const tag = a.isGhost
      ? a.element.toLowerCase() === 'bq'
        ? 'Bq'
        : `${a.element}-Bq`
      : a.element;
    lines.push(
      ` ${tag.padEnd(6)} ${a.x.toFixed(8).padStart(14)} ${a.y.toFixed(8).padStart(14)} ${a.z.toFixed(8).padStart(14)}`
    );
  }
  // Gaussian requires trailing blank line(s)
  lines.push('', '');
  return lines.join('\n');
}

function formatXyz(frames: GeometryFrame[], defaultTitle: string): string {
  const out: string[] = [];
  for (const f of frames) {
    out.push(String(f.atoms.length));
    const comment =
      f.energy !== undefined
        ? `${f.title || f.label || defaultTitle} E = ${f.energy.toFixed(12)} Eh`
        : f.comment || f.title || f.label || defaultTitle;
    out.push(comment);
    for (const a of f.atoms) {
      const tag = a.isGhost ? `${a.element}:` : a.element;
      out.push(
        `  ${tag.padEnd(4)} ${a.x.toFixed(8).padStart(14)} ${a.y.toFixed(8).padStart(14)} ${a.z.toFixed(8).padStart(14)}`
      );
    }
  }
  return out.join('\n') + '\n';
}

function formatMol2(
  data: ParsedOrcaData,
  frames: GeometryFrame[],
  defaultTitle: string,
  includePartialCharges: boolean,
  perceiveMissingBonds: boolean,
  warnings: string[]
): string {
  const blocks: string[] = [];

  for (const frame of frames) {
    const { atoms, bonds: existingBonds } = filterRealAtomsAndRemapBonds(frame, warnings, 'MOL2');
    const bonds =
      existingBonds && existingBonds.length > 0
        ? existingBonds
        : perceiveMissingBonds
          ? perceiveBonds(atoms)
          : [];
    const adj = buildAdjacency(bonds);
    const names = makeUniqueAtomNames(atoms);
    const { values: charges, chargeType } = resolvePartialChargesForFrame(
      data,
      frame,
      atoms,
      includePartialCharges
    );

    const molTitle = (frame.title || defaultTitle || 'molecule').replace(/\r?\n/g, ' ').trim();
    const lines: string[] = [
      '@<TRIPOS>MOLECULE',
      molTitle,
      ` ${atoms.length} ${bonds.length} 1 0 0`,
      'SMALL',
      chargeType
    ];
    if (frame.energy !== undefined) {
      lines.push('', `E = ${frame.energy.toFixed(10)} Eh`);
    }
    lines.push('', '@<TRIPOS>ATOM');

    for (let i = 0; i < atoms.length; i++) {
      const a = atoms[i];
      const sybyl = inferSybylAtomType(i, atoms, adj);
      const substId = a.residueId ?? 1;
      const substName = (a.residueName || 'MOL').replace(/\s+/g, '').slice(0, 8);
      const chg = charges[i] ?? 0;
      lines.push(
        `${String(i + 1).padStart(7)} ${names[i].padEnd(8)} ${a.x.toFixed(4).padStart(10)} ${a.y.toFixed(4).padStart(10)} ${a.z.toFixed(4).padStart(10)} ${sybyl.padEnd(7)} ${String(substId).padStart(4)} ${substName.padEnd(8)} ${chg.toFixed(4).padStart(9)}`
      );
    }

    lines.push('@<TRIPOS>BOND');
    for (let bIdx = 0; bIdx < bonds.length; bIdx++) {
      const b = bonds[bIdx];
      const bType =
        b.type && /^(1|2|3|ar|am|du|un|nc)$/i.test(b.type)
          ? b.type.toLowerCase()
          : b.order === 1.5
            ? 'ar'
            : b.order >= 3
              ? '3'
              : b.order === 2
                ? '2'
                : '1';
      lines.push(
        `${String(bIdx + 1).padStart(6)} ${String(b.from + 1).padStart(5)} ${String(b.to + 1).padStart(5)} ${bType}`
      );
    }

    blocks.push(lines.join('\n'));
  }

  return blocks.join('\n\n') + '\n';
}

function formatPdbAtomName(atomName: string, element: string): string {
  const clean = atomName.trim().slice(0, 4);
  if (clean.length === 4) {
    return clean;
  }
  if (element.length >= 2) {
    return clean.padEnd(4);
  }
  return (' ' + clean).padEnd(4);
}

function formatPdbFormalCharge(chg?: number): string {
  if (!chg || !Number.isFinite(chg) || chg === 0) {
    return '  ';
  }
  const abs = Math.min(9, Math.abs(Math.round(chg)));
  return `${abs}${chg > 0 ? '+' : '-'}`;
}

function formatPdb(
  frames: GeometryFrame[],
  defaultTitle: string,
  perceiveMissingBonds: boolean,
  warnings: string[]
): string {
  const lines: string[] = [];
  const titleText = (frames[0]?.title || defaultTitle || 'Converted by ORCA 6 Helper')
    .replace(/\r?\n/g, ' ')
    .slice(0, 68);
  lines.push(`TITLE     ${titleText}`);

  const cell = frames[0]?.cell;
  if (cell) {
    const sg = (cell.spaceGroup || 'P 1').padEnd(11).slice(0, 11);
    lines.push(
      `CRYST1${cell.a.toFixed(3).padStart(9)}${cell.b.toFixed(3).padStart(9)}${cell.c.toFixed(3).padStart(9)}${cell.alpha.toFixed(2).padStart(7)}${cell.beta.toFixed(2).padStart(7)}${cell.gamma.toFixed(2).padStart(7)} ${sg}   1`
    );
  }

  const multi = frames.length > 1;
  let lastBonds: Bond[] = [];
  let lastAtomCount = 0;

  for (let fIdx = 0; fIdx < frames.length; fIdx++) {
    const frame = frames[fIdx];
    const { atoms, bonds: existingBonds } = filterRealAtomsAndRemapBonds(frame, warnings, 'PDB');
    const names = makeUniqueAtomNames(atoms);

    if (multi) {
      lines.push(`MODEL     ${String(fIdx + 1).padStart(4)}`);
    }

    for (let i = 0; i < atoms.length; i++) {
      const a = atoms[i];
      const rec = a.isHetatm === false ? 'ATOM  ' : 'HETATM';
      const serial = String((i + 1) % 100000).padStart(5);
      const nameField = formatPdbAtomName(names[i], a.element);
      const resName = (a.residueName || 'MOL').slice(0, 3).padStart(3);
      const chain = (a.chainId || 'A').slice(0, 1);
      const resSeq = String((a.residueId ?? 1) % 10000).padStart(4);
      const x = a.x.toFixed(3).padStart(8);
      const y = a.y.toFixed(3).padStart(8);
      const z = a.z.toFixed(3).padStart(8);
      const elem = a.element.slice(0, 2).padStart(2);
      const chg = formatPdbFormalCharge(a.formalCharge);

      lines.push(
        `${rec}${serial} ${nameField} ${resName} ${chain}${resSeq}    ${x}${y}${z}  1.00  0.00          ${elem}${chg}`
      );
    }

    if (multi) {
      lines.push('ENDMDL');
    }

    if (fIdx === frames.length - 1) {
      lastAtomCount = atoms.length;
      if (atoms.length <= 99999) {
        lastBonds =
          existingBonds && existingBonds.length > 0
            ? existingBonds
            : perceiveMissingBonds && atoms.length <= 5000
              ? perceiveBonds(atoms)
              : [];
      }
    }
  }

  // Emit CONECT records (chunked up to 4 bonded serials per line per PDB spec)
  if (lastBonds.length > 0 && lastAtomCount <= 99999) {
    const conectMap = new Map<number, number[]>();
    const addTarget = (src: number, dst: number, mult: number) => {
      let arr = conectMap.get(src);
      if (!arr) {
        arr = [];
        conectMap.set(src, arr);
      }
      for (let m = 0; m < mult; m++) {
        arr.push(dst);
      }
    };
    for (const b of lastBonds) {
      const mult = b.order >= 3 ? 3 : b.order === 2 ? 2 : 1;
      addTarget(b.from + 1, b.to + 1, mult);
      addTarget(b.to + 1, b.from + 1, mult);
    }
    const sortedKeys = Array.from(conectMap.keys()).sort((a, b) => a - b);
    for (const src of sortedKeys) {
      const targets = conectMap.get(src)!;
      for (let off = 0; off < targets.length; off += 4) {
        const slice = targets.slice(off, off + 4);
        lines.push(
          `CONECT${String(src).padStart(5)}${slice.map((t) => String(t).padStart(5)).join('')}`
        );
      }
    }
  }

  lines.push('END');
  return lines.join('\n') + '\n';
}

function formatSingleMolBlock(
  atoms: Atom[],
  bonds: Bond[],
  title: string,
  comment: string
): string[] {
  const lines: string[] = [
    title.replace(/\r?\n/g, ' ').slice(0, 80),
    '  ORCA6Hlp          3D',
    comment.replace(/\r?\n/g, ' ').slice(0, 80)
  ];

  // Use V3000 automatically if counts exceed V2000 3-digit limit (999)
  if (atoms.length > 999 || bonds.length > 999) {
    lines.push('  0  0  0     0  0            999 V3000');
    lines.push('M  V30 BEGIN CTAB');
    lines.push(`M  V30 COUNTS ${atoms.length} ${bonds.length} 0 0 0`);
    lines.push('M  V30 BEGIN ATOM');
    for (let i = 0; i < atoms.length; i++) {
      const a = atoms[i];
      const chgPart = a.formalCharge ? ` CHG=${a.formalCharge}` : '';
      lines.push(
        `M  V30 ${i + 1} ${a.element} ${a.x.toFixed(6)} ${a.y.toFixed(6)} ${a.z.toFixed(6)} 0${chgPart}`
      );
    }
    lines.push('M  V30 END ATOM');
    lines.push('M  V30 BEGIN BOND');
    for (let i = 0; i < bonds.length; i++) {
      const b = bonds[i];
      const typeNum = b.order === 1.5 ? 4 : b.order >= 3 ? 3 : b.order === 2 ? 2 : 1;
      lines.push(`M  V30 ${i + 1} ${typeNum} ${b.from + 1} ${b.to + 1}`);
    }
    lines.push('M  V30 END BOND');
    lines.push('M  V30 END CTAB');
    lines.push('M  END');
    return lines;
  }

  // Standard V2000
  lines.push(
    `${String(atoms.length).padStart(3)}${String(bonds.length).padStart(3)}  0  0  0  0  0  0  0  0999 V2000`
  );
  for (const a of atoms) {
    lines.push(
      `${a.x.toFixed(4).padStart(10)}${a.y.toFixed(4).padStart(10)}${a.z.toFixed(4).padStart(10)} ${a.element.padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0`
    );
  }
  for (const b of bonds) {
    const typeNum = b.order === 1.5 ? 4 : b.order >= 3 ? 3 : b.order === 2 ? 2 : 1;
    lines.push(
      `${String(b.from + 1).padStart(3)}${String(b.to + 1).padStart(3)}${String(typeNum).padStart(3)}  0  0  0  0`
    );
  }

  // Formal charges via M  CHG (up to 8 entries per line)
  const charged = atoms
    .map((a, idx) => ({ idx: idx + 1, chg: a.formalCharge ?? 0 }))
    .filter((c) => c.chg !== 0);
  for (let off = 0; off < charged.length; off += 8) {
    const chunk = charged.slice(off, off + 8);
    const pairs = chunk
      .map((c) => `${String(c.idx).padStart(4)}${String(c.chg).padStart(4)}`)
      .join('');
    lines.push(`M  CHG${String(chunk.length).padStart(3)}${pairs}`);
  }

  lines.push('M  END');
  return lines;
}

function formatSdfOrMol(
  frames: GeometryFrame[],
  isSdf: boolean,
  defaultTitle: string,
  perceiveMissingBonds: boolean,
  warnings: string[]
): string {
  const out: string[] = [];

  for (const frame of frames) {
    const { atoms, bonds: existingBonds } = filterRealAtomsAndRemapBonds(
      frame,
      warnings,
      isSdf ? 'SDF' : 'MOL'
    );
    const bonds =
      existingBonds && existingBonds.length > 0
        ? existingBonds
        : perceiveMissingBonds
          ? perceiveBonds(atoms)
          : [];
    const title = frame.title || defaultTitle || 'molecule';
    const comment = frame.comment || 'Converted by ORCA 6 Helper';
    out.push(...formatSingleMolBlock(atoms, bonds, title, comment));

    if (isSdf) {
      if (frame.energy !== undefined) {
        out.push('> <ENERGY>');
        out.push(frame.energy.toFixed(10));
        out.push('');
      }
      out.push('$$$$');
    }
  }

  return out.join('\n') + '\n';
}

function formatGro(
  frames: GeometryFrame[],
  defaultTitle: string,
  warnings: string[]
): string {
  const ANGSTROM_TO_NM = 0.1;
  const out: string[] = [];

  for (const frame of frames) {
    const { atoms } = filterRealAtomsAndRemapBonds(frame, warnings, 'GRO');
    const names = makeUniqueAtomNames(atoms);
    const title = (frame.title || frame.label || defaultTitle || 'Converted by ORCA 6 Helper')
      .replace(/\r?\n/g, ' ')
      .trim();

    let shift: [number, number, number] = [0, 0, 0];
    let cell = frame.cell;
    if (!cell) {
      const bbox = computeBoundingBoxCell(atoms, 10.0);
      cell = bbox.cell;
      shift = bbox.shift;
    }

    out.push(title);
    out.push(String(atoms.length).padStart(5));

    for (let i = 0; i < atoms.length; i++) {
      const a = atoms[i];
      const resId = String((a.residueId ?? 1) % 100000).padStart(5);
      const resName = (a.residueName || 'MOL').slice(0, 5).padEnd(5);
      const atomName = names[i].slice(0, 5).padStart(5);
      const atomNum = String((i + 1) % 100000).padStart(5);
      const xNm = ((a.x + shift[0]) * ANGSTROM_TO_NM).toFixed(3).padStart(8);
      const yNm = ((a.y + shift[1]) * ANGSTROM_TO_NM).toFixed(3).padStart(8);
      const zNm = ((a.z + shift[2]) * ANGSTROM_TO_NM).toFixed(3).padStart(8);
      out.push(`${resId}${resName}${atomName}${atomNum}${xNm}${yNm}${zNm}`);
    }

    const vecs = getCellVectors(cell);
    const [v1, v2, v3] = vecs;
    const isOrtho =
      Math.abs(v1[1]) < 1e-6 &&
      Math.abs(v1[2]) < 1e-6 &&
      Math.abs(v2[0]) < 1e-6 &&
      Math.abs(v2[2]) < 1e-6 &&
      Math.abs(v3[0]) < 1e-6 &&
      Math.abs(v3[1]) < 1e-6;

    if (isOrtho) {
      out.push(
        `  ${(v1[0] * ANGSTROM_TO_NM).toFixed(5)}  ${(v2[1] * ANGSTROM_TO_NM).toFixed(5)}  ${(v3[2] * ANGSTROM_TO_NM).toFixed(5)}`
      );
    } else {
      // GROMACS triclinic box ordering: v1x v2y v3z v1y v1z v2x v2z v3x v3y
      const vals = [v1[0], v2[1], v3[2], v1[1], v1[2], v2[0], v2[2], v3[0], v3[1]].map((v) =>
        (v * ANGSTROM_TO_NM).toFixed(5)
      );
      out.push('  ' + vals.join('  '));
    }
  }

  return out.join('\n') + '\n';
}

function formatCif(
  frame: GeometryFrame,
  defaultTitle: string,
  warnings: string[]
): string {
  const { atoms } = filterRealAtomsAndRemapBonds(frame, warnings, 'CIF');
  const names = makeUniqueAtomNames(atoms);
  let cell = frame.cell;
  let shift: [number, number, number] = [0, 0, 0];
  if (!cell) {
    const bbox = computeBoundingBoxCell(atoms, 10.0);
    cell = bbox.cell;
    shift = bbox.shift;
  }
  const vectors = getCellVectors(cell);
  const safeDataName = (frame.title || defaultTitle || 'structure')
    .replace(/[^A-Za-z0-9_.-]/g, '_')
    .slice(0, 60);

  const lines: string[] = [
    `data_${safeDataName}`,
    `_audit_creation_method            'ORCA 6 Helper for VS Code'`,
    `_cell_length_a                    ${cell.a.toFixed(6)}`,
    `_cell_length_b                    ${cell.b.toFixed(6)}`,
    `_cell_length_c                    ${cell.c.toFixed(6)}`,
    `_cell_angle_alpha                 ${cell.alpha.toFixed(4)}`,
    `_cell_angle_beta                  ${cell.beta.toFixed(4)}`,
    `_cell_angle_gamma                 ${cell.gamma.toFixed(4)}`,
    `_symmetry_space_group_name_H-M    '${cell.spaceGroup || 'P 1'}'`,
    `_symmetry_Int_Tables_number       1`,
    'loop_',
    '  _symmetry_equiv_pos_as_xyz',
    "  'x, y, z'",
    'loop_',
    '  _atom_site_label',
    '  _atom_site_type_symbol',
    '  _atom_site_fract_x',
    '  _atom_site_fract_y',
    '  _atom_site_fract_z',
    '  _atom_site_occupancy'
  ];

  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i];
    const [fx, fy, fz] = cartesianToFractional(
      a.x + shift[0],
      a.y + shift[1],
      a.z + shift[2],
      vectors
    );
    lines.push(
      `  ${names[i].padEnd(8)} ${a.element.padEnd(4)} ${fx.toFixed(6).padStart(10)} ${fy.toFixed(6).padStart(10)} ${fz.toFixed(6).padStart(10)}  1.0000`
    );
  }

  return lines.join('\n') + '\n';
}

function formatVaspPoscar(
  frame: GeometryFrame,
  defaultTitle: string,
  warnings: string[]
): string {
  const { atoms } = filterRealAtomsAndRemapBonds(frame, warnings, 'VASP POSCAR');
  let cell = frame.cell;
  let shift: [number, number, number] = [0, 0, 0];
  const hadCell = Boolean(cell);
  if (!cell) {
    const bbox = computeBoundingBoxCell(atoms, 10.0);
    cell = bbox.cell;
    shift = bbox.shift;
  }
  const vectors = getCellVectors(cell);

  // Group atoms by element species in first-seen order (required by VASP POSCAR)
  const speciesOrder: string[] = [];
  const grouped = new Map<string, Atom[]>();
  for (const a of atoms) {
    let list = grouped.get(a.element);
    if (!list) {
      list = [];
      grouped.set(a.element, list);
      speciesOrder.push(a.element);
    }
    list.push(a);
  }

  const lines: string[] = [
    (frame.title || defaultTitle || 'Converted by ORCA 6 Helper').replace(/\r?\n/g, ' '),
    '1.00000000000000'
  ];
  for (const v of vectors) {
    lines.push(
      `  ${v[0].toFixed(10).padStart(16)} ${v[1].toFixed(10).padStart(16)} ${v[2].toFixed(10).padStart(16)}`
    );
  }
  lines.push('  ' + speciesOrder.join('  '));
  lines.push('  ' + speciesOrder.map((s) => grouped.get(s)!.length).join('  '));

  if (hadCell) {
    lines.push('Direct');
    for (const s of speciesOrder) {
      for (const a of grouped.get(s)!) {
        const [fx, fy, fz] = cartesianToFractional(a.x, a.y, a.z, vectors);
        lines.push(
          `  ${fx.toFixed(10).padStart(16)} ${fy.toFixed(10).padStart(16)} ${fz.toFixed(10).padStart(16)}`
        );
      }
    }
  } else {
    lines.push('Cartesian');
    for (const s of speciesOrder) {
      for (const a of grouped.get(s)!) {
        lines.push(
          `  ${(a.x + shift[0]).toFixed(10).padStart(16)} ${(a.y + shift[1]).toFixed(10).padStart(16)} ${(a.z + shift[2]).toFixed(10).padStart(16)}`
        );
      }
    }
  }

  return lines.join('\n') + '\n';
}

export function convertParsedData(
  data: ParsedOrcaData,
  options: ConvertOptions
): ConvertResult {
  const spec = getConvertFormatSpec(options.targetFormat);
  const frames = selectFrames(data, options.targetFormat, options.frameSelection);
  if (frames.length === 0) {
    throw new Error(`No molecular geometry frames found in "${data.fileName}".`);
  }

  const warnings: string[] = [];
  const ext = path.extname(data.fileName);
  const stem = ext ? path.basename(data.fileName, ext) : data.fileName;
  const title = options.title || frames[0].title || stem;
  const includePartialCharges = options.includePartialCharges !== false;
  const perceiveMissingBonds = options.perceiveMissingBonds !== false;

  const primaryFrame = frames[frames.length - 1];
  const inferred = inferDefaultChargeAndMultiplicity(data, primaryFrame);
  const charge = options.charge ?? inferred.charge;
  const multiplicity = options.multiplicity ?? inferred.multiplicity;

  let content: string;

  switch (options.targetFormat) {
    case 'orca-inp':
      content = formatOrcaInput(
        data,
        primaryFrame,
        charge,
        multiplicity,
        options.orcaPreset ?? (data.fileType === 'orca-input' ? 'preserve' : 'opt-freq-r2scan3c'),
        title
      );
      break;
    case 'gjf':
    case 'com':
      content = formatGaussianInput(
        data,
        primaryFrame,
        charge,
        multiplicity,
        options.gaussianPreset ?? 'opt-freq-b3lyp',
        title,
        stem
      );
      break;
    case 'xyz':
      content = formatXyz(frames, title);
      break;
    case 'mol2':
      content = formatMol2(
        data,
        frames,
        title,
        includePartialCharges,
        perceiveMissingBonds,
        warnings
      );
      break;
    case 'pdb':
      content = formatPdb(frames, title, perceiveMissingBonds, warnings);
      break;
    case 'sdf':
      content = formatSdfOrMol(frames, true, title, perceiveMissingBonds, warnings);
      break;
    case 'mol':
      content = formatSdfOrMol([primaryFrame], false, title, perceiveMissingBonds, warnings);
      break;
    case 'gro':
      content = formatGro(frames, title, warnings);
      break;
    case 'cif':
      content = formatCif(primaryFrame, title, warnings);
      break;
    case 'vasp':
      content = formatVaspPoscar(primaryFrame, title, warnings);
      break;
  }

  return {
    content,
    defaultExtension: spec.ext,
    frameCount: frames.length,
    atomCount: primaryFrame.atoms.length,
    inferredCharge: charge,
    inferredMultiplicity: multiplicity,
    warnings
  };
}
