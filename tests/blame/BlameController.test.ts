import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BlameController, type BlameControllerDeps } from '../../src/blame/BlameController';
import { formatBlameAnnotation } from '../../src/blame/relativeTime';
import type { LineBlame } from '../../src/blame/parseBlamePorcelain';

const COMMIT_ID = 'a'.repeat(40);
const NOW_MS = 1_795_324_800_000; // 2026-10-29T00:00:00Z

function makeBlame(overrides: Partial<LineBlame> = {}): LineBlame {
  return {
    commitId: COMMIT_ID,
    authorName: 'dybai',
    authorTimeUnix: 1000,
    summary: 'feat: thing',
    uncommitted: false,
    unsaved: false,
    ...overrides,
  };
}

type EditorFixture = {
  document: {
    uri: { scheme: string; fsPath: string };
    isUntitled: boolean;
    isDirty: boolean;
    getText: () => string;
  };
  selection: { active: { line: number; character: number } };
};

type Harness = {
  /** Calls recorded as (editor, type, options) from the injected applyDecorations. */
  applied: Array<[unknown, unknown, unknown[]]>;
  blameLine: ReturnType<typeof vi.fn>;
  askConflict: ReturnType<typeof vi.fn>;
  fireSelection: () => void;
  fireActiveEditor: () => void;
  fireDocumentChange: (event?: unknown) => void;
  fireSave: (document?: unknown) => void;
  controller: BlameController;
};

function makeEditor(
  overrides: {
    uri?: { scheme: string; fsPath: string };
    isUntitled?: boolean;
    textLength?: number;
    line?: number;
    isDirty?: boolean;
  } = {},
): EditorFixture {
  const uri = overrides.uri ?? { scheme: 'file', fsPath: 'D:/repo/src/file.ts' };
  return {
    document: {
      uri,
      isUntitled: overrides.isUntitled ?? false,
      isDirty: overrides.isDirty ?? false,
      getText: () => 'x'.repeat(overrides.textLength ?? 10),
    },
    selection: { active: { line: overrides.line ?? 2, character: 0 } },
  };
}

function makeHarness(
  blameResult: LineBlame | null = makeBlame(),
  overrides: Partial<BlameControllerDeps> = {},
): Harness {
  const applied: Array<[unknown, unknown, unknown[]]> = [];
  const selectionHandlers: Array<() => void> = [];
  const activeHandlers: Array<() => void> = [];
  const documentHandlers: Array<(event?: unknown) => void> = [];
  const saveHandlers: Array<(document?: unknown) => void> = [];
  const blameLine = vi.fn(async () => blameResult);

  const deps: BlameControllerDeps = {
    blameService: { blameLine, commitDetails: vi.fn(async () => null) },
    resolveRepo: vi.fn(async () => 'D:/repo'),
    getLocale: () => 'en',
    getEnabled: () => true,
    getConflictMode: () => 'ask',
    detectConflict: () => false,
    askConflict: vi.fn(async () => {}),
    onDidChangeTextEditorSelection: (handler) => {
      selectionHandlers.push(handler);
    },
    onDidChangeActiveTextEditor: (handler) => {
      activeHandlers.push(handler);
    },
    onDidChangeTextDocument: (handler) => {
      documentHandlers.push(handler);
    },
    onDidSaveTextDocument: (handler) => {
      saveHandlers.push(handler);
    },
    createDecorationType: vi.fn(() => ({ key: 'decoration', dispose: () => {} })),
    applyDecorations: vi.fn((editor, type, options) => {
      applied.push([editor, type, options]);
    }),
    getActiveEditor: () => makeEditor(),
    nowMs: () => NOW_MS,
    debounceMs: 0,
  };
  // Merge after defaults so e.g. a custom blameService replaces the whole dep.
  const mergedDeps: BlameControllerDeps = { ...deps, ...overrides };

  const controller = new BlameController(mergedDeps);
  controller.activate();

  return {
    applied,
    blameLine: mergedDeps.blameService.blameLine as unknown as ReturnType<typeof vi.fn>,
    askConflict: mergedDeps.askConflict as ReturnType<typeof vi.fn>,
    fireSelection: () => {
      for (const handler of selectionHandlers) handler();
    },
    fireActiveEditor: () => {
      for (const handler of activeHandlers) handler();
    },
    fireDocumentChange: (event?: unknown) => {
      for (const handler of documentHandlers) handler(event);
    },
    fireSave: (document?: unknown) => {
      for (const handler of saveHandlers) handler(document);
    },
    controller,
  };
}

function flushMicrotasks(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function lastAppliedOptions(harness: Harness): unknown[] {
  const last = harness.applied[harness.applied.length - 1];
  return last !== undefined ? last[2] : [];
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('BlameController', () => {
  it('clears decorations when disabled', async () => {
    const h = makeHarness(makeBlame(), { getEnabled: () => false });
    h.fireSelection();
    await flushMicrotasks();
    expect(h.applied.length).toBeGreaterThanOrEqual(1);
    expect(lastAppliedOptions(h)).toEqual([]);
  });

  it('clears decorations when the file is not eligible (no editor, untitled, non-file, too large)', async () => {
    const base = makeHarness();
    base.fireSelection();
    await flushMicrotasks();
    expect(base.blameLine).toHaveBeenCalledTimes(1);

    const cases: Array<{ overrides: Partial<BlameControllerDeps> }> = [
      {
        overrides: {
          getActiveEditor: () => undefined, // no active editor → nothing to clear
        },
      },
      {
        overrides: {
          getActiveEditor: () =>
            makeEditor({
              uri: { scheme: 'untitled', fsPath: 'D:/repo/x.ts' },
              isUntitled: true,
            }),
        },
      },
      {
        overrides: {
          getActiveEditor: () =>
            makeEditor({
              uri: { scheme: 'https', fsPath: 'example.com/x.ts' },
            }),
        },
      },
      {
        overrides: {
          maxFileChars: 100,
          getActiveEditor: () => makeEditor({ textLength: 101 }),
        },
      },
    ];

    for (const { overrides } of cases) {
      const h = makeHarness(undefined, overrides);
      h.fireSelection();
      await flushMicrotasks();
      if (overrides.getActiveEditor === undefined && h.applied.length === 0) {
        // covered by the first case below; keep going
      }
      if (h.applied.length > 0) {
        expect(lastAppliedOptions(h)).toEqual([]);
      }
      expect(h.blameLine).not.toHaveBeenCalled();
    }
  });

  it('shows a decoration matching formatBlameAnnotation when blame hits', async () => {
    const blame = makeBlame({ authorName: 'Ann', authorTimeUnix: 0 });
    const h = makeHarness(blame);
    h.fireSelection();
    await flushMicrotasks();
    expect(h.applied.length).toBe(1);
    const options = lastAppliedOptions(h) as Array<{
      line0Based: number;
      contentText: string;
    }>;
    expect(options).toHaveLength(1);
    expect(options[0].line0Based).toBe(2);
    expect(options[0].contentText).toBe(
      formatBlameAnnotation('Ann', 0, NOW_MS, 'en', blame.summary),
    );
  });

  it('renders an uncommitted blame entry through the normal pipeline and caches it', async () => {
    const blame = makeBlame({
      commitId: '0'.repeat(40),
      authorName: 'You',
      authorTimeUnix: Math.floor(NOW_MS / 1000) - 5,
      summary: 'Uncommitted changes',
      uncommitted: true,
    });
    const h = makeHarness(blame);
    h.fireSelection();
    await flushMicrotasks();
    const options = lastAppliedOptions(h) as Array<{
      line0Based: number;
      contentText: string;
    }>;
    expect(options).toHaveLength(1);
    expect(options[0].contentText).toBe(
      formatBlameAnnotation('You', blame.authorTimeUnix, NOW_MS, 'en', 'Uncommitted changes'),
    );
    const cached = h.controller.getCachedBlame('D:/repo/src/file.ts', 2);
    expect(cached?.uncommitted).toBe(true);
    expect(cached?.commitId).toBe('0'.repeat(40));
  });

  it('only applies the latest request when selections change rapidly (debounce + request id)', async () => {
    let resolveStale: ((value: LineBlame | null) => void) | undefined;
    const pending: Array<Promise<LineBlame | null>> = [];
    const blameLine = vi.fn((_repoRoot: string, _file: string, _line: number) => {
      if (pending.length === 0) {
        const p = Promise.resolve(makeBlame({ authorName: 'firstAuthor' }));
        pending.push(p);
        return p;
      }
      if (pending.length === 1) {
        const p = new Promise<LineBlame | null>((resolve) => {
          resolveStale = resolve;
        });
        pending.push(p);
        return p;
      }
      const p = Promise.resolve(makeBlame({ authorName: 'latestAuthor' }));
      pending.push(p);
      return p;
    });
    const h = makeHarness(makeBlame(), {
      blameService: {
        blameLine,
        commitDetails: vi.fn(async () => null),
      },
      // The real activeTextEditor object is stable while focus is unchanged;
      // a fresh editor per call would look like an editor switch and add a
      // clear call (see 'clears the previous editor before painting').
      getActiveEditor: () => active,
    });
    const active = makeEditor();

    // First selection: resolves and applies.
    h.fireSelection();
    await flushMicrotasks();
    expect(pending.length).toBe(1);
    expect(h.applied.length).toBe(1);
    expect(lastDecorationText(h)).toContain('firstAuthor');

    // Second selection: blame pending.
    h.fireSelection();
    await flushMicrotasks();
    expect(pending.length).toBe(2);
    expect(h.applied.length).toBe(1);

    // Third selection arrives: the second request is now stale.
    h.fireSelection();
    await flushMicrotasks();
    expect(pending.length).toBe(3);
    expect(h.applied.length).toBe(2);
    expect(lastDecorationText(h)).toContain('latestAuthor');

    // The stale second request settles last but must not override the third.
    if (resolveStale) {
      resolveStale(makeBlame({ authorName: 'staleAuthor' }));
    }
    await pending[1];
    await flushMicrotasks();
    expect(h.applied.length).toBe(2);
    expect(lastDecorationText(h)).toContain('latestAuthor');
    expect(lastDecorationText(h)).not.toContain('staleAuthor');
  });

  it('asks about the GitLens conflict once per session and only when it actually conflicts', async () => {
    const conflict = { getConflictMode: () => 'ask' as const, detectConflict: () => true };
    const h = makeHarness(makeBlame(), conflict);
    h.fireSelection();
    await flushMicrotasks();
    expect(h.askConflict).toHaveBeenCalledTimes(1);
    // Render still happens in ask mode when conflicting.
    expect(h.applied.length).toBe(1);

    h.fireSelection();
    await flushMicrotasks();
    expect(h.askConflict).toHaveBeenCalledTimes(1);

    // A fresh controller (new session) asks again.
    const h2 = makeHarness(makeBlame(), conflict);
    h2.fireSelection();
    await flushMicrotasks();
    expect(h2.askConflict).toHaveBeenCalledTimes(1);

    // No conflict → never asks.
    const h3 = makeHarness(makeBlame(), {
      getConflictMode: () => 'ask',
      detectConflict: () => false,
    });
    h3.fireSelection();
    await flushMicrotasks();
    expect(h3.askConflict).not.toHaveBeenCalled();
  });

  it('defers to GitLens when mode is defer and conflict exists', async () => {
    const h = makeHarness(makeBlame(), {
      getConflictMode: () => 'defer',
      detectConflict: () => true,
    });
    h.fireSelection();
    await flushMicrotasks();
    expect(h.applied.length).toBe(1);
    expect(lastAppliedOptions(h)).toEqual([]);
    expect(h.blameLine).not.toHaveBeenCalled();
  });

  it('exposes the cached blame for the hover provider', async () => {
    const h = makeHarness(makeBlame());
    h.fireSelection();
    await flushMicrotasks();
    expect(h.controller.getCachedBlame('D:/repo/src/file.ts', 2)).toEqual(makeBlame());
    expect(h.controller.getCachedBlame('D:/repo/src/other.ts', 2)).toBeUndefined();
  });

  it('hides the annotation when focus leaves text editors', async () => {
    let active: ReturnType<typeof makeEditor> | undefined = makeEditor();
    const h = makeHarness(makeBlame(), { getActiveEditor: () => active });
    h.fireSelection();
    await flushMicrotasks();
    expect(h.applied.length).toBe(1);
    const paintedEditor = h.applied[0]![0];
    active = undefined;
    h.fireActiveEditor();
    await flushMicrotasks();
    expect(h.applied.length).toBe(2);
    const [clearEditor, , clearOptions] = h.applied[1]!;
    expect(clearEditor).toBe(paintedEditor);
    expect(clearOptions).toEqual([]);
  });

  it('clears the previous editor before painting a newly focused one', async () => {
    let active: ReturnType<typeof makeEditor> | undefined = makeEditor();
    const h = makeHarness(makeBlame(), { getActiveEditor: () => active });
    h.fireSelection();
    await flushMicrotasks();
    const editorA = h.applied[0]![0];
    active = makeEditor({ uri: { scheme: 'file', fsPath: 'D:/repo/src/other.ts' } });
    h.fireSelection();
    await flushMicrotasks();
    expect(h.applied.length).toBe(3);
    const [clearEditor, , clearOptions] = h.applied[1]!;
    expect(clearEditor).toBe(editorA);
    expect(clearOptions).toEqual([]);
    const [, , paintOptions] = h.applied[2]!;
    expect((paintOptions as unknown[]).length).toBe(1);
  });

  describe('document-change invalidation', () => {
    const changeEvent = (overrides: { fsPath?: string; startLine?: number } = {}): unknown => ({
      document: { uri: { fsPath: overrides.fsPath ?? 'D:/repo/src/file.ts' } },
      contentChanges: [{ range: { start: { line: overrides.startLine ?? 2 } } }],
    });

    it('clears immediately and recomputes when an edit touches the decorated line', async () => {
      const h = makeHarness(makeBlame());
      h.fireSelection();
      await flushMicrotasks();
      const paintedEditor = h.applied[0]![0];
      expect(lastAppliedOptions(h)).toHaveLength(1);

      // Edit ON the decorated line (line 2), cursor not moved: no selection event.
      h.fireDocumentChange(changeEvent({ startLine: 2 }));

      // Cleared synchronously, before the debounce window elapses.
      const [clearEditor, , clearOptions] = h.applied[1]!;
      expect(clearEditor).toBe(paintedEditor);
      expect(clearOptions).toEqual([]);

      await flushMicrotasks();
      expect(h.blameLine).toHaveBeenCalledTimes(2);
      expect(h.applied.length).toBe(3);
      expect(lastAppliedOptions(h)).toHaveLength(1);
    });

    it('clears immediately and recomputes when an edit above shifts the decorated line', async () => {
      const h = makeHarness(makeBlame());
      h.fireSelection();
      await flushMicrotasks();
      expect(h.applied.length).toBe(1);

      h.fireDocumentChange(changeEvent({ startLine: 1 }));
      expect(h.applied.length).toBe(2);
      expect(lastAppliedOptions(h)).toEqual([]);

      await flushMicrotasks();
      expect(h.blameLine).toHaveBeenCalledTimes(2);
      expect(lastAppliedOptions(h)).toHaveLength(1);
    });

    it('keeps the decoration when the edit is below the decorated line', async () => {
      const h = makeHarness(makeBlame());
      h.fireSelection();
      await flushMicrotasks();
      expect(h.applied.length).toBe(1);

      h.fireDocumentChange(changeEvent({ startLine: 3 }));

      expect(h.applied.length).toBe(1);
      expect(h.blameLine).toHaveBeenCalledTimes(1);
    });

    it('keeps the decoration when a different document changes', async () => {
      const h = makeHarness(makeBlame());
      h.fireSelection();
      await flushMicrotasks();
      expect(h.applied.length).toBe(1);

      h.fireDocumentChange(changeEvent({ fsPath: 'D:/repo/src/other.ts' }));

      expect(h.applied.length).toBe(1);
      expect(h.blameLine).toHaveBeenCalledTimes(1);
    });

    it('ignores malformed events instead of clearing', async () => {
      const h = makeHarness(makeBlame());
      h.fireSelection();
      await flushMicrotasks();
      expect(h.applied.length).toBe(1);

      h.fireDocumentChange({ document: { uri: { fsPath: 'D:/repo/src/file.ts' } } });

      expect(h.applied.length).toBe(1);
      expect(h.blameLine).toHaveBeenCalledTimes(1);
    });

    it('suppresses blame while the buffer is dirty and recovers on save', async () => {
      let dirty = true;
      const h = makeHarness(makeBlame(), {
        getActiveEditor: () => makeEditor({ isDirty: dirty }),
      });
      h.fireSelection();
      await flushMicrotasks();
      expect(h.blameLine).not.toHaveBeenCalled();
      expect(lastAppliedOptions(h)).toEqual([]);

      // Saving flips isDirty and fires a document change; cursor does not move.
      dirty = false;
      h.fireDocumentChange(changeEvent({ startLine: 2 }));
      await flushMicrotasks();

      expect(h.blameLine).toHaveBeenCalledTimes(1);
      expect(lastAppliedOptions(h)).toHaveLength(1);
    });

    it('purges the file cache when an edit invalidates the annotation', async () => {
      const h = makeHarness(makeBlame());
      h.fireSelection();
      await flushMicrotasks();
      expect(h.controller.getCachedBlame('D:/repo/src/file.ts', 2)).toBeDefined();

      h.fireDocumentChange(changeEvent({ startLine: 2 }));

      expect(h.controller.getCachedBlame('D:/repo/src/file.ts', 2)).toBeUndefined();

      await flushMicrotasks();
      expect(h.controller.getCachedBlame('D:/repo/src/file.ts', 2)).toBeDefined();
    });

    it('matches documents case-insensitively when invalidating', async () => {
      const h = makeHarness(makeBlame());
      h.fireSelection();
      await flushMicrotasks();
      expect(h.applied.length).toBe(1);

      h.fireDocumentChange(changeEvent({ fsPath: 'D:/repo/src/FILE.TS', startLine: 2 }));

      expect(h.applied.length).toBe(2);
      expect(lastAppliedOptions(h)).toEqual([]);
    });

    it('invalidates when any change in a multi-change event touches the line', async () => {
      const h = makeHarness(makeBlame());
      h.fireSelection();
      await flushMicrotasks();
      expect(h.applied.length).toBe(1);

      h.fireDocumentChange({
        document: { uri: { fsPath: 'D:/repo/src/file.ts' } },
        contentChanges: [
          { range: { start: { line: 10 } } },
          { range: { start: { line: 1 } } },
        ],
      });

      expect(h.applied.length).toBe(2);
      expect(lastAppliedOptions(h)).toEqual([]);
    });

    it('resolves hover cache hits case-insensitively', async () => {
      const h = makeHarness(makeBlame());
      h.fireSelection();
      await flushMicrotasks();
      expect(h.controller.getCachedBlame('D:/repo/src/FILE.TS', 2)).toEqual(makeBlame());
    });

    it('recovers via save event even when no document change fires', async () => {
      let dirty = true;
      const h = makeHarness(makeBlame(), {
        getActiveEditor: () => makeEditor({ isDirty: dirty }),
      });
      h.fireSelection();
      await flushMicrotasks();
      expect(h.blameLine).not.toHaveBeenCalled();

      // Save: isDirty flips but VS Code may not deliver a document-change
      // event; onDidSaveTextDocument is the guaranteed signal.
      dirty = false;
      h.fireSave({ uri: { fsPath: 'D:/repo/src/file.ts' } });
      await flushMicrotasks();

      expect(h.blameLine).toHaveBeenCalledTimes(1);
      expect(lastAppliedOptions(h)).toHaveLength(1);
    });
  });
});

function lastDecorationText(harness: Harness): string {
  const options = lastAppliedOptions(harness) as Array<{
    contentText: string;
  }>;
  return options.length > 0 ? options[0].contentText : '';
}
