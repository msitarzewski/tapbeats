import type { Piece } from '@/types/resonance';

import { decodePiece, encodePiece } from './codec';

/**
 * Links look like `https://host/#b=<piece>`.
 *
 * Everything after `#` stays in the browser: it is never part of the request, so the sound of
 * someone's desk reaches neither our server nor its logs, nor the Referer header. The root path
 * is used rather than `/play` because it is the one page any static host serves without rewrite
 * rules, and the service worker already has it offline.
 */
const KEY = 'b';

export function pieceUrl(piece: Piece, origin: string): string {
  const code = encodePiece(piece);
  // Chat apps often leave a trailing - or _ out of the link they detect, so never end on one
  const guard = /[-_]$/.test(code) ? '&z' : '';
  return `${origin.replace(/[/#?]+$/, '')}/#${KEY}=${code}${guard}`;
}

/** The shared piece in this address, or null if there is none or it is damaged. Never throws. */
export function pieceFromLocation(location: { readonly hash: string }): Piece | null {
  for (const field of location.hash.replace(/^#/, '').split('&', 8)) {
    if (field.startsWith(`${KEY}=`)) return decodePiece(field.slice(KEY.length + 1));
  }
  return null;
}
