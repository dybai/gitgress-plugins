import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const src = readFileSync('src/extension.ts', 'utf8');

describe('blame hover render gate wiring', () => {
  it('gates the hover provider with the same render predicate as the annotation', () => {
    expect(src).toMatch(
      /shouldShow:\s*renderGate,/,
    );
  });

  it('builds the render gate from the shared shouldRenderBlame predicate', () => {
    expect(src).toMatch(
      /const renderGate = \(\): boolean =>\s*shouldRenderBlame\(\s*blameDeps\.getEnabled\(\),\s*blameDeps\.getConflictMode\(\),\s*blameDeps\.detectConflict\(\),\s*\);/,
    );
  });

  it('clears the cached blame when the render gate turns off', () => {
    expect(src).toContain('blameController.clearBlameCache()');
  });
});
