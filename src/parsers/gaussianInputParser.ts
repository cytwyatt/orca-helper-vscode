import * as path from 'path';
import { computeFormula, lookupElement } from '../data/elements';
import { Atom, GeometryFrame, OutlineSection, ParsedOrcaData } from './types';

const GAUSSIAN_LINK0_RE =
  /^%(chk|oldchk|rwf|int|d2e|mem|nproc|nprocshared|nproclinda|lindaworkers|cpu|gpucpu|nosave|subst|kjob)\b/i;

const GAUSSIAN_ROUTE_RE = /^#[pPnNtT]?(?:\s+|$)/;

const COORD_NUM = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eEdD][+-]?\d+)?`;
const GAUSSIAN_ATOM_LINE_RE = new RegExp(
  String.raw`^([A-Za-z]{1,2}|\d+)(-Bq)?(?:\(([^)]*)\))?[\s,]+(?:(-?\d+)[\s,]+)?(${COORD_NUM})[\s,]+(${COORD_NUM})[\s,]+(${COORD_NUM})(?:[\s,]|$)`,
  'i'
);

export function isGaussianInputContent(content: string): boolean {
  const lines = content.split(/\r?\n/);
  const maxLines = Math.min(lines.length, 150);
  let score = 0;

  for (let i = 0; i < maxLines; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    // Reject obvious ORCA inputs
    if (/^\*\s*(xyz|xyzfile|int|gzmt)\s+/i.test(trimmed) || /^%(pal|maxcore|scf|geom|basis|tddft)\b/i.test(trimmed)) {
      return false;
    }
    if (GAUSSIAN_LINK0_RE.test(trimmed)) {
      score += 3;
      continue;
    }
    if (GAUSSIAN_ROUTE_RE.test(trimmed) && /[A-Za-z0-9/()]/.test(trimmed.slice(1))) {
      score += 3;
      continue;
    }
    if (/^--link1--$/i.test(trimmed)) {
      score += 3;
      continue;
    }
  }

  return score >= 3;
}

export function parseGaussianInput(content: string, filePath: string): ParsedOrcaData {
  const lines = content.split(/\r?\n/);
  const frames: GeometryFrame[] = [];
  const outline: OutlineSection[] = [];
  const routeKeywords: string[] = [];

  let lastCharge: number | undefined;
  let lastMult: number | undefined;

  // Split by --Link1-- into job sections preserving original 0-based line indices
  const jobStarts: number[] = [0];
  for (let i = 0; i < lines.length; i++) {
    if (/^--link1--$/i.test(lines[i].trim())) {
      jobStarts.push(i + 1);
    }
  }

  for (let j = 0; j < jobStarts.length; j++) {
    const start = jobStarts[j];
    const end = j + 1 < jobStarts.length ? jobStarts[j + 1] - 1 : lines.length;

    if (j > 0) {
      outline.push({
        label: `--Link1-- (Job ${j + 1})`,
        line: start - 1,
        category: 'job'
      });
    }

    let i = start;
    // Skip leading blank lines
    while (i < end && lines[i].trim() === '') {
      i++;
    }

    // 1. Link0 commands (%chk=..., %mem=..., %nprocshared=...)
    while (i < end && lines[i].trim().startsWith('%')) {
      const t = lines[i].trim();
      outline.push({
        label: t,
        line: i,
        category: 'block'
      });
      i++;
    }

    // 2. Route section (# ... until blank line)
    const routeLines: string[] = [];
    const routeStartLine = i;
    while (i < end && lines[i].trim() !== '') {
      const t = lines[i].trim();
      if (routeLines.length === 0 && !t.startsWith('#')) {
        break;
      }
      routeLines.push(t);
      i++;
    }

    if (routeLines.length > 0) {
      const fullRoute = routeLines.join(' ');
      const cleaned = fullRoute.replace(/^#[pPnNtT]?\s*/, '').trim();
      const tokens = cleaned.split(/\s+/).filter(Boolean);
      if (j === 0) {
        routeKeywords.push(...tokens);
      }
      outline.push({
        label: fullRoute.length > 56 ? fullRoute.slice(0, 53) + '...' : fullRoute,
        line: routeStartLine,
        category: 'header'
      });
    }

    // Skip blank line(s) after route
    while (i < end && lines[i].trim() === '') {
      i++;
    }

    // 3. Title section (non-blank lines until next blank line)
    const titleLines: string[] = [];
    while (i < end && lines[i].trim() !== '') {
      titleLines.push(lines[i].trim());
      i++;
    }
    const title = titleLines.join(' ');

    // Skip blank line(s) after title
    while (i < end && lines[i].trim() === '') {
      i++;
    }

    // 4. Charge & Multiplicity line
    if (i >= end) {
      continue;
    }
    const chgMultLine = i;
    const cmMatch = lines[i].trim().match(/^([+-]?\d+)[\s,]+(\d+)/);
    if (!cmMatch) {
      continue;
    }
    const charge = parseInt(cmMatch[1], 10);
    const mult = parseInt(cmMatch[2], 10);
    lastCharge = charge;
    lastMult = mult;
    i++;

    // 5. Coordinate lines until blank line
    const atoms: Atom[] = [];
    while (i < end && lines[i].trim() !== '') {
      const raw = lines[i].trim();
      const m = raw.match(GAUSSIAN_ATOM_LINE_RE);
      if (m) {
        const rawEl = m[1];
        const hasBqSuffix = Boolean(m[2]);
        const isBqToken = rawEl.toLowerCase() === 'bq';
        const isGhost = hasBqSuffix || isBqToken;
        const parenMeta = m[3] ?? '';
        const fragMatch = parenMeta.match(/fragment\s*=\s*(\d+)/i);
        const elInfo = isBqToken ? undefined : lookupElement(rawEl);
        const element = isBqToken ? 'Bq' : elInfo?.symbol ?? rawEl;

        const x = parseFloat(m[5].replace(/[dD]/, 'e'));
        const y = parseFloat(m[6].replace(/[dD]/, 'e'));
        const z = parseFloat(m[7].replace(/[dD]/, 'e'));
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
          atoms.push({
            index: atoms.length,
            element,
            x,
            y,
            z,
            isGhost: isGhost || undefined,
            fragment: fragMatch ? parseInt(fragMatch[1], 10) : undefined,
            line: i
          });
        }
      }
      i++;
    }

    if (atoms.length > 0) {
      const formula = computeFormula(atoms);
      frames.push({
        index: frames.length,
        label:
          j === 0
            ? title
              ? `${title} (${formula})`
              : `Gaussian Input (${formula})`
            : `Job ${j + 1} (${formula})`,
        title: title || undefined,
        atoms,
        line: chgMultLine,
        comment: `Charge ${charge}, Mult ${mult}`
      });

      outline.push({
        label: `Geometry (Charge ${charge}, Mult ${mult})`,
        detail: `${formula} (${atoms.length} atoms)`,
        line: chgMultLine,
        category: 'coords'
      });
    }
  }

  const lastAtoms = frames.length > 0 ? frames[frames.length - 1].atoms : [];

  return {
    filePath,
    fileName: path.basename(filePath),
    fileType: 'gaussian-input',
    status: 'input',
    formula: computeFormula(lastAtoms),
    nAtoms: lastAtoms.length,
    nGhostAtoms: lastAtoms.filter((a) => a.isGhost).length,
    charge: lastCharge,
    multiplicity: lastMult,
    simpleInputKeywords: routeKeywords.length > 0 ? routeKeywords : undefined,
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
