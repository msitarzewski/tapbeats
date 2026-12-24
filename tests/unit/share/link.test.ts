import { describe, expect, it } from 'vitest';

import { encodePiece } from '@/share/codec';
import { pieceFromLocation, pieceUrl } from '@/share/link';
import type { Piece } from '@/types/resonance';

import { drums, KIT } from '../audio/band/grooves';

const makePiece = (seed: number): Piece => ({
  title: 'Mug',
  voices: KIT,
  loop: drums(['X...x...X.......', '....X.......X...']),
  tightness: 0.5,
  band: { parts: ['lead'], seed },
});

describe('share links', () => {
  it('keeps the piece in the fragment, where no server sees it', () => {
    const url = new URL(pieceUrl(makePiece(1), 'https://example.com'));
    expect(url.pathname + url.search).toBe('/');
    expect(url.hash).toContain(encodePiece(makePiece(1)));
    expect(pieceUrl(makePiece(1), 'https://example.com/')).toBe(url.href);
  });

  it('round-trips, and never ends on a character chat apps drop from links', () => {
    let guarded = 0;
    for (let seed = 0; seed < 300; seed++) {
      const url = pieceUrl(makePiece(seed), 'https://example.com');
      expect(url).toMatch(/[A-Za-z0-9]$/);
      if (url.endsWith('&z')) guarded++;
      expect(pieceFromLocation(new URL(url))?.band.seed).toBe(seed);
    }
    expect(guarded).toBeGreaterThan(0);
  });

  it('answers null to anything else', () => {
    for (const hash of ['', '#', '#b=', '#b', '#about', '#b=%%%', '#x=1&b=nope', '#'.repeat(50)]) {
      expect(pieceFromLocation({ hash })).toBeNull();
    }
  });
});
