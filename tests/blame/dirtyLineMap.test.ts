import { describe, expect, it } from 'vitest';
import {
  DIRTY_MAP_CELL_BUDGET,
  mapBufferLinesToDisk,
} from '../../src/blame/dirtyLineMap';

describe('mapBufferLinesToDisk', () => {
  it('returns the identity mapping for identical text', () => {
    const text = ['a', 'b', 'c'].join('\n');
    expect(mapBufferLinesToDisk(text, text)).toEqual([0, 1, 2]);
  });

  it('maps lines below a top insertion with an offset', () => {
    const disk = ['a', 'b', 'c'].join('\n');
    const buffer = ['x', 'y', 'a', 'b', 'c'].join('\n');
    expect(mapBufferLinesToDisk(disk, buffer)).toEqual([null, null, 0, 1, 2]);
  });

  it('maps lines above a top deletion with an offset', () => {
    const disk = ['x', 'y', 'a', 'b'].join('\n');
    const buffer = ['a', 'b'].join('\n');
    expect(mapBufferLinesToDisk(disk, buffer)).toEqual([2, 3]);
  });

  it('marks an inline-modified line as unmapped', () => {
    const disk = ['a', 'b', 'c'].join('\n');
    const buffer = ['a', 'B!', 'c'].join('\n');
    expect(mapBufferLinesToDisk(disk, buffer)).toEqual([0, null, 2]);
  });

  it('handles mixed insertions and edits', () => {
    const disk = ['a', 'b', 'c', 'd'].join('\n');
    const buffer = ['a', 'i1', 'b', 'C!', 'd', 'i2'].join('\n');
    expect(mapBufferLinesToDisk(disk, buffer)).toEqual([
      0, null, 1, null, 3, null,
    ]);
  });

  it('maps every line of an empty buffer over a non-empty disk to null', () => {
    expect(mapBufferLinesToDisk(['a', 'b'].join('\n'), '')).toEqual([null]);
  });

  it('normalizes CRLF line endings before diffing', () => {
    const disk = 'a\r\nb\r\nc';
    const buffer = 'a\nb\nc';
    expect(mapBufferLinesToDisk(disk, buffer)).toEqual([0, 1, 2]);
  });

  it('returns null when the diff middle exceeds the cell budget', () => {
    const disk = Array.from(
      { length: Math.sqrt(DIRTY_MAP_CELL_BUDGET) + 100 },
      (_, i) => `d${i}`,
    ).join('\n');
    const buffer = Array.from(
      { length: Math.sqrt(DIRTY_MAP_CELL_BUDGET) + 100 },
      (_, i) => `b${i}`,
    ).join('\n');
    expect(mapBufferLinesToDisk(disk, buffer)).toBeNull();
  });
});
