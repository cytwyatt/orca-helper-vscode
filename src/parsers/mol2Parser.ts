import * as path from 'path';
import { computeFormula } from '../data/elements';
import { resolveMol2Element } from './elementInference';
import { Atom, AtomicCharge, Bond, GeometryFrame, OutlineSection, ParsedOrcaData } from './types';

function parseMol2BondOrder(rawType: string): number {
  const t = rawType.trim().toLowerCase();
  if (t === '1') return 1;
  if (t === '2') return 2;
  if (t === '3') return 3;
  if (t === 'ar' || t === 'am') return 1.5;
  const n = parseFloat(t);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

export function parseMol2Content(content: string, filePath: string): ParsedOrcaData {
  const lines = content.split(/\r?\n/);
  const frames: GeometryFrame[] = [];
  const outline: OutlineSection[] = [];

  type Section = 'NONE' | 'MOLECULE' | 'ATOM' | 'BOND' | 'OTHER';
  let section: Section = 'NONE';
  let molHeaderIdx = 0;
  let molStartLine = 0;
  let atomSectionLine = -1;
  let bondSectionLine = -1;

  let molName = '';
  let chargeType = '';
  let molComment = '';
  let atoms: Atom[] = [];
  let bonds: Bond[] = [];
  let idToIndex = new Map<number, number>();
  let hasActiveMolecule = false;
  let lastCharges: AtomicCharge[] = [];
  let inferredCharge: number | undefined;

  const finalizeMolecule = () => {
    if (!hasActiveMolecule || atoms.length === 0) {
      return;
    }
    const frameIdx = frames.length;
    const title = molName || path.basename(filePath, path.extname(filePath));
    const formula = computeFormula(atoms);
    const label =
      frames.length === 0 && molName
        ? molName
        : molName
          ? `Mol ${frameIdx + 1}: ${molName}`
          : `Molecule ${frameIdx + 1}`;

    let energy: number | undefined;
    const energySrc = `${molName} ${molComment}`;
    const eMatch =
      energySrc.match(/\bE(?:nergy)?\s*[=:]?\s*([+-]?\d+\.\d+(?:[eE][+-]?\d+)?)/i);
    if (eMatch) {
      energy = parseFloat(eMatch[1]);
    }

    frames.push({
      index: frameIdx,
      label,
      title,
      atoms,
      bonds: bonds.length > 0 ? bonds : undefined,
      energy,
      line: molStartLine,
      comment: molComment || chargeType || undefined
    });

    const children: OutlineSection[] = [];
    if (atomSectionLine >= 0) {
      children.push({
        label: `@<TRIPOS>ATOM`,
        detail: `${atoms.length} atoms`,
        line: atomSectionLine,
        category: 'coords'
      });
    }
    if (bondSectionLine >= 0) {
      children.push({
        label: `@<TRIPOS>BOND`,
        detail: `${bonds.length} bonds`,
        line: bondSectionLine,
        category: 'block'
      });
    }

    outline.push({
      label: title || `Molecule ${frameIdx + 1}`,
      detail: `${formula} (${atoms.length} atoms${bonds.length > 0 ? `, ${bonds.length} bonds` : ''})`,
      line: molStartLine,
      category: 'coords',
      children: children.length > 0 ? children : undefined
    });

    // Extract partial charges from this molecule (kept for last/primary frame)
    const molCharges: AtomicCharge[] = [];
    let hasNonZeroCharge = false;
    let sumCharge = 0;
    for (const a of atoms) {
      if (a.charge !== undefined && Number.isFinite(a.charge)) {
        molCharges.push({ atomIndex: a.index, element: a.element, charge: a.charge });
        sumCharge += a.charge;
        if (Math.abs(a.charge) > 1e-6) {
          hasNonZeroCharge = true;
        }
      }
    }
    if (
      molCharges.length === atoms.length &&
      (hasNonZeroCharge || (chargeType && chargeType.toUpperCase() !== 'NO_CHARGES'))
    ) {
      lastCharges = molCharges;
      const rounded = Math.round(sumCharge);
      if (Math.abs(sumCharge - rounded) < 0.08) {
        inferredCharge = rounded;
      }
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('#')) {
      continue;
    }

    if (trimmed.startsWith('@<TRIPOS>')) {
      const tag = trimmed.slice(9).trim().toUpperCase();
      if (tag === 'MOLECULE') {
        finalizeMolecule();
        hasActiveMolecule = true;
        section = 'MOLECULE';
        molHeaderIdx = 0;
        molStartLine = i;
        atomSectionLine = -1;
        bondSectionLine = -1;
        molName = '';
        chargeType = '';
        molComment = '';
        atoms = [];
        bonds = [];
        idToIndex = new Map<number, number>();
      } else if (tag === 'ATOM') {
        section = 'ATOM';
        atomSectionLine = i;
        if (!hasActiveMolecule) {
          hasActiveMolecule = true;
          molStartLine = i;
        }
      } else if (tag === 'BOND') {
        section = 'BOND';
        bondSectionLine = i;
      } else {
        section = 'OTHER';
      }
      continue;
    }

    if (section === 'MOLECULE') {
      if (molHeaderIdx === 0) {
        molName = trimmed;
      } else if (molHeaderIdx === 3) {
        chargeType = trimmed;
      } else if (molHeaderIdx >= 4 && trimmed && !molComment) {
        molComment = trimmed;
      }
      molHeaderIdx++;
      continue;
    }

    if (!trimmed) {
      continue;
    }

    if (section === 'ATOM') {
      const parts = trimmed.split(/\s+/);
      if (parts.length < 6) {
        continue;
      }
      const atomId = parseInt(parts[0], 10);
      const atomName = parts[1];
      const x = parseFloat(parts[2]);
      const y = parseFloat(parts[3]);
      const z = parseFloat(parts[4]);
      const atomType = parts[5];
      if (!Number.isFinite(atomId) || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        continue;
      }
      const { element, isDummy } = resolveMol2Element(atomType, atomName);
      const substId = parts.length >= 7 ? parseInt(parts[6], 10) : undefined;
      const substName = parts.length >= 8 ? parts[7] : undefined;
      const chargeVal = parts.length >= 9 ? parseFloat(parts[8]) : undefined;

      const idx = atoms.length;
      idToIndex.set(atomId, idx);
      atoms.push({
        index: idx,
        element,
        x,
        y,
        z,
        isGhost: isDummy || undefined,
        atomName,
        atomType,
        residueId: Number.isFinite(substId) ? substId : undefined,
        residueName: substName,
        charge: chargeVal !== undefined && Number.isFinite(chargeVal) ? chargeVal : undefined,
        line: i
      });
      continue;
    }

    if (section === 'BOND') {
      const parts = trimmed.split(/\s+/);
      if (parts.length < 4) {
        continue;
      }
      const origId = parseInt(parts[1], 10);
      const targId = parseInt(parts[2], 10);
      const rawType = parts[3];
      const from = idToIndex.get(origId);
      const to = idToIndex.get(targId);
      if (from === undefined || to === undefined || from === to) {
        continue;
      }
      bonds.push({
        from: Math.min(from, to),
        to: Math.max(from, to),
        order: parseMol2BondOrder(rawType),
        type: rawType
      });
    }
  }

  finalizeMolecule();

  const lastAtoms = frames.length > 0 ? frames[frames.length - 1].atoms : [];
  const nGhostAtoms = lastAtoms.filter((a) => a.isGhost).length;
  const lastEnergy = frames.length > 0 ? frames[frames.length - 1].energy : undefined;

  return {
    filePath,
    fileName: path.basename(filePath),
    fileType: 'mol2',
    status: 'structure',
    formula: computeFormula(lastAtoms),
    nAtoms: lastAtoms.length,
    nGhostAtoms,
    charge: inferredCharge,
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
    fileCharges: lastCharges.length > 0 ? lastCharges : undefined,
    frequencies: [],
    imaginaryCount: 0,
    excitedStates: [],
    errors: [],
    warnings: [],
    outline
  };
}
