import { beforeEach, describe, expect, it } from 'vitest';

import { DEMO_PIECES } from '@/audio/live/demoPieces';
import { encodePiece } from '@/share/codec';
import {
  keepOnShelf,
  readDraft,
  readShelf,
  removeFromShelf,
  shelveDraft,
  writeDraft,
} from '@/state/shelf';

const codes = DEMO_PIECES.map((piece) => encodePiece(piece));
const first = codes[0] ?? '';
const second = codes[1] ?? '';

describe('shelf', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('returns saved pieces newest first', () => {
    keepOnShelf(first, 1);
    keepOnShelf(second, 2);
    expect(readShelf().map((e) => e.piece.title)).toEqual([
      DEMO_PIECES[1]?.title,
      DEMO_PIECES[0]?.title,
    ]);
  });

  it('does not duplicate a piece saved twice', () => {
    keepOnShelf(first, 1);
    keepOnShelf(first, 5);
    expect(readShelf()).toHaveLength(1);
    expect(readShelf()[0]?.savedAt).toBe(5);
  });

  it('removes one piece and leaves the rest', () => {
    keepOnShelf(first, 1);
    keepOnShelf(second, 2);
    removeFromShelf(second);
    expect(readShelf().map((e) => e.code)).toEqual([first]);
  });

  it('survives damaged storage', () => {
    localStorage.setItem('tapbeats-shelf', '{not json');
    expect(readShelf()).toEqual([]);
    localStorage.setItem('tapbeats-shelf', '[{"code":"zzz","savedAt":1},7]');
    expect(readShelf()).toEqual([]);
  });
});

describe('draft', () => {
  it('comes back as it was, and can be cleared', () => {
    const [piece] = DEMO_PIECES;
    if (piece === undefined) throw new Error('no demo piece');
    writeDraft(piece);
    expect(readDraft()?.title).toBe(piece.title);
    expect(readDraft()?.loop.hits).toHaveLength(piece.loop.hits.length);
    writeDraft(null);
    expect(readDraft()).toBeNull();
  });

  it('moves to the shelf when another piece needs its place', () => {
    localStorage.clear();
    const [piece] = DEMO_PIECES;
    if (piece === undefined) throw new Error('no demo piece');
    writeDraft(piece);
    shelveDraft(7);
    expect(readDraft()).toBeNull();
    expect(readShelf().map((e) => e.code)).toEqual([first]);
  });

  it('stays put when the shelf is full, and pushes nothing off it', () => {
    const full = Array.from({ length: 60 }, (_, i) => ({ code: `old-${String(i)}`, savedAt: i }));
    localStorage.setItem('tapbeats-shelf', JSON.stringify(full));
    const [piece] = DEMO_PIECES;
    if (piece === undefined) throw new Error('no demo piece');
    writeDraft(piece);
    shelveDraft(99);
    expect(readDraft()?.title).toBe(piece.title);
    expect(JSON.parse(localStorage.getItem('tapbeats-shelf') ?? '[]')).toHaveLength(60);
  });
});
