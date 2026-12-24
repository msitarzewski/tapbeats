import { mixPiece, mixToWav } from '@/audio/export/renderPiece';
import type { MixInput } from '@/audio/export/renderPiece';

// Mixing takes long enough to starve the playback clock, which shares the main thread
self.onmessage = ({ data }: MessageEvent<MixInput>) => {
  self.postMessage(mixToWav(mixPiece(data), data.sampleRate));
};
