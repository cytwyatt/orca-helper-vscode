import * as path from 'path';
import {
  isVaspPoscarFileName,
  parseCifContent,
  parseVaspPoscarContent
} from './cifVaspParser';
import { isGaussianInputContent, parseGaussianInput } from './gaussianInputParser';
import { parseGroContent } from './groParser';
import { parseEngradContent, parseHessContent } from './hessEngradParser';
import { parseMol2Content } from './mol2Parser';
import { isOrcaInputContent, parseOrcaInput } from './orcaInputParser';
import { isOrcaOutputContent, parseOrcaOutput } from './orcaOutputParser';
import { parsePdbContent } from './pdbParser';
import { parseSdfContent } from './sdfParser';
import { ParsedOrcaData } from './types';
import { parseXyzContent } from './xyzParser';

export * from './types';
export { perceiveBonds, inferSybylAtomType } from './bondPerception';
export {
  cellParamsToVectors,
  vectorsToCellParams,
  fractionalToCartesian,
  cartesianToFractional,
  computeBoundingBoxCell
} from './cellUtils';
export { resolveMol2Element, inferElementFromAtomName } from './elementInference';
export { isOrcaInputContent, parseOrcaInput } from './orcaInputParser';
export { isOrcaOutputContent, parseOrcaOutput } from './orcaOutputParser';
export { parseXyzContent } from './xyzParser';
export { parseHessContent, parseEngradContent } from './hessEngradParser';
export { parseMol2Content } from './mol2Parser';
export { parsePdbContent } from './pdbParser';
export { parseSdfContent } from './sdfParser';
export { parseGroContent } from './groParser';
export { isGaussianInputContent, parseGaussianInput } from './gaussianInputParser';
export {
  isVaspPoscarFileName,
  parseCifContent,
  parseVaspPoscarContent
} from './cifVaspParser';
export {
  CONVERT_FORMAT_SPECS,
  ORCA_CONVERT_PRESETS,
  GAUSSIAN_CONVERT_PRESETS,
  convertParsedData,
  getConvertFormatSpec,
  getSuggestedOutputPath,
  inferDefaultChargeAndMultiplicity,
  type ConvertTargetFormat,
  type ConvertFormatSpec,
  type ConvertOptions,
  type ConvertResult,
  type OrcaConvertPresetId,
  type GaussianConvertPresetId
} from './formatConverter';

export const SUPPORTED_FILE_EXTENSIONS = new Set([
  '.inp',
  '.out',
  '.orcaout',
  '.xyz',
  '.trj',
  '.allxyz',
  '.hess',
  '.engrad',
  '.log',
  '.mol2',
  '.pdb',
  '.ent',
  '.sdf',
  '.mol',
  '.gro',
  '.gjf',
  '.com',
  '.cif',
  '.vasp',
  '.poscar'
]);

export function isSupportedFilePath(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return SUPPORTED_FILE_EXTENSIONS.has(ext) || isVaspPoscarFileName(filePath);
}

export function parseAnyOrcaFile(
  content: string,
  filePath: string,
  shortContactThreshold = 0.5
): ParsedOrcaData | undefined {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.inp') {
    if (!isOrcaInputContent(content)) {
      return undefined;
    }
    return parseOrcaInput(content, filePath, shortContactThreshold).data;
  }
  if (ext === '.xyz' || ext === '.trj' || ext === '.allxyz') {
    const parsed = parseXyzContent(content, filePath);
    return parsed.frames.length > 0 ? parsed : undefined;
  }
  if (ext === '.hess') {
    return parseHessContent(content, filePath);
  }
  if (ext === '.engrad') {
    return parseEngradContent(content, filePath);
  }
  if (ext === '.out' || ext === '.orcaout' || ext === '.log') {
    const head = content.slice(0, 12000);
    if (isOrcaOutputContent(head)) {
      return parseOrcaOutput(content, filePath);
    }
  }
  if (ext === '.mol2') {
    const parsed = parseMol2Content(content, filePath);
    return parsed.frames.length > 0 ? parsed : undefined;
  }
  if (ext === '.pdb' || ext === '.ent') {
    const parsed = parsePdbContent(content, filePath);
    return parsed.frames.length > 0 ? parsed : undefined;
  }
  if (ext === '.sdf' || ext === '.mol') {
    const parsed = parseSdfContent(content, filePath);
    return parsed.frames.length > 0 ? parsed : undefined;
  }
  if (ext === '.gro') {
    const parsed = parseGroContent(content, filePath);
    return parsed.frames.length > 0 ? parsed : undefined;
  }
  if (ext === '.gjf') {
    const parsed = parseGaussianInput(content, filePath);
    return parsed.frames.length > 0 ? parsed : undefined;
  }
  if (ext === '.com') {
    if (!isGaussianInputContent(content)) {
      return undefined;
    }
    const parsed = parseGaussianInput(content, filePath);
    return parsed.frames.length > 0 ? parsed : undefined;
  }
  if (ext === '.cif') {
    const parsed = parseCifContent(content, filePath);
    return parsed.frames.length > 0 ? parsed : undefined;
  }
  if (isVaspPoscarFileName(filePath)) {
    const parsed = parseVaspPoscarContent(content, filePath);
    return parsed.frames.length > 0 ? parsed : undefined;
  }
  return undefined;
}
