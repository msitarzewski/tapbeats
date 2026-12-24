import { describeBody } from '@/audio/listen/tapFeatures';
import type { LiveHit, LiveHitAudio } from '@/types/resonance';

/** A few minutes of tapping; still short enough to paste */
const MAX_LOGGED = 240;

interface Logged {
  readonly id: number;
  readonly time: number;
  readonly velocity: number;
  readonly attack: string;
  readonly first: number;
  body: string;
  echo: number;
  voice: number;
  sound: number;
  after: boolean;
}

/** Levels from -1 to 1 as two hex digits each: 00 is -1, 80 is 0, ff is 1 */
function pack(levels: Iterable<number>): string {
  return Array.from(levels, (level) => {
    const byte = Math.round(128 + 127 * Math.min(1, Math.max(-1, level)));
    return byte.toString(16).padStart(2, '0');
  }).join('');
}

/** What was measured of each hit and what became of it, kept in memory only. Never any audio. */
export class HitLog {
  private hits: Logged[] = [];

  begin(hit: LiveHit, voice: number): void {
    const { id, time, velocity, attack } = hit;
    const entry = { body: '', echo: 0, voice, sound: voice, after: false };
    this.hits.push({ id, time, velocity, attack: pack(attack), first: voice, ...entry });
    this.hits = this.hits.slice(-MAX_LOGGED);
  }

  end(audio: LiveHitAudio, voice: number, sound: number, after: boolean): void {
    const hit = this.hits.filter((h) => h.id === audio.id).at(-1);
    if (hit === undefined) return;
    Object.assign(hit, { body: pack(describeBody(audio)), echo: audio.echo ?? 0 });
    Object.assign(hit, { voice, sound, after });
  }

  report(settings: {
    readonly detail: number;
    readonly kit: readonly string[];
    readonly joined: readonly string[];
  }): string {
    const start = this.hits[0]?.time ?? 0;
    const lines = this.hits.map((h) =>
      [
        Math.round((h.time - start) * 1000),
        h.velocity.toFixed(2),
        h.first,
        h.voice,
        h.sound,
        h.after ? 1 : 0,
        h.echo.toFixed(2),
        h.attack,
        h.body,
      ].join(' '),
    );
    return [
      `TapBeats measurements v2, no audio. detail ${settings.detail.toFixed(2)}, kit voice:takes [${settings.kit.join(',')}], joined by hand [${settings.joined.join(',')}]`,
      'ms velocity first voice sound after echo attack body',
      ...lines,
    ].join('\n');
  }
}
