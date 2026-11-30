import * as path from 'node:path';
import type { BlameService } from './BlameService';
import type { ConflictMode } from './conflictPolicy';
import { shouldRenderBlame } from './conflictPolicy';
import { mapBufferLinesToDisk } from './dirtyLineMap';
import { formatBlameAnnotation } from './relativeTime';
import type { LineBlame } from './parseBlamePorcelain';

export type DecorationTypeLike = { key: string; dispose(): void };

/** Neutral decoration payload; adapted to the real VS Code API in extension.ts. */
export type DecorationOptionsLike = { line0Based: number; contentText: string };

export type TextEditorLike = {
  document: {
    uri: { scheme: string; fsPath: string };
    isUntitled: boolean;
    isDirty: boolean;
    getText: () => string;
  };
  selection: { active: { line: number; character: number } };
};

export type BlameControllerDeps = {
  blameService: BlameService;
  resolveRepo: (candidates: string[]) => Promise<string | null>;
  getLocale: () => string;
  getEnabled: () => boolean;
  getConflictMode: () => ConflictMode;
  detectConflict: () => boolean;
  askConflict: () => Promise<void>; // no-op in tests; real impl shows the message
  onDidChangeTextEditorSelection: (handler: (event?: unknown) => void) => unknown;
  onDidChangeActiveTextEditor: (handler: (event?: unknown) => void) => unknown;
  onDidChangeTextDocument: (handler: (event?: unknown) => void) => unknown;
  onDidSaveTextDocument: (handler: (document?: unknown) => void) => unknown;
  createDecorationType: () => DecorationTypeLike;
  /**
   * Apply decorations to an editor. Injected so tests observe plain calls;
   * the real adapter converts the neutral payload into
   * `DecorationOptions` (`renderOptions.after`) for `editor.setDecorations`.
   */
  applyDecorations: (
    editor: TextEditorLike,
    type: DecorationTypeLike,
    options: DecorationOptionsLike[],
  ) => void;
  getActiveEditor: () => TextEditorLike | undefined;
  /**
   * Read the on-disk text of the given file. Returns null when the file
   * cannot be read (missing on disk, permission, ...); the controller then
   * suppresses blame for the dirty buffer rather than misattributing.
   */
  readDiskFile: (fsPath: string) => Promise<string | null>;
  debounceMs?: number;
  nowMs?: () => number;
  maxFileChars?: number;
};

const DEFAULT_DEBOUNCE_MS = 300;
const DEFAULT_MAX_FILE_CHARS = 5 * 1024 * 1024;

const UNSAVED_BLAME_AUTHOR = 'You';
const UNSAVED_BLAME_SUMMARY = 'Unsaved changes';

type CacheEntry = { blame: LineBlame; tick: number };

const NULL_BLAME_PLACEHOLDER = '';

function normalizedFsPath(fsPath: string): string {
  return fsPath.toLowerCase();
}

/**
 * Keeps the current-line blame decoration in sync with the active editor
 * selection. Pure orchestration: all VS Code–specific objects (event
 * subscriptions, decoration type, message box) are injected via deps, so
 * tests run without mocking the `vscode` module.
 */
export class BlameController {
  private readonly decorationType: DecorationTypeLike;
  private readonly debounceMs: number;
  private readonly maxFileChars: number;
  private readonly nowMs: () => number;
  private readonly cache = new Map<string, CacheEntry>();
  private askedThisSession = false;
  private pending: ReturnType<typeof setTimeout> | undefined;
  private requestSeq = 0;
  private appliedRequestSeq = 0;
  private disposed = false;
  private lastDecorated: TextEditorLike | undefined;
  private lastDecoratedLine: number | undefined;
  private lastEditAtMs: number | undefined;
  private lastDirtyMap: { key: string; mapping: (number | null)[] } | undefined;
  /** True while the painted annotation is the synthesized unsaved note. */
  private paintedUnsaved = false;
  /** Scratch flag used while applying one request's decoration options. */
  private paintedUnsavedNow = false;

  constructor(private readonly deps: BlameControllerDeps) {
    this.debounceMs = deps.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.maxFileChars = deps.maxFileChars ?? DEFAULT_MAX_FILE_CHARS;
    this.nowMs = deps.nowMs ?? (() => Date.now());
    this.decorationType = deps.createDecorationType();
  }

  /** Subscribe to editor events and render once. Called once from extension activation. */
  activate(): void {
    this.deps.onDidChangeTextEditorSelection(() => {
      this.schedule();
    });
    this.deps.onDidChangeActiveTextEditor(() => {
      this.schedule();
    });
    this.deps.onDidChangeTextDocument((event) => {
      this.handleDocumentChanged(event);
    });
    this.deps.onDidSaveTextDocument((document) => {
      this.handleDocumentSaved(document);
    });
    this.schedule();
  }

  refresh(): void {
    this.schedule();
  }

  /**
   * Drop every cached blame record (and the dirty-line map feeding the
   * unsaved path). Called when the render gate turns off so the hover
   * provider cannot serve stale records for lines the cursor visited
   * earlier.
   */
  clearBlameCache(): void {
    this.cache.clear();
    this.lastDirtyMap = undefined;
  }

  dispose(): void {
    this.disposed = true;
    if (this.pending !== undefined) {
      clearTimeout(this.pending);
      this.pending = undefined;
    }
    this.decorationType.dispose();
  }

  /**
   * Cached blame for a file/line, for the hover provider. `fsPath` is the
   * absolute path as it appears in the editor; `line0Based` is the cursor line.
   */
  getCachedBlame(fsPath: string, line0Based: number): LineBlame | undefined {
    const key = `${normalizedFsPath(fsPath)}\n${String(line0Based)}`;
    let best: CacheEntry | undefined;
    let bestTick = -1;
    for (const [cacheKey, entry] of this.cache.entries()) {
      if (cacheKey.startsWith(`${key}\n`) && entry.tick > bestTick) {
        bestTick = entry.tick;
        best = entry;
      }
    }
    // A null marker (empty commitId) means git could not blame this line.
    if (best === undefined || best.blame.commitId === NULL_BLAME_PLACEHOLDER) {
      return undefined;
    }
    return best.blame;
  }

  private schedule(): void {
    if (this.disposed) {
      return;
    }
    if (this.pending !== undefined) {
      clearTimeout(this.pending);
    }
    this.pending = setTimeout(() => {
      this.pending = undefined;
      void this.evaluate();
    }, this.debounceMs);
  }

  /**
   * An edit at or above the decorated line replaces that line's content or
   * shifts its position, so the painted annotation no longer describes the
   * line it sits on: clear it synchronously (the decoration range VS Code
   * tracked through the edit can collapse to the wrong spot) and recompute
   * for the current cursor. Edits below the line, or in other documents,
   * leave the annotation valid. While the buffer is dirty, every edit to
   * the active document purges its cached blame (any line may have shifted)
   * and stamps the unsaved-note clock.
   */
  private handleDocumentChanged(event?: unknown): void {
    if (this.disposed) {
      return;
    }
    const info = event as
      | {
          document?: { uri?: { fsPath?: string } };
          contentChanges?: Array<{ range?: { start?: { line?: number } } }>;
        }
      | undefined;
    const changedFs = info?.document?.uri?.fsPath;
    if (changedFs === undefined) {
      return;
    }
    const changedKey = normalizedFsPath(changedFs);
    const active = this.deps.getActiveEditor();
    const touchesActiveDocument =
      active !== undefined &&
      changedKey === normalizedFsPath(active.document.uri.fsPath);
    if (touchesActiveDocument) {
      this.lastEditAtMs = this.nowMs();
      if (active.document.isDirty) {
        this.purgeCacheFor(changedKey);
      }
    }
    const decorated = this.lastDecorated;
    const line = this.lastDecoratedLine;
    if (decorated !== undefined && line !== undefined) {
      if (changedKey !== normalizedFsPath(decorated.document.uri.fsPath)) {
        return;
      }
      const touchesDecoratedLine = (info?.contentChanges ?? []).some(
        (change) => (change.range?.start?.line ?? Number.MAX_SAFE_INTEGER) <= line,
      );
      if (!touchesDecoratedLine) {
        return;
      }
      this.deps.applyDecorations(decorated, this.decorationType, []);
      this.lastDecorated = undefined;
      this.lastDecoratedLine = undefined;
      this.purgeCacheFor(changedKey);
      this.schedule();
      return;
    }
    if (touchesActiveDocument) {
      this.schedule();
    }
  }

  /**
   * Saving flips `isDirty` but VS Code does not guarantee a document-change
   * event for every save; the save event is the reliable recovery signal for
   * an annotation that is currently suppressed by the dirty gate. It also
   * recovers a live unsaved note: the buffer just became clean, so the note
   * no longer describes the line and must be recomputed.
   */
  private handleDocumentSaved(document?: unknown): void {
    if (this.disposed) {
      return;
    }
    const info = document as { uri?: { fsPath?: string } } | undefined;
    const savedFs = info?.uri?.fsPath;
    if (savedFs === undefined) {
      return;
    }
    const savedKey = normalizedFsPath(savedFs);
    const decorated = this.lastDecorated;
    if (decorated !== undefined && savedKey !== normalizedFsPath(decorated.document.uri.fsPath)) {
      return;
    }
    // A save invalidates every cached line of the saved document: line
    // numbers may have shifted while dirty, and VS Code may not deliver a
    // document-change event for the save at all. Purge unconditionally and
    // let the debounced re-evaluation repaint.
    this.paintedUnsaved = false;
    this.purgeCacheFor(savedKey);
    this.schedule();
  }

  private purgeCacheFor(normalizedKey: string): void {
    for (const cacheKey of [...this.cache.keys()]) {
      if (cacheKey.startsWith(`${normalizedKey}\n`)) {
        this.cache.delete(cacheKey);
      }
    }
  }

  private isEligible(editor: TextEditorLike): boolean {
    const document = editor.document;
    if (document.uri.scheme !== 'file') {
      return false;
    }
    if (document.isUntitled) {
      return false;
    }
    if (document.getText().length > this.maxFileChars) {
      return false;
    }
    return true;
  }

  /**
   * Shared enabled/conflict gate: false when nothing may render. The ask
   * flow may persist `defer`; the caller re-reads the mode through this
   * gate so the choice is honored immediately.
   */
  private async passesRenderGate(): Promise<boolean> {
    const enabled = this.deps.getEnabled();
    const mode = this.deps.getConflictMode();
    const conflict = this.deps.detectConflict();
    if (!enabled || !shouldRenderBlame(enabled, mode, conflict)) {
      return false;
    }
    if (mode === 'ask' && conflict && !this.askedThisSession) {
      this.askedThisSession = true;
      await this.deps.askConflict();
      if (!shouldRenderBlame(enabled, this.deps.getConflictMode(), conflict)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Resolve the repo-relative path, blame one disk line, cache and render.
   * Shared by the clean path and the mapped-dirty path.
   */
  private async blameAndRender(
    fsPath: string,
    line1Based: number,
    cursorLine: number,
    requestId: number,
    apply: (options: DecorationOptionsLike[]) => void,
  ): Promise<void> {
    const repoRoot = await this.deps.resolveRepo([fsPath]);
    if (repoRoot === null) {
      apply([]);
      return;
    }
    let relative: string;
    try {
      relative = path.relative(repoRoot, fsPath);
    } catch {
      apply([]);
      return;
    }
    if (relative === '' || relative.startsWith('..')) {
      apply([]);
      return;
    }
    const gitPath = relative.replace(/\\/g, '/');
    const blame = await this.deps.blameService.blameLine(repoRoot, gitPath, line1Based);
    // A stale response (a newer selection already applied) is dropped
    // entirely, including its cache write.
    if (requestId < this.appliedRequestSeq) {
      return;
    }
    const cacheKey = `${normalizedFsPath(fsPath)}\n${String(cursorLine)}\n`;
    if (blame === null) {
      this.cache.set(`${cacheKey}null`, {
        blame: {
          commitId: NULL_BLAME_PLACEHOLDER,
          authorName: '',
          authorTimeUnix: NaN,
          summary: '',
          uncommitted: false,
          unsaved: false,
        },
        tick: requestId,
      });
      apply([]);
      return;
    }
    this.cache.set(cacheKey, { blame, tick: requestId });
    apply([
      {
        line0Based: cursorLine,
        contentText: formatBlameAnnotation(
          blame.authorName,
          blame.authorTimeUnix,
          this.nowMs(),
          this.deps.getLocale(),
          blame.summary,
        ),
      },
    ]);
  }

  /**
   * Dirty-buffer evaluation: map buffer lines onto the on-disk file so
   * untouched lines keep their real blame and edited lines show the
   * unsaved note. Read/mapping failures fall back to whole-file
   * suppression rather than risking misattribution.
   */
  private async evaluateDirty(
    editor: TextEditorLike,
    fsPath: string,
    requestId: number,
    apply: (options: DecorationOptionsLike[]) => void,
  ): Promise<void> {
    const diskText = await this.deps.readDiskFile(fsPath);
    if (diskText === null) {
      apply([]);
      return;
    }
    const mapping = mapBufferLinesToDisk(diskText, editor.document.getText());
    if (mapping === null) {
      apply([]);
      return;
    }
    this.lastDirtyMap = { key: normalizedFsPath(fsPath), mapping };
    const cursorLine = editor.selection.active.line;
    const diskLine = mapping[cursorLine] ?? null;
    this.paintedUnsavedNow = diskLine === null;
    if (diskLine === null) {
      const editedAtSec = Math.floor((this.lastEditAtMs ?? this.nowMs()) / 1000);
      apply([
        {
          line0Based: cursorLine,
          contentText: formatBlameAnnotation(
            UNSAVED_BLAME_AUTHOR,
            editedAtSec,
            this.nowMs(),
            this.deps.getLocale(),
            UNSAVED_BLAME_SUMMARY,
          ),
        },
      ]);
      return;
    }
    await this.blameAndRender(fsPath, diskLine + 1, cursorLine, requestId, apply);
  }

  /**
   * Live "unsaved changes" record for the hover provider: only for the
   * active dirty document's cursor line when that line maps to no disk
   * line. Never cached — the state changes on every keystroke.
   */
  getUnsavedBlame(fsPath: string, line0Based: number): LineBlame | undefined {
    const active = this.deps.getActiveEditor();
    if (active === undefined || !active.document.isDirty) {
      return undefined;
    }
    const key = normalizedFsPath(active.document.uri.fsPath);
    if (key !== normalizedFsPath(fsPath)) {
      return undefined;
    }
    if (this.lastDirtyMap === undefined || this.lastDirtyMap.key !== key) {
      return undefined;
    }
    if (this.lastDirtyMap.mapping[line0Based] !== null) {
      return undefined;
    }
    if (active.selection.active.line !== line0Based) {
      return undefined;
    }
    return {
      commitId: '',
      authorName: UNSAVED_BLAME_AUTHOR,
      authorTimeUnix: Math.floor((this.lastEditAtMs ?? this.nowMs()) / 1000),
      summary: UNSAVED_BLAME_SUMMARY,
      uncommitted: false,
      unsaved: true,
    };
  }

  private async evaluate(): Promise<void> {
    const requestId = ++this.requestSeq;
    this.paintedUnsavedNow = false;
    // Paints are only ever applied to the editor this request was computed
    // for; a mid-request editor switch is handled by the newer request.
    const startFsPath = this.deps.getActiveEditor()?.document.uri.fsPath;

    const apply = (options: DecorationOptionsLike[]): void => {
      if (this.disposed || requestId < this.appliedRequestSeq) {
        return;
      }
      this.appliedRequestSeq = Math.max(this.appliedRequestSeq, requestId);
      const current = this.deps.getActiveEditor();
      if (current === undefined) {
        // Focus left text editors (webview, sidebar): hide the annotation on
        // the editor that still shows it instead of leaving it painted.
        if (this.lastDecorated !== undefined) {
          this.deps.applyDecorations(this.lastDecorated, this.decorationType, []);
          this.lastDecorated = undefined;
          this.lastDecoratedLine = undefined;
        }
        return;
      }
      if (
        options.length > 0 &&
        startFsPath !== undefined &&
        current.document.uri.fsPath !== startFsPath
      ) {
        return;
      }
      if (this.lastDecorated !== undefined && this.lastDecorated !== current) {
        this.deps.applyDecorations(this.lastDecorated, this.decorationType, []);
      }
      this.deps.applyDecorations(current, this.decorationType, options);
      this.lastDecorated = options.length > 0 ? current : undefined;
      this.lastDecoratedLine = options.length > 0 ? options[0].line0Based : undefined;
      this.paintedUnsaved = options.length > 0 && this.paintedUnsavedNow;
    };

    try {
      const editor = this.deps.getActiveEditor();
      if (editor === undefined || !this.isEligible(editor)) {
        apply([]);
        return;
      }
      if (!(await this.passesRenderGate())) {
        apply([]);
        return;
      }
      const fsPath = editor.document.uri.fsPath;
      if (editor.document.isDirty) {
        await this.evaluateDirty(editor, fsPath, requestId, apply);
        return;
      }
      this.lastDirtyMap = undefined;
      await this.blameAndRender(
        fsPath,
        editor.selection.active.line + 1,
        editor.selection.active.line,
        requestId,
        apply,
      );
    } catch {
      apply([]);
    }
  }
}
