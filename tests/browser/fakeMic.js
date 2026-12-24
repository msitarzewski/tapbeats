// Injected before app code. Microphone = synthetic taps on three "objects", plus room noise,
// plus optional echo of whatever the page plays (window.__echo dB, null = headphones).
(() => {
  const BODIES = {
    remoteA: { modes: [[520,.03,1],[1240,.02,.25],[2650,.012,.6],[4800,.006,.1]], noise:[.15,.004] },
    remoteB: { modes: [[520,.03,.25],[1240,.02,1],[2650,.012,.15],[4800,.006,.4]], noise:[.15,.004] },
    remoteC: { modes: [[520,.03,.6],[1240,.02,.12],[2650,.012,1],[4800,.006,.5]], noise:[.15,.004] },
    palm:    { modes: [[98,.075,1],[171,.05,.55],[270,.032,.35]], noise:[.2,.012] },
    knuckle: { modes: [[412,.03,1],[1137,.012,.6],[2225,.006,.35]], noise:[.3,.006] },
    mug:     { modes: [[1568,.09,1],[2090,.06,.45],[4390,.028,.5],[7210,.016,.22]], noise:[.15,.004] },
  };
  const realConnect = AudioNode.prototype.connect;
  const speakers = []; window.__speakers = speakers; let echoBus = null, mic = null, micCtx = null;
  // Copy everything sent to the speakers into the mic, delayed and quieter
  AudioNode.prototype.connect = function (dest, ...rest) {
    if (dest instanceof AudioDestinationNode && this.context !== micCtx && this.context instanceof AudioContext) {
      // One tap per context, fed by EVERY node that reaches the speakers
      if (!this.context.__spk) { this.context.__spk = this.context.createMediaStreamDestination(); speakers.push(this.context.__spk.stream); }
      realConnect.call(this, this.context.__spk);
    }
    if (dest instanceof AudioDestinationNode && this.context instanceof AudioContext) {
      // Never make noise on the user's speakers; keep a meter instead
      const mute = this.context.createGain(); mute.gain.value = 0;
      window.__meter = this.context.createAnalyser(); realConnect.call(this, window.__meter);
      realConnect.call(this, mute); realConnect.call(mute, dest); return dest;
    }
    return realConnect.call(this, dest, ...rest);
  };
  window.__played = [];
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (when = 0, ...r) {
    if (this.context !== micCtx) window.__played.push({ at: performance.now(), lead: when - this.context.currentTime, dur: this.buffer?.duration });
    return start.call(this, when, ...r);
  };
  const g = () => Math.random() + Math.random() + Math.random() - 1.5;
  function tapBuffer(ctx, name, vel) {
    const sr = ctx.sampleRate, n = Math.floor(sr * .5), b = ctx.createBuffer(1, n, sr), d = b.getChannelData(0);
    if (name === 'rub') { const len = Math.floor(sr * (.06 + .14 * Math.random())); let lo = 0, sl = 0, c = 1;
      for (let i = 0; i < len; i++) { lo += .5 * (g() - lo); sl += .05 * (lo - sl); if (Math.random() < 50 / sr) c = .4 + 2 * Math.random(); c += (1 - c) * .002; d[i] = vel * .22 * Math.sin(Math.PI * i / len) ** .7 * c * (lo - sl); }
      return b; }
    let B = BODIES[name];
    if (name === 'press') { const k = 1 + g() * .05; B = { modes: [[1850*k,.007,.5],[3300*k,.005,1],[(window.__near?620:1850)*k,.01,.5+g()*.3]], noise:[.4,.003] }; }
    if (name === 'release') { const k = 1 + g() * .05; B = { modes: [[2900*k,.005,1],[5200*k,.003,.7+g()*.3]], noise:[.5,.002] }; }
    if (name === 'pop') { const f = 620 * 2 ** (g() * .2), u = f * (2.4 + g() * .3); B = { modes: [[f,.012 + .004 * Math.random(),1],[u,.006,.25 + .4 * Math.random()],[u * 1.7,.004,.1 + .2 * Math.random()]], noise:[.15 + .5 * Math.random() ** 2,.002 + .004 * Math.random()] }; }
    for (let i = 0; i < n; i++) { const t = i / sr; let y = 0;
      for (const [f, tau, a] of B.modes) y += a * Math.exp(-t / tau) * Math.sin(2 * Math.PI * f * t);
      y += B.noise[0] * Math.exp(-t / B.noise[1]) * g();
      d[i] = y * vel * .22 * Math.min(1, t / .0005); }
    return b;
  }
  navigator.mediaDevices.getUserMedia = async () => {
    micCtx = new AudioContext(); await micCtx.resume();
    mic = micCtx.createMediaStreamDestination();
    const n = micCtx.createBuffer(1, micCtx.sampleRate * 2, micCtx.sampleRate), d = n.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = g() * .0012;
    const s = micCtx.createBufferSource(); s.buffer = n; s.loop = true; realConnect.call(s, mic); s.start();
    if (window.__echo != null) for (const stream of speakers) {
      const src = micCtx.createMediaStreamSource(stream), del = micCtx.createDelay(1), gain = micCtx.createGain(), lp = micCtx.createBiquadFilter();
      del.delayTime.value = (window.__delayMs ?? 45) / 1000; gain.gain.value = 10 ** (window.__echo / 20); lp.frequency.value = 5000;
      realConnect.call(src, del); realConnect.call(del, lp); realConnect.call(lp, gain); realConnect.call(gain, mic); (window.__keep ??= []).push(src, del, lp, gain);
    }
    return mic.stream;
  };
  // rows: [beat, object, velocity]; plays `loops` passes with human timing. Resolves with onset times.
  window.__perform = async (rows, { bpm = 100, beats = 4, loops = 2, jitter = .01 } = {}) => {
    const t0 = micCtx.currentTime + .1, spb = 60 / bpm, p0 = performance.now() + 100;
    for (let l = 0; l < loops; l++) for (const [beat, obj, v] of rows) {
      const s = micCtx.createBufferSource(); s.buffer = tapBuffer(micCtx, obj, v * (.9 + Math.random() * .2));
      realConnect.call(s, mic); s.start(t0 + (l * beats + beat) * spb + (Math.random() * 2 - 1) * jitter);
    }
    await new Promise(r => setTimeout(r, (loops * beats * spb + .1) * 1000));
    return p0;
  };
  const q = new URLSearchParams(location.search); if (q.get('echo')) window.__echo = Number(q.get('echo'));
  window.__beat = [[0,'palm',.95],[1,'knuckle',.85],[1.5,'mug',.5],[2,'palm',.9],[2.5,'palm',.7],[3,'knuckle',.9],[3.5,'mug',.55]];
})();
window.__carryOn = async () => {
  const w = ms => new Promise(r => setTimeout(r, ms)); await w(4000);
  [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Start over')?.click(); await w(200);
  const { useLiveStore: S } = await import('/src/state/liveStore.ts');
  const o = window.__opts ?? {}; const bpm = o.bpm ?? 100, loops = o.loops ?? 3, rows = o.rows ?? window.__beat, beats = o.beats ?? 4;
  [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Listen').click(); await w(2500);
  S.getState().set({ parts: o.parts ?? [] });
  const n0 = window.__played.length;
  const p0 = await window.__perform(rows, { bpm, loops, beats, jitter: o.jitter ?? .01 });
  const answers = window.__played.length - n0, heard = S.getState().heard;
  const stopped = performance.now(); const n1 = window.__played.length;
  while (S.getState().phase !== 'playing' && performance.now() - stopped < 6000) await w(20);
  const started = performance.now() - stopped; await w(o.listenMs ?? 6000);
  const s = S.getState(); const spb = 60000 / bpm;
  // Where each continued sound falls on the player's own beat grid (sixteenths), in ms
  const errs = window.__played.slice(n1).filter(x => x.at > stopped + started - 200).slice(0, 24).map(x => { const b = (x.at + x.lead * 1000 - p0) / spb; return (b - Math.round(b * 4) / 4) * spb; });
  const mean = errs.reduce((a, b) => a + b, 0) / errs.length;
  return { taps: rows.length * loops, answers, heard, phase: s.phase, startedAfterMs: Math.round(started), bpm: s.loop?.bpm, beats: s.loop?.beats, swing: s.loop?.swing,
    hits: s.loop?.hits.map(h => `${h.grid.toFixed(2)}:${h.voiceId}`).join(' '), voices: s.voices.map(v => `${v.id}:${v.role}`), extraHits: s.extraHits, meanPhaseMs: Math.round(mean), worstMs: Math.round(Math.max(...errs.map(e => Math.abs(e - mean)))) };
}
