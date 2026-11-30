import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as esbuild from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const fixturesDir = path.join(root, 'test-fixtures');
const outFile = path.join(root, 'dist', 'parsers-test-bundle.cjs');
const relatedOutFile = path.join(root, 'dist', 'related-test-bundle.cjs');

// Bundle parsers and pure utilities for direct Node test execution
await esbuild.build({
  entryPoints: [path.join(root, 'src', 'parsers', 'index.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  outfile: outFile
});
await esbuild.build({
  entryPoints: [path.join(root, 'src', 'utils', 'relatedFiles.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  outfile: relatedOutFile
});

const parsers = await import(outFile);
const related = await import(relatedOutFile);

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  PASS  ${name}`);
    passed++;
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.message}`);
    failed++;
  }
}

console.log('\n=== Testing ORCA 6 Helper Parsers ===\n');

test('Parse h2.inp (simple input + inline * xyz)', () => {
  const fp = path.join(fixturesDir, 'h2.inp');
  const res = parsers.parseOrcaInput(fs.readFileSync(fp, 'utf8'), fp);
  assert.equal(res.diagnostics.length, 0, `Unexpected diagnostics: ${JSON.stringify(res.diagnostics)}`);
  assert.equal(res.data.formula, 'H2');
  assert.equal(res.data.nAtoms, 2);
  assert.equal(res.data.charge, 0);
  assert.equal(res.data.multiplicity, 1);
  assert.equal(res.data.frames.length, 1);
});

test('Parse water_ghost.inp (ghost atoms ":" + %scf + %pal inline)', () => {
  const fp = path.join(fixturesDir, 'water_ghost.inp');
  const res = parsers.parseOrcaInput(fs.readFileSync(fp, 'utf8'), fp);
  assert.equal(
    res.diagnostics.filter((d) => d.severity === 'error').length,
    0,
    `Unexpected errors: ${JSON.stringify(res.diagnostics)}`
  );
  assert.equal(res.data.nAtoms, 6);
  assert.equal(res.data.nGhostAtoms, 3);
  assert.equal(res.data.formula, 'H2O (+3 ghost)');
});

test('Parse hi_mp2_ecp.inp (MP2 + %basis NewGTO/NewECP)', () => {
  const fp = path.join(fixturesDir, 'hi_mp2_ecp.inp');
  const res = parsers.parseOrcaInput(fs.readFileSync(fp, 'utf8'), fp);
  assert.equal(
    res.diagnostics.filter((d) => d.severity === 'error').length,
    0,
    `Unexpected errors: ${JSON.stringify(res.diagnostics)}`
  );
  assert.equal(res.data.nAtoms, 2);
  assert.ok(res.data.simpleInputKeywords.includes('MP2'));
  assert.ok(res.data.simpleInputKeywords.includes('NumFreq'));
});

test('Parse water_opt_freq.out (ORCA 6.1.1 DFT Opt + Freq + Normal Modes + IR + Thermo)', () => {
  const fp = path.join(fixturesDir, 'water_opt_freq.out');
  const data = parsers.parseOrcaOutput(fs.readFileSync(fp, 'utf8'), fp);
  assert.equal(data.orcaVersion, '6.1.1');
  assert.equal(data.status, 'converged');
  assert.equal(data.optConverged, true);
  assert.equal(data.formula, 'H2O');
  assert.equal(data.nAtoms, 3);
  assert.equal(data.optCycles.length, 3);
  assert.ok(data.frames.length >= 4, `Frames: ${data.frames.length}`);
  assert.ok(Math.abs(data.finalEnergyEh - -76.438912345678) < 1e-6, `Final E: ${data.finalEnergyEh}`);
  assert.ok(data.scfSteps.length >= 3, 'Expected SCF steps');
  assert.equal(data.orbitals.length, 7);
  assert.ok(data.homoEv !== undefined && data.lumoEv !== undefined && data.homoLumoGapEv > 9.0);
  assert.equal(data.mullikenCharges.length, 3);
  assert.equal(data.loewdinCharges.length, 3);
  assert.equal(data.hirshfeldCharges.length, 3);
  assert.ok(data.dipole && Math.abs(data.dipole.magnitudeDebye - 1.868) < 0.01);
  assert.equal(data.frequencies.length, 9);
  assert.equal(data.imaginaryCount, 0);
  const mode6 = data.frequencies.find((m) => m.mode === 6);
  assert.ok(mode6 && Math.abs(mode6.frequency - 1625.4) < 0.1);
  assert.ok(mode6.irIntensity !== undefined && Math.abs(mode6.irIntensity - 73.42) < 0.1);
  assert.ok(
    mode6.displacements && mode6.displacements.length === 3,
    'Expected 3 atomic displacements on mode 6'
  );
  assert.ok(data.thermo && Math.abs(data.thermo.finalGibbsEh - -76.435226) < 1e-5);
  assert.ok(data.thermo && Math.abs(data.thermo.zpeEh - 0.021345) < 1e-5);
  assert.ok(data.outline.length >= 5, `Expected rich outline, got ${data.outline.length}`);
  assert.ok(data.runtime && data.runtime.includes('4 seconds'));
});

test('Parse hi_ghost_ecp.out (ORCA 6.1.1 SP with ghost atoms & ECP detection via A.U. table)', () => {
  const fp = path.join(fixturesDir, 'hi_ghost_ecp.out');
  const data = parsers.parseOrcaOutput(fs.readFileSync(fp, 'utf8'), fp);
  assert.equal(data.orcaVersion, '6.1.1');
  assert.equal(data.status, 'normal');
  assert.equal(data.nAtoms, 5);
  assert.equal(data.nGhostAtoms, 3);
  assert.equal(data.frames[0].atoms[0].element, 'I');
  assert.equal(data.frames[0].atoms[0].hasEcp, true);
  assert.equal(data.frames[0].atoms[2].isGhost, true);
  assert.equal(data.frames[0].atoms[4].isGhost, true);
  assert.ok(Math.abs(data.finalEnergyEh - -298.4123456789) < 1e-6);
});

test('Parse hi_mp2_opt.out (ORCA 6.1.1 MP2 Opt + NumFreq)', () => {
  const fp = path.join(fixturesDir, 'hi_mp2_opt.out');
  const data = parsers.parseOrcaOutput(fs.readFileSync(fp, 'utf8'), fp);
  assert.equal(data.orcaVersion, '6.1.1');
  assert.equal(data.status, 'converged');
  assert.equal(data.nAtoms, 2);
  assert.ok(data.mp2EnergyEh !== undefined && Math.abs(data.mp2EnergyEh - -295.432890123) < 1e-6);
  assert.equal(data.optCycles.length, 2);
  assert.equal(data.frequencies.length, 6);
});

test('Parse water_opt_trj.xyz (ORCA 6 multi-frame trajectory + energy extraction)', () => {
  const fp = path.join(fixturesDir, 'water_opt_trj.xyz');
  const data = parsers.parseXyzContent(fs.readFileSync(fp, 'utf8'), fp);
  assert.equal(data.frames.length, 3);
  assert.equal(data.nAtoms, 3);
  assert.ok(data.frames[0].energy !== undefined && Math.abs(data.frames[0].energy - -76.43812) < 1e-5);
  assert.equal(data.optCycles.length, data.frames.length);
});

test('Parse scan_h2o.xyz (multi-frame radial scan XYZ)', () => {
  const fp = path.join(fixturesDir, 'scan_h2o.xyz');
  const data = parsers.parseXyzContent(fs.readFileSync(fp, 'utf8'), fp);
  assert.equal(data.frames.length, 4);
  assert.equal(data.nAtoms, 3);
  assert.ok(data.frames[0].comment.includes('O-H stretch scan 0.85 A'));
});

test('Parse water_opt.hess (Hessian geometry + frequencies + normal modes + IR)', () => {
  const fp = path.join(fixturesDir, 'water_opt.hess');
  const data = parsers.parseHessContent(fs.readFileSync(fp, 'utf8'), fp);
  assert.equal(data.nAtoms, 3);
  assert.equal(data.frequencies.length, 9);
  const mode6 = data.frequencies.find((m) => m.mode === 6);
  assert.ok(mode6 && Math.abs(mode6.frequency - 1625.4) < 0.2);
  assert.ok(mode6.displacements && mode6.displacements.length === 3);
  assert.ok(mode6.irIntensity !== undefined && Math.abs(mode6.irIntensity - 73.42) < 0.1);
  // Verify Bohr->Angstrom conversion (~O-H bond ~0.958 A, not ~1.81 Bohr)
  const o0 = data.frames[0].atoms[0];
  const h1 = data.frames[0].atoms[1];
  const d = Math.hypot(o0.x - h1.x, o0.y - h1.y, o0.z - h1.z);
  assert.ok(d > 0.9 && d < 1.05, `Expected O-H bond ~0.96 A, got ${d}`);
});

test('Parse water_opt.engrad (Bohr->Angstrom + gradient vectors)', () => {
  const fp = path.join(fixturesDir, 'water_opt.engrad');
  const data = parsers.parseEngradContent(fs.readFileSync(fp, 'utf8'), fp);
  assert.equal(data.nAtoms, 3);
  assert.ok(Math.abs(data.finalEnergyEh - -76.438912345678) < 1e-6);
  assert.ok(data.frames[0].atoms[0].gz !== undefined && Math.abs(data.frames[0].atoms[0].gz - -0.0000042) < 1e-9);
  const o0 = data.frames[0].atoms[0];
  const h1 = data.frames[0].atoms[1];
  const d = Math.hypot(o0.x - h1.x, o0.y - h1.y, o0.z - h1.z);
  assert.ok(d > 0.9 && d < 1.05, `Expected O-H bond ~0.96 A, got ${d}`);
});

test('Diagnostics catch spin parity mismatch, unclosed %block, deprecated Grid5, and short contacts', () => {
  const badInp = `
! B3LYP Grid5 def2-SVP Opt
%scf
  MaxIter 200
* xyz 0 2
H 0.0 0.0 0.0
H 0.0 0.0 0.1
*
`;
  const res = parsers.parseOrcaInput(badInp, '/tmp/bad.inp');
  const codes = new Set(res.diagnostics.map((d) => d.code));
  assert.ok(codes.has('deprecated-orca6-keyword'), 'Should warn on Grid5');
  assert.ok(codes.has('unclosed-block'), 'Should error on unclosed %scf');
  assert.ok(codes.has('spin-parity-mismatch'), 'Should error on H2 charge 0 mult 2');
  assert.ok(codes.has('short-contact'), 'Should warn on 0.1 A H-H distance');
});

test('Parse synthetic ORCA 6 TD-DFT absorption spectrum + imaginary frequency', () => {
  const mockOut = `
                         Program Version 6.1.1  -  RELEASE   -
---------------------------------
CARTESIAN COORDINATES (ANGSTROEM)
---------------------------------
  O   0.000000   0.000000   0.000000
  H   0.757000   0.586000   0.000000
  H  -0.757000   0.586000   0.000000

-----------------------
VIBRATIONAL FREQUENCIES
-----------------------
     0:       0.00 cm**-1
     6:    -142.55 cm**-1 ***imaginary mode***
     7:    1625.10 cm**-1

------------------------------------------------------------------------------------------
         ABSORPTION SPECTRUM VIA TRANSITION ELECTRIC DIPOLE MOMENTS
------------------------------------------------------------------------------------------
     Transition      Energy     Energy  Wavelength fosc(D2)      D2        DX        DY        DZ
                      (eV)      (cm-1)    (nm)                 (au**2)    (au)      (au)      (au)
------------------------------------------------------------------------------------------
  0-1A  ->  1-1A    7.2145    58188.9    171.9   0.0523100   0.29580   0.00000   0.54387   0.00000
  0-1A  ->  2-1A    9.1230    73581.9    135.9   0.1452000   0.64910   0.80567   0.00000   0.00000

                             ****ORCA TERMINATED NORMALLY****
`;
  const data = parsers.parseOrcaOutput(mockOut, '/tmp/tddft.out');
  assert.equal(data.imaginaryCount, 1);
  assert.equal(data.excitedStates.length, 2);
  assert.equal(data.excitedStates[0].transition, '0-1A -> 1-1A');
  assert.ok(Math.abs(data.excitedStates[0].wavelengthNm - 171.9) < 0.01);
  assert.ok(Math.abs(data.excitedStates[1].fosc - 0.1452) < 1e-4);
});

test('Auto-detect distinguishes ORCA .inp from Packmol .inp and Abaqus .inp', () => {
  const packmolInp = `
# Packmol input file
tolerance 2.0
filetype pdb
output mixture.pdb

structure water.pdb
  number 500
  inside box 0. 0. 0. 40. 40. 40.
end structure
`;
  const abaqusInp = `
*HEADING
Cantilever beam
*NODE
1, 0.0, 0.0, 0.0
`;
  const orcaInp = `
%pal nprocs 8 end
! B3LYP D3BJ def2-TZVP Opt Freq
* xyz 0 1
H 0.0 0.0 0.0
H 0.0 0.0 0.74
*
`;
  assert.equal(parsers.isOrcaInputContent(packmolInp), false);
  assert.equal(parsers.isOrcaInputContent(abaqusInp), false);
  assert.equal(parsers.isOrcaInputContent(orcaInp), true);
  assert.equal(parsers.parseAnyOrcaFile(packmolInp, '/tmp/packmol.inp'), undefined);
  assert.ok(parsers.parseAnyOrcaFile(orcaInp, '/tmp/orca.inp') !== undefined);
});

test('Parse .allxyz (with ">" frame separators) and .trj trajectories', () => {
  const allxyz = `2
-1.172000
H 0.0 0.0 0.0
H 0.0 0.0 .74
>
2
-1.168500
H 0.0 0.0 0.0
H 0.0 0.0 .84
`;
  const parsedAll = parsers.parseAnyOrcaFile(allxyz, '/tmp/scan.allxyz');
  assert.ok(parsedAll, 'Expected .allxyz to parse');
  assert.equal(parsedAll.frames.length, 2);
  assert.ok(Math.abs(parsedAll.frames[0].energy - -1.172) < 1e-6);
  assert.ok(Math.abs(parsedAll.frames[1].atoms[1].z - 0.84) < 1e-6);

  const parsedTrj = parsers.parseAnyOrcaFile(allxyz, '/tmp/md.trj');
  assert.ok(parsedTrj, 'Expected .trj to parse');
  assert.equal(parsedTrj.frames.length, 2);
});

test('Discover sibling trajectory/hessian files and enrich .out frequencies from sibling .hess', () => {
  const trjPath = path.join(fixturesDir, 'water_opt_trj.xyz');
  const siblings = related.findRelatedOrcaFiles(trjPath);
  const names = siblings.map((s) => s.fileName);
  assert.ok(names.includes('water_opt.hess'), `Expected water_opt.hess in ${names}`);
  assert.ok(names.includes('water_opt.engrad'), `Expected water_opt.engrad in ${names}`);

  // Build an .out missing NORMAL MODES sitting next to water_opt.hess
  const fakeOutPath = path.join(fixturesDir, 'water_opt.out');
  const minimalOut = `
                         Program Version 6.1.1  -  RELEASE   -
---------------------------------
CARTESIAN COORDINATES (ANGSTROEM)
---------------------------------
  O   0.000000   0.000000   0.117300
  H   0.000000   0.757000  -0.469200
  H   0.000000  -0.757000  -0.469200
-----------------------
VIBRATIONAL FREQUENCIES
-----------------------
     0:       0.00 cm**-1
     6:    1625.40 cm**-1

                             ****ORCA TERMINATED NORMALLY****
`;
  const parsedOut = parsers.parseOrcaOutput(minimalOut, fakeOutPath);
  assert.equal(parsedOut.frequencies.find((m) => m.mode === 6).displacements, undefined);
  const enriched = related.enrichParsedWithSiblingHess(parsedOut);
  const enrichedMode6 = enriched.frequencies.find((m) => m.mode === 6);
  assert.ok(
    enrichedMode6.displacements && enrichedMode6.displacements.length === 3,
    'Expected displacements merged from sibling water_opt.hess'
  );
  assert.ok(Math.abs(enrichedMode6.irIntensity - 73.42) < 0.1);
});

test('Parse Tripos MOL2 (SYBYL types, bonds, partial charges, multi-molecule & GAFF types)', () => {
  const sybylMol2 = `@<TRIPOS>MOLECULE
acetate_anion
 7 6 1 0 0
SMALL
USER_CHARGES
E = -228.512345

@<TRIPOS>ATOM
      1 C1          0.0000    0.0000    0.0000 C.2       1 ACE    0.7200
      2 O1          1.2500    0.0000    0.0000 O.co2     1 ACE   -0.7600
      3 O2         -0.6250    1.0825    0.0000 O.co2     1 ACE   -0.7600
      4 C2         -0.7500   -1.3000    0.0000 C.3       1 ACE   -0.2900
      5 H1         -0.0500   -2.1400    0.0000 H         1 ACE    0.0300
      6 H2         -1.3800   -1.3600    0.8900 H         1 ACE    0.0300
      7 H3         -1.3800   -1.3600   -0.8900 H         1 ACE    0.0300
@<TRIPOS>BOND
     1     1     2 ar
     2     1     3 ar
     3     1     4 1
     4     4     5 1
     5     4     6 1
     6     4     7 1
`;
  const parsed = parsers.parseAnyOrcaFile(sybylMol2, '/tmp/acetate.mol2');
  assert.ok(parsed, 'Expected .mol2 to parse');
  assert.equal(parsed.fileType, 'mol2');
  assert.equal(parsed.formula, 'C2H3O2');
  assert.equal(parsed.nAtoms, 7);
  assert.equal(parsed.charge, -1);
  assert.equal(parsed.frames.length, 1);
  assert.equal(parsed.frames[0].bonds.length, 6);
  assert.equal(parsed.frames[0].bonds[0].order, 1.5);
  assert.equal(parsed.fileCharges.length, 7);
  assert.ok(Math.abs(parsed.finalEnergyEh - -228.512345) < 1e-6);

  // GAFF lowercase types (ca=C not Ca, os=O not Os, cl=Cl) vs SYBYL Ca=Calcium
  const gaffMol2 = `@<TRIPOS>MOLECULE
gaff_test
 4 2 1 0 0
SMALL
NO_CHARGES
@<TRIPOS>ATOM
      1 C1  0.0 0.0 0.0 ca 1 LIG 0.0
      2 O1  1.4 0.0 0.0 os 1 LIG 0.0
      3 CL1 2.8 0.0 0.0 cl 1 LIG 0.0
      4 CA1 5.0 0.0 0.0 Ca 2 ION 2.0
@<TRIPOS>BOND
     1 1 2 1
     2 2 3 1
`;
  const gaffParsed = parsers.parseMol2Content(gaffMol2, '/tmp/gaff.mol2');
  assert.deepEqual(
    gaffParsed.frames[0].atoms.map((a) => a.element),
    ['C', 'O', 'Cl', 'Ca']
  );
});

test('Parse PDB (ATOM/HETATM, CRYST1, multi-MODEL, CONECT double bond, element inference)', () => {
  const pdb = `TITLE     FORMALDEHYDE AND ALPHA CARBON TEST
CRYST1   10.000   12.000   15.000  90.00  90.00  90.00 P 1           1
MODEL        1
HETATM    1  C1  FOR A   1       0.000   0.000   0.000  1.00  0.00           C
HETATM    2  O1  FOR A   1       1.210   0.000   0.000  1.00  0.00           O
HETATM    3  H1  FOR A   1      -0.540   0.930   0.000  1.00  0.00           H
HETATM    4  H2  FOR A   1      -0.540  -0.930   0.000  1.00  0.00           H
ATOM      5  CA  ALA A   2       5.000   0.000   0.000  1.00  0.00
ENDMDL
MODEL        2
HETATM    1  C1  FOR A   1       0.000   0.000   0.050  1.00  0.00           C
HETATM    2  O1  FOR A   1       1.220   0.000   0.050  1.00  0.00           O
HETATM    3  H1  FOR A   1      -0.540   0.930   0.050  1.00  0.00           H
HETATM    4  H2  FOR A   1      -0.540  -0.930   0.050  1.00  0.00           H
ATOM      5  CA  ALA A   2       5.000   0.000   0.050  1.00  0.00
ENDMDL
CONECT    1    2    2    3    4
CONECT    2    1    1
CONECT    3    1
CONECT    4    1
END
`;
  const parsed = parsers.parseAnyOrcaFile(pdb, '/tmp/test.pdb');
  assert.ok(parsed);
  assert.equal(parsed.fileType, 'pdb');
  assert.equal(parsed.frames.length, 2);
  assert.equal(parsed.frames[0].atoms[4].element, 'C', 'CA in ALA must be Carbon, not Calcium');
  assert.ok(parsed.cell && Math.abs(parsed.cell.a - 10.0) < 1e-4);
  const coBond = parsed.frames[0].bonds.find((b) => b.from === 0 && b.to === 1);
  assert.ok(coBond && coBond.order === 2, `Expected C=O bond order 2, got ${JSON.stringify(coBond)}`);
});

test('Parse SDF V2000 (multi-record, M CHG, SD energy) and V3000 MOL', () => {
  const sdf = `hydroxide
  ORCA6Hlp          3D

  2  1  0  0  0  0  0  0  0  0999 V2000
    0.0000    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0
    0.9600    0.0000    0.0000 H   0  0  0  0  0  0  0  0  0  0  0  0
  1  2  1  0  0  0  0
M  CHG  1   1  -1
M  END
> <ENERGY>
-75.812345

$$$$
water
  ORCA6Hlp          3D

  3  2  0  0  0  0  0  0  0  0999 V2000
    0.0000    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0
    0.7570    0.5860    0.0000 H   0  0  0  0  0  0  0  0  0  0  0  0
   -0.7570    0.5860    0.0000 H   0  0  0  0  0  0  0  0  0  0  0  0
  1  2  1  0  0  0  0
  1  3  1  0  0  0  0
M  END
$$$$
`;
  const parsed = parsers.parseAnyOrcaFile(sdf, '/tmp/mols.sdf');
  assert.ok(parsed);
  assert.equal(parsed.frames.length, 2);
  assert.equal(parsed.frames[0].atoms[0].formalCharge, -1);
  assert.ok(Math.abs(parsed.frames[0].energy - -75.812345) < 1e-6);
  assert.equal(parsed.frames[1].bonds.length, 2);

  const v3000 = `v3000_ammonium
  ORCA6Hlp          3D

  0  0  0     0  0            999 V3000
M  V30 BEGIN CTAB
M  V30 COUNTS 5 4 0 0 0
M  V30 BEGIN ATOM
M  V30 1 N 0.0 0.0 0.0 0 CHG=1
M  V30 2 H 0.6 0.6 0.6 0
M  V30 3 H -0.6 -0.6 0.6 0
M  V30 4 H -0.6 0.6 -0.6 0
M  V30 5 H 0.6 -0.6 -0.6 0
M  V30 END ATOM
M  V30 BEGIN BOND
M  V30 1 1 1 2
M  V30 2 1 1 3
M  V30 3 1 1 4
M  V30 4 1 1 5
M  V30 END BOND
M  V30 END CTAB
M  END
`;
  const parsedV3 = parsers.parseAnyOrcaFile(v3000, '/tmp/nh4.mol');
  assert.ok(parsedV3);
  assert.equal(parsedV3.formula, 'H4N');
  assert.equal(parsedV3.charge, 1);
  assert.equal(parsedV3.frames[0].bonds.length, 4);
});

test('Parse GROMACS .gro (nm -> Angstrom conversion + box vectors + multi-frame)', () => {
  const gro = `Water box t= 0.000
    3
    1SOL     OW    1   0.100   0.100   0.100
    1SOL    HW1    2   0.176   0.159   0.100
    1SOL    HW2    3   0.024   0.159   0.100
   2.00000   2.00000   2.00000
Water box t= 1.000
    3
    1SOL     OW    1   0.110   0.100   0.100
    1SOL    HW1    2   0.186   0.159   0.100
    1SOL    HW2    3   0.034   0.159   0.100
   2.00000   2.00000   2.00000
`;
  const parsed = parsers.parseAnyOrcaFile(gro, '/tmp/water.gro');
  assert.ok(parsed);
  assert.equal(parsed.fileType, 'gro');
  assert.equal(parsed.frames.length, 2);
  assert.equal(parsed.formula, 'H2O');
  const o0 = parsed.frames[0].atoms[0];
  const h1 = parsed.frames[0].atoms[1];
  const d = Math.hypot(o0.x - h1.x, o0.y - h1.y, o0.z - h1.z);
  assert.ok(d > 0.9 && d < 1.05, `Expected O-H ~0.96 A after nm->A, got ${d}`);
  assert.ok(parsed.cell && Math.abs(parsed.cell.a - 20.0) < 1e-4);
});

test('Parse Gaussian .gjf / .com (Link0, route, freeze flag, Bq ghost, --Link1--)', () => {
  const gjf = `%nprocshared=8
%mem=16GB
%chk=water.chk
#p B3LYP/def2TZVP EmpiricalDispersion=GD3BJ Opt Freq

Water molecule

0 1
 O     0   0.000000   0.000000   0.117300
 H     0   0.000000   0.757000  -0.469200
 H    -1   0.000000  -0.757000  -0.469200
 O-Bq      2.000000   0.000000   0.000000

--Link1--
%chk=water.chk
#p wB97XD/def2TZVPP SP

Second job

0 1
 O   0.000000   0.000000   0.117300
 H   0.000000   0.757000  -0.469200
 H   0.000000  -0.757000  -0.469200

`;
  assert.equal(parsers.isGaussianInputContent(gjf), true);
  assert.equal(parsers.isGaussianInputContent('echo hello world\n'), false);
  const parsed = parsers.parseAnyOrcaFile(gjf, '/tmp/water.com');
  assert.ok(parsed);
  assert.equal(parsed.fileType, 'gaussian-input');
  assert.equal(parsed.frames.length, 2);
  assert.equal(parsed.frames[0].atoms[3].isGhost, true);
  assert.equal(parsed.charge, 0);
  assert.equal(parsed.multiplicity, 1);
  assert.ok(parsed.simpleInputKeywords.includes('B3LYP/def2TZVP'));
});

test('Parse CIF (fractional -> Cartesian + oxidation stripping) and VASP POSCAR', () => {
  const cif = `data_nacl
_cell_length_a    5.6400(2)
_cell_length_b    5.6400
_cell_length_c    5.6400
_cell_angle_alpha 90.0
_cell_angle_beta  90.0
_cell_angle_gamma 90.0
_symmetry_space_group_name_H-M 'P 1'
loop_
_atom_site_label
_atom_site_type_symbol
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
Na1 Na1+ 0.00000 0.00000 0.00000
Cl1 Cl1- 0.50000 0.00000 0.00000
`;
  const parsedCif = parsers.parseAnyOrcaFile(cif, '/tmp/nacl.cif');
  assert.ok(parsedCif);
  assert.equal(parsedCif.fileType, 'cif');
  assert.equal(parsedCif.formula, 'ClNa');
  assert.ok(Math.abs(parsedCif.frames[0].atoms[1].x - 2.82) < 1e-4);

  const poscar = `H2 in box
1.0
  10.0  0.0  0.0
   0.0 10.0  0.0
   0.0  0.0 10.0
H
2
Direct
  0.000  0.000  0.000
  0.074  0.000  0.000
`;
  const parsedPoscar = parsers.parseAnyOrcaFile(poscar, '/tmp/POSCAR');
  assert.ok(parsedPoscar);
  assert.equal(parsedPoscar.fileType, 'vasp');
  assert.equal(parsedPoscar.formula, 'H2');
  assert.ok(Math.abs(parsedPoscar.frames[0].atoms[1].x - 0.74) < 1e-6);
});

test('Cross-format conversions & round-trips (MOL2 <-> ORCA .inp <-> GJF <-> PDB <-> SDF <-> GRO <-> CIF <-> VASP)', () => {
  // 1. Convert ORCA water_opt_freq.out -> MOL2 (embeds partial charges + perceives 2 O-H bonds)
  const outPath = path.join(fixturesDir, 'water_opt_freq.out');
  const outData = parsers.parseOrcaOutput(fs.readFileSync(outPath, 'utf8'), outPath);
  const toMol2 = parsers.convertParsedData(outData, { targetFormat: 'mol2' });
  const reparsedMol2 = parsers.parseMol2Content(toMol2.content, '/tmp/water_opt_freq.mol2');
  assert.equal(reparsedMol2.formula, 'H2O');
  assert.equal(reparsedMol2.frames[0].bonds.length, 2, 'Should perceive 2 O-H bonds in water');
  assert.equal(reparsedMol2.fileCharges.length, 3, 'Should embed ORCA partial charges into MOL2');

  // Verify suggested output path stays in the exact same folder as the input file
  const suggestedInp = parsers.getSuggestedOutputPath('/work/proj/ligand.mol2', 'orca-inp');
  assert.equal(suggestedInp, path.join('/work/proj', 'ligand.inp'));
  const suggestedSameExt = parsers.getSuggestedOutputPath('/work/proj/ligand.mol2', 'mol2');
  assert.equal(suggestedSameExt, path.join('/work/proj', 'ligand_converted.mol2'));
  const suggestedPoscar = parsers.getSuggestedOutputPath('/work/proj/POSCAR', 'xyz');
  assert.equal(suggestedPoscar, path.join('/work/proj', 'POSCAR.xyz'));

  // 2. MOL2 -> ORCA .inp (valid ORCA syntax with 0 diagnostics)
  const toOrca = parsers.convertParsedData(reparsedMol2, {
    targetFormat: 'orca-inp',
    orcaPreset: 'opt-freq-r2scan3c'
  });
  const reparsedInp = parsers.parseOrcaInput(toOrca.content, '/tmp/water.inp');
  assert.equal(
    reparsedInp.diagnostics.filter((d) => d.severity === 'error').length,
    0,
    `Unexpected ORCA diagnostics: ${JSON.stringify(reparsedInp.diagnostics)}`
  );
  assert.equal(reparsedInp.data.formula, 'H2O');
  assert.equal(reparsedInp.data.charge, 0);
  assert.equal(reparsedInp.data.multiplicity, 1);

  // 3. ORCA .inp -> Gaussian .gjf -> PDB -> SDF -> GRO -> CIF -> VASP -> XYZ round-trip
  const formats = ['gjf', 'pdb', 'sdf', 'gro', 'cif', 'vasp', 'xyz'];
  const refA = reparsedInp.data.frames[0].atoms;
  const refOH = Math.hypot(refA[0].x - refA[1].x, refA[0].y - refA[1].y, refA[0].z - refA[1].z);

  let current = reparsedInp.data;
  for (const fmt of formats) {
    const spec = parsers.getConvertFormatSpec(fmt);
    const conv = parsers.convertParsedData(current, { targetFormat: fmt });
    const reparsed = parsers.parseAnyOrcaFile(conv.content, `/tmp/roundtrip${spec.ext}`);
    assert.ok(reparsed, `Failed to re-parse converted format ${fmt}`);
    assert.equal(reparsed.formula, 'H2O', `Formula mismatch after converting to ${fmt}`);
    assert.equal(reparsed.nAtoms, 3, `Atom count mismatch after converting to ${fmt}`);
    const atoms = reparsed.frames[0].atoms;
    const oAtom = atoms.find((a) => a.element === 'O');
    const hAtoms = atoms.filter((a) => a.element === 'H');
    assert.ok(oAtom && hAtoms.length === 2);
    const dOH = Math.hypot(oAtom.x - hAtoms[0].x, oAtom.y - hAtoms[0].y, oAtom.z - hAtoms[0].z);
    assert.ok(
      Math.abs(dOH - refOH) < 0.02,
      `O-H bond length drifted in ${fmt}: expected ~${refOH.toFixed(4)}, got ${dOH.toFixed(4)}`
    );
    current = reparsed;
  }

  // 4. Smart odd-electron multiplicity inference (OH radical: 9 electrons -> doublet 2)
  const ohXyz = `2\nOH radical\nO 0.0 0.0 0.0\nH 0.97 0.0 0.0\n`;
  const ohData = parsers.parseXyzContent(ohXyz, '/tmp/oh.xyz');
  const inferred = parsers.inferDefaultChargeAndMultiplicity(ohData);
  assert.equal(inferred.charge, 0);
  assert.equal(inferred.multiplicity, 2);

  // 5. Multi-frame trajectory conversion (XYZ -> MOL2 -> PDB -> SDF -> GRO preserving all 3 frames)
  const trjPath = path.join(fixturesDir, 'water_opt_trj.xyz');
  const trjData = parsers.parseXyzContent(fs.readFileSync(trjPath, 'utf8'), trjPath);
  assert.equal(trjData.frames.length, 3);
  let multiCur = trjData;
  for (const fmt of ['mol2', 'pdb', 'sdf', 'gro']) {
    const spec = parsers.getConvertFormatSpec(fmt);
    const conv = parsers.convertParsedData(multiCur, {
      targetFormat: fmt,
      frameSelection: 'all'
    });
    assert.equal(conv.frameCount, 3, `Expected 3 frames exported for ${fmt}`);
    const reparsed = parsers.parseAnyOrcaFile(conv.content, `/tmp/multi${spec.ext}`);
    assert.ok(reparsed, `Failed to re-parse multi-frame ${fmt}`);
    assert.equal(reparsed.frames.length, 3, `Expected 3 frames re-parsed for ${fmt}`);
    multiCur = reparsed;
  }

  // 6. MOL2 with blank title line (common from OpenBabel/RDKit) still parses charge_type & bonds
  const blankTitleMol2 = `@<TRIPOS>MOLECULE

 2 1 1 0 0
SMALL
USER_CHARGES

@<TRIPOS>ATOM
      1 O1 0.0 0.0 0.0 O.3 1 MOL -0.5000
      2 H1 0.96 0.0 0.0 H  1 MOL  0.5000
@<TRIPOS>BOND
      1 1 2 1
`;
  const blankParsed = parsers.parseMol2Content(blankTitleMol2, '/tmp/blank.mol2');
  assert.equal(blankParsed.nAtoms, 2);
  assert.equal(blankParsed.fileCharges.length, 2);
  assert.equal(blankParsed.frames[0].bonds.length, 1);
});

console.log(`\nResults: ${passed} passed, ${failed} failed\n`);
if (failed > 0) {
  process.exit(1);
}
