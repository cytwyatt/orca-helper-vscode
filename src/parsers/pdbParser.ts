import * as path from 'path';
import { computeFormula, lookupElement } from '../data/elements';
import { cellParamsToVectors } from './cellUtils';
import { inferElementFromAtomName } from './elementInference';
import { Atom, Bond, GeometryFrame, OutlineSection, ParsedOrcaData, UnitCell } from './types';

function parsePdbFormalCharge(raw: string): number | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  // Standard PDB format: "2+", "1-", "+2", "-1", "+", "-"
  const m1 = s.match(/^(\d)([+-])$/);
  if (m1) {
    const mag = parseInt(m1[1], 10);
    return m1[2] === '-' ? -mag : mag;
  }
  const m2 = s.match(/^([+-])(\d)$/);
  if (m2) {
    const mag = parseInt(m2[2], 10);
    return m2[1] === '-' ? -mag : mag;
  }
  if (s === '+') return 1;
  if (s === '-') return -1;
  return undefined;
}

export function parsePdbContent(content: string, filePath: string): ParsedOrcaData {
  const lines = content.split(/\r?\n/);
  const frames: GeometryFrame[] = [];
  const outline: OutlineSection[] = [];

  let title = '';
  let cell: UnitCell | undefined;

  let currentAtoms: Atom[] = [];
  let serialToIndex = new Map<number, number>();
  let seenAtomKeys = new Set<string>();
  let frameStartLine = 0;
  let currentModelNum: number | undefined;
  let hasModelTags = false;

  // Track directed CONECT multiplicities so double/triple bonds don't double-count symmetric entries
  const directedConect = new Map<string, number>();
  const serialMapsPerFrame: Map<number, number>[] = [];

  const finalizeFrame = () => {
    if (currentAtoms.length === 0) {
      return;
    }
    const idx = frames.length;
    const formula = computeFormula(currentAtoms);
    const label =
      currentModelNum !== undefined
        ? `Model ${currentModelNum} (${formula})`
        : title
          ? title.length > 48
            ? `${title.slice(0, 45)}...`
            : title
          : `Model ${idx + 1} (${formula})`;

    frames.push({
      index: idx,
      label,
      title: title || undefined,
      atoms: currentAtoms,
      cell,
      line: frameStartLine,
      comment: title || undefined
    });
    serialMapsPerFrame.push(serialToIndex);

    outline.push({
      label: currentModelNum !== undefined ? `MODEL ${currentModelNum}` : `Structure (${formula})`,
      detail: `${currentAtoms.length} atoms`,
      line: frameStartLine,
      category: 'coords'
    });

    currentAtoms = [];
    serialToIndex = new Map<number, number>();
    seenAtomKeys = new Set<string>();
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length < 4) {
      continue;
    }
    const rec = line.slice(0, 6).trim().toUpperCase();

    if (rec === 'TITLE' || rec === 'HEADER') {
      const text = line.slice(10).trim();
      if (text && !title) {
        title = text;
      }
      continue;
    }

    if (rec === 'CRYST1') {
      const a = parseFloat(line.slice(6, 15));
      const b = parseFloat(line.slice(15, 24));
      const c = parseFloat(line.slice(24, 33));
      const alpha = parseFloat(line.slice(33, 40));
      const beta = parseFloat(line.slice(40, 47));
      const gamma = parseFloat(line.slice(47, 54));
      const spaceGroup = line.slice(55, 66).trim() || undefined;
      if (
        Number.isFinite(a) &&
        Number.isFinite(b) &&
        Number.isFinite(c) &&
        a > 0 &&
        b > 0 &&
        c > 0
      ) {
        const al = Number.isFinite(alpha) && alpha > 0 ? alpha : 90;
        const be = Number.isFinite(beta) && beta > 0 ? beta : 90;
        const ga = Number.isFinite(gamma) && gamma > 0 ? gamma : 90;
        cell = {
          a,
          b,
          c,
          alpha: al,
          beta: be,
          gamma: ga,
          vectors: cellParamsToVectors(a, b, c, al, be, ga),
          spaceGroup
        };
        outline.push({
          label: 'CRYST1 Unit Cell',
          detail: `${a.toFixed(2)} × ${b.toFixed(2)} × ${c.toFixed(2)} Å`,
          line: i,
          category: 'header'
        });
      }
      continue;
    }

    if (rec === 'MODEL') {
      if (currentAtoms.length > 0) {
        finalizeFrame();
      }
      hasModelTags = true;
      frameStartLine = i;
      const mNum = parseInt(line.slice(6).trim(), 10);
      currentModelNum = Number.isFinite(mNum) ? mNum : frames.length + 1;
      continue;
    }

    if (rec === 'ENDMDL') {
      finalizeFrame();
      currentModelNum = undefined;
      continue;
    }

    if (rec === 'ATOM' || rec === 'HETATM') {
      if (currentAtoms.length === 0 && !hasModelTags) {
        frameStartLine = i;
      }

      const serial = parseInt(line.slice(6, 11).trim(), 10);
      const rawName = line.slice(12, 16);
      const atomName = rawName.trim();
      const altLoc = line.length > 16 ? line[16] : ' ';
      const resName = line.slice(17, 20).trim();
      const chainId = line.slice(21, 22).trim() || undefined;
      const resSeq = parseInt(line.slice(22, 26).trim(), 10);

      // Deduplicate alternate locations (keep primary blank / 'A' / first seen)
      if (altLoc !== ' ' && altLoc !== 'A' && altLoc !== '1') {
        const key = `${chainId ?? ''}:${Number.isFinite(resSeq) ? resSeq : ''}:${resName}:${atomName}`;
        if (seenAtomKeys.has(key)) {
          continue;
        }
      }
      if (atomName) {
        const key = `${chainId ?? ''}:${Number.isFinite(resSeq) ? resSeq : ''}:${resName}:${atomName}`;
        seenAtomKeys.add(key);
      }

      let x = parseFloat(line.slice(30, 38));
      let y = parseFloat(line.slice(38, 46));
      let z = parseFloat(line.slice(46, 54));

      // Fallback to whitespace parsing for non-fixed PDB lines
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        const nums = line.slice(26).match(/[+-]?\d+\.\d+/g);
        if (!nums || nums.length < 3) {
          continue;
        }
        x = parseFloat(nums[0]);
        y = parseFloat(nums[1]);
        z = parseFloat(nums[2]);
      }

      const elemRaw = line.length >= 78 ? line.slice(76, 78).trim() : '';
      const elemFromCol = elemRaw ? lookupElement(elemRaw)?.symbol : undefined;
      const element = elemFromCol ?? inferElementFromAtomName(atomName, resName, rawName);
      const formalCharge = line.length >= 79 ? parsePdbFormalCharge(line.slice(78, 80)) : undefined;

      const idx = currentAtoms.length;
      if (Number.isFinite(serial)) {
        serialToIndex.set(serial, idx);
      }

      currentAtoms.push({
        index: idx,
        element,
        x,
        y,
        z,
        atomName: atomName || undefined,
        residueName: resName || undefined,
        residueId: Number.isFinite(resSeq) ? resSeq : undefined,
        chainId,
        isHetatm: rec === 'HETATM' || undefined,
        formalCharge,
        line: i
      });
      continue;
    }

    if (rec === 'CONECT') {
      const serials: number[] = [];
      for (let col = 6; col < Math.min(line.length, 31); col += 5) {
        const tok = line.slice(col, col + 5).trim();
        if (tok) {
          const s = parseInt(tok, 10);
          if (Number.isFinite(s)) {
            serials.push(s);
          }
        }
      }
      if (serials.length < 2) {
        const parts = line.slice(6).trim().split(/\s+/);
        serials.length = 0;
        for (const p of parts) {
          const s = parseInt(p, 10);
          if (Number.isFinite(s)) serials.push(s);
        }
      }
      if (serials.length >= 2) {
        const src = serials[0];
        for (let k = 1; k < serials.length; k++) {
          const dst = serials[k];
          if (dst !== src) {
            const key = `${src}->${dst}`;
            directedConect.set(key, (directedConect.get(key) ?? 0) + 1);
          }
        }
      }
    }
  }

  finalizeFrame();

  // Attach CONECT bonds to every frame whose serials match
  if (directedConect.size > 0 && frames.length > 0) {
    // Collapse directed counts into undirected pairs taking max(count(u->v), count(v->u))
    const pairOrders = new Map<string, { s1: number; s2: number; order: number }>();
    for (const [k, cnt] of directedConect.entries()) {
      const [aStr, bStr] = k.split('->');
      const a = parseInt(aStr, 10);
      const b = parseInt(bStr, 10);
      const s1 = Math.min(a, b);
      const s2 = Math.max(a, b);
      const pKey = `${s1}-${s2}`;
      const existing = pairOrders.get(pKey);
      const order = Math.min(3, Math.max(1, cnt));
      if (!existing || order > existing.order) {
        pairOrders.set(pKey, { s1, s2, order });
      }
    }

    for (let f = 0; f < frames.length; f++) {
      const sMap = serialMapsPerFrame[f];
      const frameBonds: Bond[] = [];
      for (const { s1, s2, order } of pairOrders.values()) {
        const i1 = sMap.get(s1);
        const i2 = sMap.get(s2);
        if (i1 !== undefined && i2 !== undefined && i1 !== i2) {
          frameBonds.push({
            from: Math.min(i1, i2),
            to: Math.max(i1, i2),
            order,
            type: String(order)
          });
        }
      }
      if (frameBonds.length > 0) {
        frameBonds.sort((u, v) => (u.from !== v.from ? u.from - v.from : u.to - v.to));
        frames[f].bonds = frameBonds;
      }
    }
  }

  const lastAtoms = frames.length > 0 ? frames[frames.length - 1].atoms : [];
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
    fileType: 'pdb',
    status: 'structure',
    formula: computeFormula(lastAtoms),
    nAtoms: lastAtoms.length,
    nGhostAtoms: lastAtoms.filter((a) => a.isGhost).length,
    charge: totalFormalCharge,
    cell,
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
