import { analyzeTap } from '@/audio/resonance/modal';
import type { LiveHitAudio } from '@/types/resonance';

// Analysis takes tens of milliseconds, long enough to delay the answer to the next tap
self.onmessage = ({ data }: MessageEvent<LiveHitAudio>) => {
  const { id, samples, sampleRate, preRoll } = data;
  self.postMessage({ id, body: analyzeTap(samples, sampleRate, preRoll) });
};
