import { analyzeTap } from '@/audio/resonance/modal';
import type { Body, LiveHitAudio } from '@/types/resonance';

interface Reply {
  readonly id: number;
  readonly body: Body;
}

/** Turns captured taps into bodies, off the main thread where the browser allows it. */
export class TapAnalyzer {
  private worker: Worker | null = null;
  private readonly waiting = new Map<number, LiveHitAudio>();

  constructor(private readonly onBody: (id: number, body: Body) => void) {
    if (typeof Worker === 'undefined') return;
    this.worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (this.waiting.delete(data.id)) this.onBody(data.id, data.body);
    };
    this.worker.onerror = () => {
      // Blocked or failed to load: carry on here, including anything it still owed
      this.worker?.terminate();
      this.worker = null;
      const owed = [...this.waiting.values()];
      this.waiting.clear();
      for (const audio of owed) this.analyze(audio);
    };
  }

  analyze(audio: LiveHitAudio): void {
    if (this.worker !== null) {
      this.waiting.set(audio.id, audio);
      this.worker.postMessage(audio);
      return;
    }
    this.onBody(audio.id, analyzeTap(audio.samples, audio.sampleRate, audio.preRoll));
  }

  /** Forget taps still being analysed, e.g. when the player starts over. */
  cancel(): void {
    this.waiting.clear();
  }

  dispose(): void {
    this.cancel();
    this.worker?.terminate();
    this.worker = null;
  }
}
