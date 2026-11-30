import { ELEMENT_BY_SYMBOL, lookupElement } from '../data/elements';

// Standard biomolecular and solvent residue names where atom names like CA, CD, CE, HG, OW
// refer to C/H/O/N/S rather than metallic elements (Ca, Cd, Ce, Hg, etc.).
const BIOMOL_RESIDUES = new Set([
  'ALA', 'ARG', 'ASN', 'ASP', 'CYS', 'GLN', 'GLU', 'GLY', 'HIS', 'HID', 'HIE', 'HIP',
  'ILE', 'LEU', 'LYS', 'MET', 'PHE', 'PRO', 'SER', 'THR', 'TRP', 'TYR', 'VAL', 'SEC', 'PYL',
  'ASH', 'GLH', 'CYX', 'CYM', 'LYN', 'NME', 'ACE',
  'DA', 'DC', 'DG', 'DT', 'A', 'C', 'G', 'U', 'ADE', 'CYT', 'GUA', 'THY', 'URA',
  'HOH', 'WAT', 'SOL', 'TIP', 'TIP3', 'TIP4', 'SPC', 'SPCE', 'OPC',
  'POPC', 'POPE', 'DPPC', 'DMPC', 'DOPC', 'CHL1', 'CHOL'
]);

const EXACT_CASE_ELEMENTS = new Map<string, string>();
for (const info of ELEMENT_BY_SYMBOL.values()) {
  EXACT_CASE_ELEMENTS.set(info.symbol, info.symbol);
}

// Common AMBER / GAFF / GAFF2 lowercase atom types in .mol2 files
const GAFF_LOWERCASE_TYPES = new Set([
  'c', 'c1', 'c2', 'c3', 'ca', 'cb', 'cc', 'cd', 'ce', 'cf', 'cg', 'ch', 'cm', 'cn',
  'co', 'cp', 'cq', 'cr', 'cs', 'cu', 'cv', 'cx', 'cy', 'cz',
  'n', 'n1', 'n2', 'n3', 'n4', 'na', 'nb', 'nc', 'nd', 'ne', 'nf', 'nh', 'ni', 'no',
  'ns', 'nt', 'nu', 'nv', 'nx', 'ny', 'nz',
  'o', 'oh', 'os', 'ow', 'op', 'oq',
  's', 's2', 's4', 's6', 'sh', 'ss', 'sx', 'sy',
  'p', 'p2', 'p3', 'p4', 'p5', 'px', 'py',
  'h', 'h1', 'h2', 'h3', 'h4', 'h5', 'ha', 'hc', 'hn', 'ho', 'hp', 'hs', 'hw', 'hx',
  'f', 'cl', 'br', 'i'
]);

/**
 * Resolve element symbol from a MOL2 atom_type + atom_name pair.
 * Handles both SYBYL types (C.ar, O.co2, N.am, Ca, Cl, Fe) and
 * lowercase AMBER/GAFF/GAFF2 types (ca -> C, cd -> C, os -> O, nb -> N, cl -> Cl).
 */
export function resolveMol2Element(
  atomType: string,
  atomName?: string
): { element: string; isDummy: boolean } {
  const rawType = atomType.trim();
  const upperType = rawType.toUpperCase();
  if (upperType === 'DU' || upperType === 'LP' || upperType === 'ANY' || upperType === 'HEV') {
    return { element: rawType, isDummy: true };
  }

  // 1. Dotted SYBYL type like C.ar, N.pl3, O.co2, S.O2, H.spc, Li.1
  const dotIdx = rawType.indexOf('.');
  if (dotIdx > 0) {
    const prefix = rawType.slice(0, dotIdx);
    const exact = EXACT_CASE_ELEMENTS.get(prefix);
    if (exact) {
      return { element: exact, isDummy: false };
    }
    const ci = lookupElement(prefix);
    if (ci) {
      return { element: ci.symbol, isDummy: false };
    }
  }

  // 2. Exact-case element match (distinguishes SYBYL `Ca` = Calcium from GAFF `ca` = aromatic C)
  const exactMatch = EXACT_CASE_ELEMENTS.get(rawType);
  if (exactMatch) {
    return { element: exactMatch, isDummy: false };
  }

  // 3. Lowercase GAFF / AMBER organic atom types (e.g. ca, cd, ce, cs, os, nb, hn, cl, br)
  if (rawType === rawType.toLowerCase() && GAFF_LOWERCASE_TYPES.has(rawType)) {
    if (rawType === 'cl') return { element: 'Cl', isDummy: false };
    if (rawType === 'br') return { element: 'Br', isDummy: false };
    const first = rawType[0].toUpperCase();
    const el = lookupElement(first);
    if (el) {
      return { element: el.symbol, isDummy: false };
    }
  }

  // 4. General case-insensitive lookup on atomType prefix letters
  const typeLetters = rawType.replace(/[^A-Za-z]/g, '');
  if (typeLetters.length >= 1 && typeLetters.length <= 2) {
    const el = lookupElement(typeLetters);
    if (el) {
      return { element: el.symbol, isDummy: false };
    }
  }

  // 5. Fallback to atom name
  if (atomName) {
    return { element: inferElementFromAtomName(atomName), isDummy: false };
  }

  return { element: rawType || 'X', isDummy: false };
}

/**
 * Infer a chemical element symbol from an atom name and optional residue name
 * (used for PDB without cols 77-78, GRO files, and fallback parsing).
 * `rawPdbCol13to16` preserves PDB column alignment when available: in PDB,
 * single-letter elements are typically right-justified in cols 13-14 (leading space).
 */
export function inferElementFromAtomName(
  atomName: string,
  residueName?: string,
  rawPdbCol13to16?: string
): string {
  const resUpper = (residueName ?? '').trim().toUpperCase();
  const trimmed = atomName.trim();
  if (!trimmed) {
    return 'X';
  }

  // Check if residue itself is a monoatomic ion (e.g. NA, CL, MG, CA, ZN, FE, K, LI, CU, BR)
  if (resUpper && resUpper.length <= 4) {
    const resClean = resUpper.replace(/[+-0-9]/g, '');
    if (
      resClean.length >= 1 &&
      resClean.length <= 2 &&
      !BIOMOL_RESIDUES.has(resUpper) &&
      resClean === trimmed.replace(/[+-0-9]/g, '').toUpperCase()
    ) {
      const ionEl = lookupElement(resClean);
      if (ionEl) {
        return ionEl.symbol;
      }
    }
  }

  // In biomolecular / water residues, leading digit or first letter determines C/N/O/S/P/H
  // (e.g. CA = alpha carbon, CD1 = delta carbon, HG21 = gamma hydrogen, OW = water oxygen)
  if (BIOMOL_RESIDUES.has(resUpper)) {
    const withoutLeadingDigits = trimmed.replace(/^\d+/, '');
    const firstChar = withoutLeadingDigits[0]?.toUpperCase() ?? '';
    if (firstChar === 'H' || firstChar === 'D') return 'H';
    if (firstChar === 'C' || firstChar === 'N' || firstChar === 'O' || firstChar === 'S' || firstChar === 'P') {
      // Selenium in MSE (selenomethionine)
      if (withoutLeadingDigits.toUpperCase().startsWith('SE') && resUpper === 'MSE') {
        return 'Se';
      }
      return firstChar;
    }
  }

  // PDB alignment rule: leading space in cols 13-16 means 1-character element unless digits come first
  if (rawPdbCol13to16 && rawPdbCol13to16.length >= 2) {
    const c0 = rawPdbCol13to16[0];
    const c1 = rawPdbCol13to16[1];
    if (c0 === ' ' && /[A-Za-z]/.test(c1)) {
      const one = lookupElement(c1);
      if (one) {
        return one.symbol;
      }
    }
    if (/\d/.test(c0) && /[HhDd]/.test(c1)) {
      return 'H';
    }
    if (/[A-Za-z]/.test(c0) && /[A-Za-z]/.test(c1)) {
      const twoRaw = c0 + c1;
      // Only prefer 2-char if it's not a common organic atom label like CA/CB/CG/CD/CE/CZ/HA/HB/OW/HW
      const commonOrganicLabels = new Set([
        'CA', 'CB', 'CG', 'CD', 'CE', 'CZ', 'CH', 'C1', 'C2',
        'HA', 'HB', 'HG', 'HD', 'HE', 'HZ', 'HN', 'HO', 'HS', 'HW',
        'NA', 'NB', 'ND', 'NE', 'NH', 'NZ', 'OA', 'OB', 'OD', 'OE', 'OG', 'OH', 'OW', 'OS',
        'SD', 'SG', 'PA', 'PB', 'PG'
      ]);
      // Note: if twoRaw is exact-case like 'Ca', 'Na', 'Cl', 'Br', 'Fe', 'Zn', 'Cu', 'Mg', 'Si', 'Al', 'Pt', 'Pd', 'Au', 'Ag', 'Ni', 'Co', 'Mn', 'Ru', 'Rh', 'Ir'
      const exact2 = EXACT_CASE_ELEMENTS.get(twoRaw);
      if (exact2) {
        return exact2;
      }
      if (!commonOrganicLabels.has(twoRaw.toUpperCase())) {
        const el2 = lookupElement(twoRaw);
        if (el2) {
          return el2.symbol;
        }
      }
    }
  }

  // General atom name heuristics (e.g. C12, CL1, BR2, FE1, Na+, H1, 1HB, OW, HW1)
  const noLeadNum = trimmed.replace(/^\d+/, '');
  if (!noLeadNum) {
    return 'X';
  }
  const lettersOnly = noLeadNum.match(/^[A-Za-z]+/)?.[0] ?? '';
  if (!lettersOnly) {
    return 'X';
  }

  // Exact-case 2-letter element prefix (Cl1, Br2, Fe1, Ca2, Na1, Si1, Mg1, Zn1)
  if (lettersOnly.length >= 2) {
    const exact2 = EXACT_CASE_ELEMENTS.get(lettersOnly.slice(0, 2));
    if (exact2) {
      return exact2;
    }
  }

  // Common uppercase 2-letter halogens & metals in ligand atom names (CL1, BR1, FE1, ZN1, MG1, SI1, NA1)
  const upper = lettersOnly.toUpperCase();
  if (upper.length >= 2) {
    const two = upper.slice(0, 2);
    const unmistakableTwo = new Set([
      'CL', 'BR', 'SI', 'FE', 'ZN', 'MG', 'CU', 'MN', 'NI', 'CO', 'PT', 'PD',
      'AU', 'AG', 'RU', 'RH', 'IR', 'TI', 'CR', 'MO', 'LI', 'AL', 'SE', 'AS', 'SN', 'PB'
    ]);
    if (unmistakableTwo.has(two)) {
      return lookupElement(two)!.symbol;
    }
    // Exact 2-letter standalone atom name like "NA", "CA" when not in biomolecule residue
    if (upper.length === 2 && !BIOMOL_RESIDUES.has(resUpper)) {
      const twoEl = lookupElement(two);
      if (twoEl && (two === 'NA' || two === 'CA' || two === 'HG' || two === 'CD' || two === 'BA' || two === 'SR' || two === 'CS' || two === 'RB')) {
        // Distinguish water/generic labels (OW, HW) from metals
        return twoEl.symbol;
      }
    }
  }

  // Single-letter element (C, H, N, O, F, P, S, I, B, K, V, W, Y, U)
  const oneEl = lookupElement(lettersOnly[0]);
  if (oneEl) {
    return oneEl.symbol;
  }

  if (lettersOnly.length >= 2) {
    const twoEl = lookupElement(lettersOnly.slice(0, 2));
    if (twoEl) {
      return twoEl.symbol;
    }
  }

  return lettersOnly[0].toUpperCase();
}
