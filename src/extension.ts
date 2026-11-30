import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  CONVERT_FORMAT_SPECS,
  convertParsedData,
  ConvertTargetFormat,
  GAUSSIAN_CONVERT_PRESETS,
  GaussianConvertPresetId,
  getConvertFormatSpec,
  getSuggestedOutputPath,
  inferDefaultChargeAndMultiplicity,
  isOrcaInputContent,
  isOrcaOutputContent,
  isSupportedFilePath,
  ORCA_CONVERT_PRESETS,
  OrcaConvertPresetId,
  parseAnyOrcaFile,
  ParsedOrcaData
} from './parsers';
import { OrcaCompletionProvider } from './providers/completionProvider';
import { OrcaDiagnosticsManager } from './providers/diagnosticsProvider';
import { OrcaHoverProvider } from './providers/hoverProvider';
import { OrcaDocumentSymbolProvider } from './providers/symbolProvider';
import { enrichParsedWithSiblingHess, findRelatedOrcaFiles } from './utils/relatedFiles';
import {
  OrcaOutlineProvider,
  OrcaSummaryProvider,
  OrcaWorkspaceFilesProvider
} from './views/sidebarViews';
import { OrcaViewerPanel } from './webview/viewerPanel';

const TEMPLATES: Record<string, string> = {
  'Opt + Freq (DFT: B3LYP-D3BJ/def2-TZVPP)': `%pal nprocs 16 end
%maxcore 4000

! B3LYP D3BJ def2-TZVPP TightOpt TightSCF DEFGRID3 Freq

* xyz 0 1
# Paste coordinates here
*
`,
  'Fast Opt + Freq (r2SCAN-3c)': `%pal nprocs 16 end
%maxcore 4000

! r2SCAN-3c TightOpt Freq

* xyz 0 1
# Paste coordinates here
*
`,
  'High-Level Single Point (DLPNO-CCSD(T)/def2-QZVPP)': `%pal nprocs 16 end
%maxcore 6000

! DLPNO-CCSD(T) def2-QZVPP def2-QZVPP/C TightPNO TightSCF SP

%scf
  MaxIter 300
end

* xyz 0 1
# Paste coordinates here
*
`,
  'TD-DFT Excited States (UV-Vis)': `%pal nprocs 16 end
%maxcore 4000

! CAM-B3LYP def2-TZVP TightSCF CPCM(Water)

%tddft
  NRoots 15
  TDA false
  Triplets false
end

* xyzfile 0 1 geometry.xyz
`,
  'Transition State Search (OptTS + Freq)': `%pal nprocs 16 end
%maxcore 4000

! wB97X-D4 def2-TZVP OptTS Freq TightSCF

%geom
  Calc_Hess true
  Recalc_Hess 10
  MaxIter 150
end

* xyz 0 1
# Paste TS guess coordinates here
*
`,
  'GOAT Conformational Search (ORCA 6)': `%pal nprocs 16 end
%maxcore 2000

! XTB2 GOAT ALPB(Water)

%goat
  MaxOptIter 500
end

* xyzfile 0 1 input.xyz
`
};

export function activate(context: vscode.ExtensionContext): void {
  const diagnostics = new OrcaDiagnosticsManager();
  const outlineProvider = new OrcaOutlineProvider();
  const summaryProvider = new OrcaSummaryProvider();
  const workspaceProvider = new OrcaWorkspaceFilesProvider();

  const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.command = 'orcaHelper.openViewer';
  context.subscriptions.push(statusBarItem, diagnostics);

  // Register tree views
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('orcaHelper.outlineView', outlineProvider),
    vscode.window.registerTreeDataProvider('orcaHelper.summaryView', summaryProvider),
    vscode.window.registerTreeDataProvider('orcaHelper.workspaceView', workspaceProvider)
  );

  // Register ORCA 6 input language intelligence
  const inpSelector: vscode.DocumentSelector = [
    { language: 'orca-input', scheme: 'file' },
    { language: 'orca-input', scheme: 'untitled' }
  ];
  context.subscriptions.push(
    vscode.languages.registerCompletionItemProvider(
      inpSelector,
      new OrcaCompletionProvider(),
      '!',
      '%',
      '*',
      '(',
      ' '
    ),
    vscode.languages.registerHoverProvider(inpSelector, new OrcaHoverProvider())
  );

  // Register DocumentSymbolProvider for ORCA and supported molecular structure/input formats
  // (using glob patterns for non-ORCA formats avoids hijacking syntax highlighting from other extensions)
  const allSymbolSelector: vscode.DocumentSelector = [
    { language: 'orca-input' },
    { language: 'orca-output' },
    { language: 'orca-xyz' },
    { language: 'orca-hess' },
    { language: 'orca-engrad' },
    { pattern: '**/*.{mol2,pdb,ent,sdf,mol,gro,gjf,com,cif,vasp,poscar}' },
    { pattern: '**/POSCAR*' },
    { pattern: '**/CONTCAR*' }
  ];
  context.subscriptions.push(
    vscode.languages.registerDocumentSymbolProvider(
      allSymbolSelector,
      new OrcaDocumentSymbolProvider()
    )
  );

  // Parse cache to avoid re-parsing huge .out on every cursor move
  const parseCache = new Map<string, { version: number; data?: ParsedOrcaData }>();
  let lastSupportedFilePath: string | undefined;

  function getParsedForDocument(doc: vscode.TextDocument): ParsedOrcaData | undefined {
    const key = doc.uri.toString();
    const cached = parseCache.get(key);
    if (cached && cached.version === doc.version) {
      return cached.data;
    }
    if (!isSupportedFilePath(doc.uri.fsPath) && doc.languageId !== 'orca-input') {
      return undefined;
    }
    const cfg = vscode.workspace.getConfiguration('orcaHelper');
    const shortContact = cfg.get<number>('shortContactThreshold', 0.5);
    const data = parseAnyOrcaFile(doc.getText(), doc.uri.fsPath, shortContact);
    parseCache.set(key, { version: doc.version, data });
    return data;
  }

  async function maybeAutoDetectOrcaLanguage(doc: vscode.TextDocument): Promise<void> {
    const ext = path.extname(doc.fileName).toLowerCase();
    const cfg = vscode.workspace.getConfiguration('orcaHelper');

    // Auto-apply orca-input when another extension (e.g. Packmol in gmx_helper) claims .inp
    if (
      ext === '.inp' &&
      doc.languageId !== 'orca-input' &&
      cfg.get<boolean>('autoDetectInputLanguage', true)
    ) {
      const head = doc.getText(
        new vscode.Range(0, 0, Math.min(200, doc.lineCount), 0)
      );
      if (isOrcaInputContent(head)) {
        try {
          await vscode.languages.setTextDocumentLanguage(doc, 'orca-input');
        } catch {
          // ignore if language switch fails
        }
      }
      return;
    }

    // Auto-apply orca-output syntax highlighting if .out/.log is genuinely an ORCA output
    if (
      (ext === '.out' || ext === '.log') &&
      doc.languageId !== 'orca-output' &&
      cfg.get<boolean>('autoDetectOutputLanguage', true)
    ) {
      const head = doc.getText(
        new vscode.Range(0, 0, Math.min(120, doc.lineCount), 0)
      );
      if (isOrcaOutputContent(head)) {
        try {
          await vscode.languages.setTextDocumentLanguage(doc, 'orca-output');
        } catch {
          // ignore if language switch fails
        }
      }
    }
  }

  async function inspectActiveDocument(doc?: vscode.TextDocument): Promise<void> {
    if (!doc) {
      await vscode.commands.executeCommand('setContext', 'orcaHelper.isSupportedFile', false);
      statusBarItem.hide();
      outlineProvider.update(undefined);
      summaryProvider.update(undefined);
      return;
    }

    await maybeAutoDetectOrcaLanguage(doc);

    const ext = path.extname(doc.fileName).toLowerCase();
    if (doc.languageId === 'orca-input' || ext === '.inp') {
      diagnostics.validateDocument(doc);
    }

    const parsed = getParsedForDocument(doc);
    const isSupported = Boolean(parsed);
    await vscode.commands.executeCommand('setContext', 'orcaHelper.isSupportedFile', isSupported);

    outlineProvider.update(parsed);
    summaryProvider.update(parsed);

    if (parsed) {
      lastSupportedFilePath = doc.uri.fsPath;
      const parts = [`$(beaker) ORCA 6: ${parsed.formula}`];
      if (parsed.finalEnergyEh !== undefined) {
        parts.push(`${parsed.finalEnergyEh.toFixed(6)} Eh`);
      } else if (parsed.fileType !== 'orca-input' && parsed.fileType !== 'orca-output') {
        parts.push(`${parsed.nAtoms} atoms`);
      }
      if (parsed.optCycles.length > 0) {
        parts.push(
          parsed.optConverged ? `${parsed.optCycles.length} cyc ✓` : `${parsed.optCycles.length} cyc`
        );
      } else if (parsed.frames.length > 1) {
        parts.push(`${parsed.frames.length} frames`);
      }
      if (parsed.imaginaryCount > 0) {
        parts.push(`$(warning) ${parsed.imaginaryCount} imag`);
      }
      statusBarItem.text = parts.join(' | ');
      statusBarItem.tooltip = 'Click to open ORCA 6 3D Structure & Analysis Viewer';
      statusBarItem.show();
    } else {
      statusBarItem.hide();
    }
  }

  // Commands
  async function openViewerForUri(uri?: vscode.Uri): Promise<void> {
    let targetPath: string | undefined;
    let text: string | undefined;

    if (uri) {
      targetPath = uri.fsPath;
      const openDoc = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === targetPath);
      if (openDoc) {
        text = openDoc.getText();
      } else if (fs.existsSync(targetPath)) {
        text = fs.readFileSync(targetPath, 'utf8');
      }
    } else if (vscode.window.activeTextEditor) {
      const doc = vscode.window.activeTextEditor.document;
      targetPath = doc.uri.fsPath;
      text = doc.getText();
    }

    if (!targetPath || text === undefined) {
      vscode.window.showWarningMessage(
        'Open a supported chemistry file (.inp, .out, .xyz, .mol2, .pdb, .sdf, .mol, .gro, .gjf, .com, .cif, .vasp, .hess, .engrad) first.'
      );
      return;
    }

    const cfg = vscode.workspace.getConfiguration('orcaHelper');
    const rawParsed = parseAnyOrcaFile(
      text,
      targetPath,
      cfg.get<number>('shortContactThreshold', 0.5)
    );
    if (!rawParsed) {
      vscode.window.showWarningMessage(
        `"${path.basename(targetPath)}" does not appear to be a recognized ORCA or molecular structure file.`
      );
      return;
    }

    const parsed = enrichParsedWithSiblingHess(rawParsed);
    lastSupportedFilePath = targetPath;
    outlineProvider.update(parsed);
    summaryProvider.update(parsed);
    OrcaViewerPanel.createOrShow(context.extensionUri, parsed);
  }

  function loadAndParsePath(filePath: string): ParsedOrcaData | undefined {
    const openDoc = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === filePath);
    let text: string | undefined;
    if (openDoc) {
      text = openDoc.getText();
    } else if (fs.existsSync(filePath)) {
      text = fs.readFileSync(filePath, 'utf8');
    }
    if (text === undefined) {
      return undefined;
    }
    const cfg = vscode.workspace.getConfiguration('orcaHelper');
    const raw = parseAnyOrcaFile(text, filePath, cfg.get<number>('shortContactThreshold', 0.5));
    return raw ? enrichParsedWithSiblingHess(raw) : undefined;
  }

  function makeUniqueFilePath(candidate: string): string {
    if (!fs.existsSync(candidate)) {
      return candidate;
    }
    const dir = path.dirname(candidate);
    const ext = path.extname(candidate);
    const stem = ext ? path.basename(candidate, ext) : path.basename(candidate);
    let counter = 1;
    let next = path.join(dir, `${stem}_converted${ext}`);
    while (fs.existsSync(next)) {
      counter++;
      next = path.join(dir, `${stem}_converted_${counter}${ext}`);
    }
    return next;
  }

  async function pickTargetFormat(
    sourceExt?: string
  ): Promise<ConvertTargetFormat | undefined> {
    const lowerExt = (sourceExt ?? '').toLowerCase();
    const sorted = [...CONVERT_FORMAT_SPECS].sort((a, b) => {
      const aSame = a.ext === lowerExt ? 1 : 0;
      const bSame = b.ext === lowerExt ? 1 : 0;
      return aSame - bSame;
    });

    const pick = await vscode.window.showQuickPick(
      sorted.map((s) => ({
        label: s.label,
        description: s.ext === lowerExt ? `${s.ext} (same extension)` : s.ext,
        detail: s.description,
        formatId: s.id
      })),
      {
        title: 'Convert Molecular / Input Format',
        placeHolder: 'Select target output format (will save in the input file folder)'
      }
    );
    return pick?.formatId;
  }

  async function pickQcPreset(
    targetFormat: ConvertTargetFormat,
    sourceIsOrcaInput: boolean
  ): Promise<{
    orcaPreset?: OrcaConvertPresetId;
    gaussianPreset?: GaussianConvertPresetId;
  } | undefined> {
    if (targetFormat === 'orca-inp') {
      const items: {
        label: string;
        description: string;
        presetId: OrcaConvertPresetId;
      }[] = [];
      if (sourceIsOrcaInput) {
        items.push({
          label: 'Keep Keywords from Source ORCA Input',
          description: 'Preserve existing ! keywords',
          presetId: 'preserve'
        });
      }
      for (const p of ORCA_CONVERT_PRESETS) {
        items.push({
          label: p.label,
          description: p.description,
          presetId: p.id
        });
      }
      const picked = await vscode.window.showQuickPick(items, {
        title: 'ORCA 6 Input Header Template',
        placeHolder: 'Choose ORCA 6 keywords / template for the converted .inp file'
      });
      if (!picked) {
        return undefined;
      }
      return { orcaPreset: picked.presetId };
    }

    if (targetFormat === 'gjf' || targetFormat === 'com') {
      const picked = await vscode.window.showQuickPick(
        GAUSSIAN_CONVERT_PRESETS.map((p) => ({
          label: p.label,
          description: p.description,
          presetId: p.id
        })),
        {
          title: 'Gaussian Input Route Template',
          placeHolder: 'Choose Gaussian route header for the converted file'
        }
      );
      if (!picked) {
        return undefined;
      }
      return { gaussianPreset: picked.presetId };
    }

    return {};
  }

  async function convertSingleFileInteractive(
    sourcePath: string,
    initialFrameIndex?: number
  ): Promise<void> {
    const parsed = loadAndParsePath(sourcePath);
    if (!parsed || parsed.frames.length === 0) {
      vscode.window.showWarningMessage(
        `"${path.basename(sourcePath)}" does not contain a recognized molecular geometry to convert.`
      );
      return;
    }

    const sourceDir = path.dirname(sourcePath);
    const targetFormat = await pickTargetFormat(path.extname(sourcePath));
    if (!targetFormat) {
      return;
    }
    const targetSpec = getConvertFormatSpec(targetFormat);

    // Frame selection if multi-frame source
    let frameSelection: 'last' | 'first' | 'all' | number = 'last';
    if (parsed.frames.length > 1) {
      const frameItems: {
        label: string;
        description: string;
        sel: 'last' | 'first' | 'all' | number;
      }[] = [];
      if (
        initialFrameIndex !== undefined &&
        initialFrameIndex >= 0 &&
        initialFrameIndex < parsed.frames.length
      ) {
        frameItems.push({
          label: `Current Viewer Frame (#${initialFrameIndex + 1})`,
          description: parsed.frames[initialFrameIndex].label,
          sel: initialFrameIndex
        });
      }
      frameItems.push({
        label: `Final / Last Frame (#${parsed.frames.length})`,
        description: parsed.frames[parsed.frames.length - 1].label,
        sel: 'last'
      });
      frameItems.push({
        label: 'First Frame (#1)',
        description: parsed.frames[0].label,
        sel: 'first'
      });
      if (targetSpec.supportsMultiFrame) {
        frameItems.push({
          label: `All ${parsed.frames.length} Frames`,
          description: `Export full multi-frame ${targetSpec.ext}`,
          sel: 'all'
        });
      }

      const framePick = await vscode.window.showQuickPick(frameItems, {
        title: `Select Frame(s) from ${parsed.fileName}`,
        placeHolder: 'Which geometry frame(s) should be converted?'
      });
      if (!framePick) {
        return;
      }
      frameSelection = framePick.sel;
    }

    // QC input preset + charge/multiplicity confirmation
    let orcaPreset: OrcaConvertPresetId | undefined;
    let gaussianPreset: GaussianConvertPresetId | undefined;
    let charge: number | undefined;
    let multiplicity: number | undefined;

    if (targetSpec.isQcInput) {
      const presetChoice = await pickQcPreset(targetFormat, parsed.fileType === 'orca-input');
      if (!presetChoice) {
        return;
      }
      orcaPreset = presetChoice.orcaPreset;
      gaussianPreset = presetChoice.gaussianPreset;

      const selectedFrame =
        typeof frameSelection === 'number'
          ? parsed.frames[frameSelection]
          : frameSelection === 'first'
            ? parsed.frames[0]
            : parsed.frames[parsed.frames.length - 1];
      const inferred = inferDefaultChargeAndMultiplicity(parsed, selectedFrame);

      const cmInput = await vscode.window.showInputBox({
        title: `Charge & Spin Multiplicity (${targetSpec.shortLabel})`,
        value: `${inferred.charge} ${inferred.multiplicity}`,
        prompt: `Format: <charge> <multiplicity> (auto-inferred: ${inferred.reason})`,
        validateInput: (val) => {
          const m = val.trim().match(/^([+-]?\d+)\s+(\d+)$/);
          if (!m) {
            return 'Enter two integers separated by a space, e.g. "0 1" or "-1 2".';
          }
          if (parseInt(m[2], 10) < 1) {
            return 'Spin multiplicity must be >= 1.';
          }
          return undefined;
        }
      });
      if (cmInput === undefined) {
        return;
      }
      const cmMatch = cmInput.trim().match(/^([+-]?\d+)\s+(\d+)$/)!;
      charge = parseInt(cmMatch[1], 10);
      multiplicity = parseInt(cmMatch[2], 10);
    }

    // Output filename prompt defaulting directly into the input file's folder
    const suggestedPath = getSuggestedOutputPath(sourcePath, targetFormat);
    const defaultFileName = path.basename(suggestedPath);
    const stemLen = Math.max(0, defaultFileName.length - targetSpec.ext.length);

    const fileInput = await vscode.window.showInputBox({
      title: `Save Converted ${targetSpec.shortLabel} in Input Folder`,
      value: defaultFileName,
      valueSelection: [0, stemLen],
      prompt: `Folder: ${sourceDir} — Press Enter to save in this input folder, or edit filename / relative path`,
      validateInput: (val) => {
        if (!val.trim()) {
          return 'Filename cannot be empty.';
        }
        return undefined;
      }
    });
    if (!fileInput) {
      return;
    }

    const trimmedInput = fileInput.trim();
    let outPath = path.isAbsolute(trimmedInput)
      ? trimmedInput
      : path.resolve(sourceDir, trimmedInput);

    if (fs.existsSync(outPath)) {
      const uniqueAlt = makeUniqueFilePath(outPath);
      const conflictPick = await vscode.window.showQuickPick(
        [
          {
            label: `Overwrite ${path.basename(outPath)}`,
            description: path.dirname(outPath),
            action: 'overwrite' as const
          },
          {
            label: `Save as ${path.basename(uniqueAlt)}`,
            description: 'Keep existing file untouched',
            action: 'rename' as const
          },
          {
            label: 'Cancel',
            description: '',
            action: 'cancel' as const
          }
        ],
        {
          title: `"${path.basename(outPath)}" already exists`,
          placeHolder: 'Choose how to handle existing file in input folder'
        }
      );
      if (!conflictPick || conflictPick.action === 'cancel') {
        return;
      }
      if (conflictPick.action === 'rename') {
        outPath = uniqueAlt;
      }
    }

    try {
      const result = convertParsedData(parsed, {
        targetFormat,
        frameSelection,
        charge,
        multiplicity,
        orcaPreset,
        gaussianPreset
      });

      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, result.content, 'utf8');
      workspaceProvider.refresh();
      OrcaViewerPanel.refreshRelatedIfOpen(sourcePath);

      const warnSuffix = result.warnings.length > 0 ? ` (${result.warnings.join(' ')})` : '';
      const frameNote = result.frameCount > 1 ? `, ${result.frameCount} frames` : '';
      const action = await vscode.window.showInformationMessage(
        `Saved ${path.basename(outPath)} (${result.atomCount} atoms${frameNote}) in ${path.basename(path.dirname(outPath))}/${warnSuffix}`,
        'Open File',
        'Open in 3D Viewer'
      );
      if (action === 'Open File') {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(outPath));
        await vscode.window.showTextDocument(doc);
      } else if (action === 'Open in 3D Viewer') {
        await openViewerForUri(vscode.Uri.file(outPath));
      }
    } catch (err) {
      vscode.window.showErrorMessage(
        `Failed to convert "${parsed.fileName}": ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  async function convertBatchFilesInteractive(uris: vscode.Uri[]): Promise<void> {
    const targetFormat = await pickTargetFormat();
    if (!targetFormat) {
      return;
    }
    const targetSpec = getConvertFormatSpec(targetFormat);

    let orcaPreset: OrcaConvertPresetId | undefined;
    let gaussianPreset: GaussianConvertPresetId | undefined;
    if (targetSpec.isQcInput) {
      const presetChoice = await pickQcPreset(targetFormat, false);
      if (!presetChoice) {
        return;
      }
      orcaPreset = presetChoice.orcaPreset;
      gaussianPreset = presetChoice.gaussianPreset;
    }

    let conflictPolicy: 'overwrite' | 'skip' | 'rename' = 'rename';
    const hasConflicts = uris.some((u) =>
      fs.existsSync(getSuggestedOutputPath(u.fsPath, targetFormat))
    );
    if (hasConflicts) {
      const pick = await vscode.window.showQuickPick(
        [
          {
            label: 'Add _converted suffix for existing files',
            description: 'Recommended — avoids overwriting existing files',
            policy: 'rename' as const
          },
          {
            label: 'Overwrite existing files',
            description: 'Replace matching target files in each folder',
            policy: 'overwrite' as const
          },
          {
            label: 'Skip existing files',
            description: 'Only write files that do not yet exist',
            policy: 'skip' as const
          }
        ],
        {
          title: 'Some converted files already exist',
          placeHolder: 'Choose conflict policy for batch conversion'
        }
      );
      if (!pick) {
        return;
      }
      conflictPolicy = pick.policy;
    }

    let converted = 0;
    let skipped = 0;
    const errors: string[] = [];

    for (const uri of uris) {
      const srcPath = uri.fsPath;
      try {
        const parsed = loadAndParsePath(srcPath);
        if (!parsed || parsed.frames.length === 0) {
          skipped++;
          continue;
        }
        let outPath = getSuggestedOutputPath(srcPath, targetFormat);
        if (fs.existsSync(outPath)) {
          if (conflictPolicy === 'skip') {
            skipped++;
            continue;
          }
          if (conflictPolicy === 'rename') {
            outPath = makeUniqueFilePath(outPath);
          }
        }
        const result = convertParsedData(parsed, {
          targetFormat,
          frameSelection: targetSpec.supportsMultiFrame && parsed.frames.length > 1 ? 'all' : 'last',
          orcaPreset,
          gaussianPreset
        });
        fs.writeFileSync(outPath, result.content, 'utf8');
        converted++;
      } catch (err) {
        errors.push(`${path.basename(srcPath)}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    workspaceProvider.refresh();
    const parts = [`Converted ${converted} file(s) to ${targetSpec.ext} (saved in each input's folder)`];
    if (skipped > 0) parts.push(`${skipped} skipped`);
    if (errors.length > 0) parts.push(`${errors.length} failed`);
    if (errors.length > 0) {
      vscode.window.showWarningMessage(`${parts.join(', ')}. First error: ${errors[0]}`);
    } else {
      vscode.window.showInformationMessage(`${parts.join(', ')}.`);
    }
  }

  async function runConvertCommand(
    uri?: vscode.Uri,
    secondArg?: number | vscode.Uri[]
  ): Promise<void> {
    if (Array.isArray(secondArg) && secondArg.length > 1) {
      await convertBatchFilesInteractive(secondArg);
      return;
    }
    const initialFrameIndex = typeof secondArg === 'number' ? secondArg : undefined;
    const targetPath =
      uri?.fsPath ??
      vscode.window.activeTextEditor?.document.uri.fsPath ??
      lastSupportedFilePath;
    if (!targetPath) {
      vscode.window.showWarningMessage(
        'Open or select a supported chemistry file (.inp, .mol2, .xyz, .pdb, .sdf, .gro, .gjf, .out, ...) first.'
      );
      return;
    }
    await convertSingleFileInteractive(targetPath, initialFrameIndex);
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('orcaHelper.openViewer', () => openViewerForUri()),
    vscode.commands.registerCommand('orcaHelper.openViewerFromExplorer', (uri: vscode.Uri) =>
      openViewerForUri(uri)
    ),
    vscode.commands.registerCommand(
      'orcaHelper.convertFormat',
      (uri?: vscode.Uri, frameIndex?: number) => runConvertCommand(uri, frameIndex)
    ),
    vscode.commands.registerCommand(
      'orcaHelper.convertFormatFromExplorer',
      (uri?: vscode.Uri, selectedUris?: vscode.Uri[]) => runConvertCommand(uri, selectedUris)
    ),
    vscode.commands.registerCommand('orcaHelper.refreshOutline', () => {
      parseCache.clear();
      void inspectActiveDocument(vscode.window.activeTextEditor?.document);
    }),
    vscode.commands.registerCommand('orcaHelper.refreshWorkspace', () => {
      workspaceProvider.refresh();
    }),
    vscode.commands.registerCommand('orcaHelper.validateInput', () => {
      const doc = vscode.window.activeTextEditor?.document;
      if (!doc) {
        return;
      }
      diagnostics.validateDocument(doc);
      vscode.window.showInformationMessage('ORCA 6 input validation completed.');
    }),
    vscode.commands.registerCommand('orcaHelper.jumpToLine', (line: number) => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        return;
      }
      const safeLine = Math.min(Math.max(0, line), Math.max(0, editor.document.lineCount - 1));
      const pos = new vscode.Position(safeLine, 0);
      editor.selection = new vscode.Selection(pos, pos);
      editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    }),
    vscode.commands.registerCommand('orcaHelper.insertTemplate', async () => {
      const pick = await vscode.window.showQuickPick(Object.keys(TEMPLATES), {
        placeHolder: 'Select an ORCA 6 input template to insert'
      });
      if (!pick) {
        return;
      }
      const editor = vscode.window.activeTextEditor;
      if (editor) {
        await editor.edit((eb) => eb.insert(editor.selection.active, TEMPLATES[pick]));
      } else {
        const doc = await vscode.workspace.openTextDocument({
          language: 'orca-input',
          content: TEMPLATES[pick]
        });
        await vscode.window.showTextDocument(doc);
      }
    }),
    vscode.commands.registerCommand('orcaHelper.openRelatedFile', async () => {
      const doc = vscode.window.activeTextEditor?.document;
      if (!doc) {
        return;
      }
      const related = findRelatedOrcaFiles(doc.uri.fsPath);
      if (related.length === 0) {
        vscode.window.showInformationMessage(
          `No sibling structure or ORCA files found for "${path.basename(doc.uri.fsPath)}".`
        );
        return;
      }

      const pick = await vscode.window.showQuickPick(
        related.map((r) => ({
          label: r.fileName,
          description: r.tag,
          detail: r.filePath,
          fullPath: r.filePath
        })),
        { placeHolder: `Switch to related file for ${path.basename(doc.uri.fsPath)}` }
      );
      if (pick) {
        const opened = await vscode.workspace.openTextDocument(vscode.Uri.file(pick.fullPath));
        await vscode.window.showTextDocument(opened);
      }
    }),
    vscode.commands.registerCommand('orcaHelper.copyGeometryAsOrca', async () => {
      const doc = vscode.window.activeTextEditor?.document;
      if (!doc) {
        return;
      }
      const parsed = getParsedForDocument(doc);
      if (!parsed || parsed.frames.length === 0) {
        vscode.window.showWarningMessage('No molecular geometry found in active file.');
        return;
      }
      const frame = parsed.frames[parsed.frames.length - 1];
      const chg = parsed.charge ?? 0;
      const mult = parsed.multiplicity ?? 1;
      const lines = [`* xyz ${chg} ${mult}`];
      for (const a of frame.atoms) {
        const tag = a.isGhost ? `${a.element} :` : a.element;
        lines.push(
          `  ${tag.padEnd(4)} ${a.x.toFixed(8).padStart(14)} ${a.y.toFixed(8).padStart(14)} ${a.z.toFixed(8).padStart(14)}`
        );
      }
      lines.push('*');
      await vscode.env.clipboard.writeText(lines.join('\n'));
      vscode.window.showInformationMessage(
        `Copied final geometry (${frame.atoms.length} atoms) as ORCA * xyz block.`
      );
    })
  );

  // Event listeners
  let changeTimer: NodeJS.Timeout | undefined;
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      void inspectActiveDocument(editor?.document);
    }),
    vscode.workspace.onDidOpenTextDocument((doc) => {
      void maybeAutoDetectOrcaLanguage(doc).then(() => {
        if (doc.languageId === 'orca-input' || doc.fileName.toLowerCase().endsWith('.inp')) {
          diagnostics.validateDocument(doc);
        }
      });
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      const isOrcaInp =
        e.document.languageId === 'orca-input' ||
        e.document.fileName.toLowerCase().endsWith('.inp');
      const isSmallEditableStructure =
        !isOrcaInp &&
        isSupportedFilePath(e.document.uri.fsPath) &&
        e.document.lineCount <= 5000 &&
        !e.document.fileName.toLowerCase().endsWith('.out') &&
        !e.document.fileName.toLowerCase().endsWith('.log') &&
        !e.document.fileName.toLowerCase().endsWith('.orcaout');

      if (isOrcaInp || isSmallEditableStructure) {
        if (changeTimer) {
          clearTimeout(changeTimer);
        }
        changeTimer = setTimeout(() => {
          const refresh = () => {
            if (isOrcaInp) {
              diagnostics.validateDocument(e.document);
            }
            if (vscode.window.activeTextEditor?.document === e.document) {
              parseCache.delete(e.document.uri.toString());
              const parsed = getParsedForDocument(e.document);
              outlineProvider.update(parsed);
              summaryProvider.update(parsed);
              if (parsed) {
                OrcaViewerPanel.updateIfOpen(enrichParsedWithSiblingHess(parsed));
              }
            }
          };
          if (isOrcaInp) {
            void maybeAutoDetectOrcaLanguage(e.document).then(refresh);
          } else {
            refresh();
          }
        }, 350);
      }
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      parseCache.delete(doc.uri.toString());
      const parsed = getParsedForDocument(doc);
      if (parsed) {
        const enriched = enrichParsedWithSiblingHess(parsed);
        OrcaViewerPanel.updateIfOpen(enriched);
        if (vscode.window.activeTextEditor?.document === doc) {
          outlineProvider.update(enriched);
          summaryProvider.update(enriched);
        }
      }
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      parseCache.delete(doc.uri.toString());
      diagnostics.clear(doc.uri);
    })
  );

  // Initial inspect
  for (const doc of vscode.workspace.textDocuments) {
    void maybeAutoDetectOrcaLanguage(doc).then(() => {
      if (doc.languageId === 'orca-input' || doc.fileName.toLowerCase().endsWith('.inp')) {
        diagnostics.validateDocument(doc);
      }
    });
  }
  if (vscode.window.activeTextEditor) {
    void inspectActiveDocument(vscode.window.activeTextEditor.document);
  }
}

export function deactivate(): void {
  // cleanup handled via context.subscriptions
}
