import { useState } from 'react';

import { Icon } from '@/components/shared/Icon';
import { readShelf, removeFromShelf } from '@/state/shelf';
import type { Piece } from '@/types/resonance';

import styles from './PlayScreen.module.css';

export function ShelfPanel({ onOpen }: { onOpen: (piece: Piece) => void }) {
  const [items, setItems] = useState(readShelf);

  return (
    <section className={styles.sheet} aria-label="Saved pieces">
      <h2>Saved</h2>
      <p>
        {items.length === 0
          ? 'Nothing yet. When you like a loop, choose Save or share.'
          : 'Kept in this browser only.'}
      </p>
      <ul className={styles.stack}>
        {items.map(({ code, savedAt, piece }) => (
          <li key={code} className={styles.item}>
            <button
              type="button"
              className={styles.itemOpen}
              onClick={() => {
                onOpen(piece);
              }}
            >
              <strong>{piece.title}</strong>
              <span>
                {Math.round(piece.loop.bpm)} bpm, {piece.voices.length}{' '}
                {piece.voices.length === 1 ? 'sound' : 'sounds'},{' '}
                {new Date(savedAt).toLocaleDateString()}
              </span>
            </button>
            <button
              type="button"
              className={styles.link}
              aria-label={`Delete ${piece.title}`}
              onClick={() => {
                removeFromShelf(code);
                setItems(readShelf());
              }}
            >
              <Icon name="trash-2" size={18} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
