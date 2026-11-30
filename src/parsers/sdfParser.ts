import * as path from 'path';
import { computeFormula, lookupElement } from '../data/elements';
import { Atom, Bond, GeometryFrame, OutlineSection, ParsedOrcaData } from './types';

function mapV2000ChargeCode(code: number): number | undefined {
  switch (code) {
    case 1:
      return 3;
    case 2:
      return 2;
    case 3:
      return 1;
    case 5:
      return -1;
    case 6:
      return -2;
    case 7:
      return -3;
    default:
      return undefined;
  }
}

function mapSdfBondOrder(typeNum: number): { order: number; type: string } {
  if (typeNum === 2) return { order: 2, type: '2' };
  if (typeNum === 3) return { order: 3, type: '3' };
  if (typeNum === 4) return { order: 1.5, type: 'ar' };
  return { order: 1, type: '1' };
}

function parseSingleSdfRecord(
  lines: string[],
  startLine: number,
  endLine: number,
  frameIdx: number
): GeometryFrame | undefined {
  // Trim leading blank lines only if the record is completely empty
  let hasContent = false;
  for (let i = startLine; i < endLine; i++) {
    if (lines[i].trim() !== '') {
      hasContent = true;
      break;
    }
  }
  if (!hasContent || endLine - startLine < 4) {
    return undefined;
  }

  const title = (lines[startLine] ?? '').trim();
  const comment = (lines[startLine + 2] ?? '').trim();
  const countsLine = lines[startLine + 3] ?? '';
  const isV3000 = /\bV3000\b/i.test(countsLine);

  const atoms: Atom[] = [];
  const bonds: Bond[] = [];
  let propStartLine = startLine + 4;

  if (isV3000) {
    // Unfold V3000 M  V30 lines (handling trailing '-' line continuation)
    const v30Lines: { text: string; line: number }[] = [];
    for (let i = startLine + 4; i < endLine; i++) {
      const raw = lines[i];
      if (/^M\s+END\b/.test(raw)) {
        propStartLine = i + 1;
        break;
      }
      if (!raw.startsWith('M  V30 ')) {
        continue;
      }
      let body = raw.slice(7);
      const firstLine = i;
      while (body.endsWith('-') && i + 1 < endLine && lines[i + 1].startsWith('M  V30 ')) {
        body = body.slice(0, -1) + lines[++i].slice(7);
      }
      v30Lines.push({ text: body.trim(), line: firstLine });
    }

    let inAtom = false;
    let inBond = false;
    const idToIdx = new Map<number, number>();

    for (const entry of v30Lines) {
      const t = entry.text;
      if (/^BEGIN\s+ATOM\b/i.test(t)) {
        inAtom = true;
        continue;
      }
      if (/^END\s+ATOM\b/i.test(t)) {
        inAtom = false;
        continue;
      }
      if (/^BEGIN\s+BOND\b/i.test(t)) {
        inBond = true;
        continue;
      }
      if (/^END\s+BOND\b/i.test(t)) {
        inBond = false;
        continue;
      }

      if (inAtom) {
        const parts = t.split(/\s+/);
        if (parts.length < 5) continue;
        const id = parseInt(parts[0], 10);
        const rawElem = parts[1].replace(/^"|"$/g, '');
        const x = parseFloat(parts[2]);
        const y = parseFloat(parts[3]);
        const z = parseFloat(parts[4]);
        if (!Number.isFinite(id) || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
          continue;
        }
        const elInfo = lookupElement(rawElem);
        let formalCharge: number | undefined;
        for (let k = 5; k < parts.length; k++) {
          const chgMatch = parts[k].match(/^CHG=([+-]?\d+)$/i);
          if (chgMatch) {
            formalCharge = parseInt(chgMatch[1], 10);
          }
        }
        const idx = atoms.length;
        idToIdx.set(id, idx);
        atoms.push({
          index: idx,
          element: elInfo?.symbol ?? rawElem,
          x,
          y,
          z,
          formalCharge,
          line: entry.line
        });
      } else if (inBond) {
        const parts = t.split(/\s+/);
        if (parts.length < 4) continue;
        const typeNum = parseInt(parts[1], 10);
        const a1 = idToIdx.get(parseInt(parts[2], 10));
        const a2 = idToIdx.get(parseInt(parts[3], 10));
        if (a1 === undefined || a2 === undefined || a1 === a2) continue;
        const { order, type } = mapSdfBondOrder(typeNum);
        bonds.push({
          from: Math.min(a1, a2),
          to: Math.max(a1, a2),
          order,
          type
        });
      }
    }
  } else {
    // V2000 fixed-width counts line
    const nAtoms = parseInt(countsLine.slice(0, 3).trim(), 10);
    const nBonds = parseInt(countsLine.slice(3, 6).trim(), 10);
    if (!Number.isFinite(nAtoms) || nAtoms <= 0 || startLine + 4 + nAtoms > endLine) {
      return undefined;
    }

    for (let k = 0; k < nAtoms; k++) {
      const lineIdx = startLine + 4 + k;
      const line = lines[lineIdx] ?? '';
      let x = parseFloat(line.slice(0, 10));
      let y = parseFloat(line.slice(10, 20));
      let z = parseFloat(line.slice(20, 30));
      let rawElem = line.slice(31, 34).trim();
      let chgCode = parseInt(line.slice(36, 39).trim(), 10);

      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !rawElem) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 4) continue;
        x = parseFloat(parts[0]);
        y = parseFloat(parts[1]);
        z = parseFloat(parts[2]);
        rawElem = parts[3];
        chgCode = parts.length >= 6 ? parseInt(parts[5], 10) : 0;
      }
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        continue;
      }

      const elInfo = lookupElement(rawElem);
      atoms.push({
        index: atoms.length,
        element: elInfo?.symbol ?? rawElem,
        x,
        y,
        z,
        formalCharge: Number.isFinite(chgCode) ? mapV2000ChargeCode(chgCode) : undefined,
        line: lineIdx
      });
    }

    const bondStart = startLine + 4 + nAtoms;
    const safeNBonds = Number.isFinite(nBonds) && nBonds > 0 ? nBonds : 0;
    for (let k = 0; k < safeNBonds && bondStart + k < endLine; k++) {
      const line = lines[bondStart + k] ?? '';
      let a1 = parseInt(line.slice(0, 3).trim(), 10) - 1;
      let a2 = parseInt(line.slice(3, 6).trim(), 10) - 1;
      let typeNum = parseInt(line.slice(6, 9).trim(), 10);
      if (!Number.isFinite(a1) || !Number.isFinite(a2) || !Number.isFinite(typeNum)) {
        const parts = line.trim().split(/\s+/);
        if (parts.length >= 3) {
          a1 = parseInt(parts[0], 10) - 1;
          a2 = parseInt(parts[1], 10) - 1;
          typeNum = parseInt(parts[2], 10);
        }
      }
      if (a1 >= 0 && a1 < atoms.length && a2 >= 0 && a2 < atoms.length && a1 !== a2) {
        const { order, type } = mapSdfBondOrder(typeNum);
        bonds.push({
          from: Math.min(a1, a2),
          to: Math.max(a1, a2),
          order,
          type
        });
      }
    }

    // Parse M  CHG properties until M  END
    let sawMChg = false;
    propStartLine = bondStart + safeNBonds;
    for (let i = bondStart + safeNBonds; i < endLine; i++) {
      const line = lines[i];
      if (/^M\s+END\b/.test(line)) {
        propStartLine = i + 1;
        break;
      }
      if (line.startsWith('M  CHG')) {
        if (!sawMChg) {
          // Per MDL spec, presence of M  CHG supersedes atom-block charge codes
          for (const a of atoms) {
            a.formalCharge = undefined;
          }
          sawMChg = true;
        }
        const parts = line.slice(6).trim().split(/\s+/);
        const count = parseInt(parts[0] ?? '0', 10);
        for (let c = 0; c < count; c++) {
          const atomIdx = parseInt(parts[1 + c * 2] ?? '', 10) - 1;
          const chg = parseInt(parts[2 + c * 2] ?? '', 10);
          if (atomIdx >= 0 && atomIdx < atoms.length && Number.isFinite(chg)) {
            atoms[atomIdx].formalCharge = chg;
          }
        }
      }
    }
  }

  if (atoms.length === 0) {
    return undefined;
  }

  // Parse SD data properties for optional energy
  let energy: number | undefined;
  for (let i = propStartLine; i < endLine; i++) {
    const m = lines[i].match(/^>\s*<([^>]+)>/);
    if (m && i + 1 < endLine) {
      const propName = m[1].trim().toLowerCase();
      if (
        propName === 'e' ||
        propName === 'energy' ||
        propName === 'total_energy' ||
        propName === 'orca_energy'
      ) {
        const val = parseFloat(lines[i + 1].trim());
        if (Number.isFinite(val)) {
          energy = val;
        }
      }
    }
  }

  const formula = computeFormula(atoms);
  const label = title ? (frameIdx > 0 ? `Mol ${frameIdx + 1}: ${title}` : title) : `Molecule ${frameIdx + 1} (${formula})`;

  return {
    index: frameIdx,
    label,
    title: title || undefined,
    atoms,
    bonds: bonds.length > 0 ? bonds : undefined,
    energy,
    line: startLine,
    comment: comment || undefined
  };
}

export function parseSdfContent(content: string, filePath: string): ParsedOrcaData {
  const lines = content.split(/\r?\n/);
  const frames: GeometryFrame[] = [];
  const outline: OutlineSection[] = [];

  let recStart = 0;
  for (let i = 0; i <= lines.length; i++) {
    const isDelim = i === lines.length || lines[i].trim() === '$$$$';
    if (isDelim) {
      if (i > recStart) {
        const frame = parseSingleSdfRecord(lines, recStart, i, frames.length);
        if (frame) {
          frames.push(frame);
          const formula = computeFormula(frame.atoms);
          outline.push({
            label: frame.title || `Molecule ${frame.index + 1}`,
            detail: `${formula} (${frame.atoms.length} atoms${frame.bonds ? `, ${frame.bonds.length} bonds` : ''})`,
            line: frame.line ?? recStart,
            category: 'coords'
          });
        }
      }
      recStart = i + 1;
    }
  }

  const lastAtoms = frames.length > 0 ? frames[frames.length - 1].atoms : [];
  const lastEnergy = frames.length > 0 ? frames[frames.length - 1].energy : undefined;
  let totalFormalCharge: number | undefined;
  let hasFormal = false;
  let sumFormal = 0;
  for (const a of lastAtoms) {
    if (a.formalCharge !== undefined) {
      hasFormal = true;
      sumFormal += a.formalCharge;
    }
  }
  if (hasFormal) {
    totalFormalCharge = sumFormal;
  }

  return {
    filePath,
    fileName: path.basename(filePath),
    fileType: 'sdf',
    status: 'structure',
    formula: computeFormula(lastAtoms),
    nAtoms: lastAtoms.length,
    nGhostAtoms: lastAtoms.filter((a) => a.isGhost).length,
    charge: totalFormalCharge,
    finalEnergyEh: lastEnergy,
    frames,
    optCycles: frames
      .filter((f) => f.energy !== undefined)
      .map((f, idx) => ({
        cycle: idx + 1,
        line: f.line ?? 0,
        energy: f.energy,
        criteria: [],
        frameIndex: f.index
      })),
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
