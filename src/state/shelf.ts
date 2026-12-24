import { decodePiece, encodePiece } from '@/share/codec';
import type { Piece } from '@/types/resonance';

const KEY = 'tapbeats-shelf';
const DRAFT_KEY = 'tapbeats-draft';
const MAX_ITEMS = 60;

export interface ShelfItem {
  /** The encoded piece; also its identity */
  readonly code: string;
  readonly savedAt: number;
}

export interface ShelfEntry extends ShelfItem {
  readonly piece: Piece;
}

function isItem(value: unknown): value is ShelfItem {
  return (
    typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    typeof value.code === 'string' &&
    'savedAt' in value &&
    typeof value.savedAt === 'number'
  );
}

function readItems(): ShelfItem[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(isItem) : [];
  } catch {
    return [];
  }
}

/** Saved pieces, newest first. Entries that no longer decode are skipped, not deleted. */
export function readShelf(): ShelfEntry[] {
  return readItems().flatMap((item) => {
    const piece = decodePiece(item.code);
    return piece === null ? [] : [{ ...item, piece }];
  });
}

/** Returns false when the shelf is full or the browser refuses to store it. */
export function keepOnShelf(code: string, now: number): boolean {
  const others = readItems().filter((item) => item.code !== code);
  // Never push an old piece off the end without asking
  if (others.length >= MAX_ITEMS) return false;
  try {
    const items = [{ code, savedAt: now }, ...others];
    localStorage.setItem(KEY, JSON.stringify(items));
    return true;
  } catch {
    return false;
  }
}

export function removeFromShelf(code: string): void {
  localStorage.setItem(KEY, JSON.stringify(readItems().filter((item) => item.code !== code)));
}

/** The piece being played right now, so that leaving the page never loses it. */
export function readDraft(): Piece | null {
  try {
    return decodePiece(localStorage.getItem(DRAFT_KEY) ?? '');
  } catch {
    return null;
  }
}

export function writeDraft(piece: Piece | null): void {
  try {
    if (piece === null) localStorage.removeItem(DRAFT_KEY);
    else localStorage.setItem(DRAFT_KEY, encodePiece(piece));
  } catch {
    // Storage full or blocked: playing still works, and Save tells the player
  }
}

/** Make room for another piece: an unsaved one moves to the shelf instead of being lost. */
export function shelveDraft(now: number): void {
  const draft = readDraft();
  if (draft !== null && keepOnShelf(encodePiece(draft), now)) writeDraft(null);
}
