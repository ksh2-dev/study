export const m2f = (m) => 440 * Math.pow(2, (m - 69) / 12);

export function scheduleSynth(ctx, dest, t0, dur, curve, beatDur) {
  if (!curve || !curve.length) return null;
  const f0 = m2f(curve[0].midi);

  const o1 = ctx.createOscillator();
  const o2 = ctx.createOscillator();
  const g2 = ctx.createGain();
  const flt = ctx.createBiquadFilter();
  const mg = ctx.createGain();

  o1.type = 'sawtooth';
  o1.frequency.setValueAtTime(f0, t0);

  o2.type = 'triangle';
  o2.frequency.setValueAtTime(f0 * 0.5, t0);
  g2.gain.setValueAtTime(0.45, t0);

  flt.type = 'lowpass';
  flt.Q.setValueAtTime(2.5, t0);
  flt.frequency.setValueAtTime(1300, t0);
  flt.frequency.exponentialRampToValueAtTime(320, t0 + 0.35);

  mg.gain.setValueAtTime(0.01, t0);
  mg.gain.linearRampToValueAtTime(0.55, t0 + 0.012);
  mg.gain.exponentialRampToValueAtTime(0.25, t0 + 1.5);

  o1.connect(flt);
  o2.connect(g2);
  g2.connect(flt);
  flt.connect(mg);
  mg.connect(dest);

  o1.start(t0);
  o2.start(t0);

  for (let i = 1; i < curve.length; i++) {
    const p = curve[i];
    const t = t0 + p.bOff * beatDur;
    const f = m2f(p.midi);
    o1.frequency.setTargetAtTime(f, t, 0.012);
    o2.frequency.setTargetAtTime(f * 0.5, t, 0.012);
    flt.frequency.setTargetAtTime(320 + Math.max(0, p.ny) * 1400, t, 0.02);
  }

  if (dur !== null) {
    const t1 = t0 + dur;
    mg.gain.setValueAtTime(0.25, Math.max(t0 + 0.02, t1 - 0.02));
    mg.gain.linearRampToValueAtTime(0.0001, t1 + 0.04);
    o1.stop(t1 + 0.05);
    o2.stop(t1 + 0.05);
  }
  return { o1, o2, flt, mg };
}

export function playClick(ctx, t, isDownbeat) {
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.frequency.setValueAtTime(isDownbeat ? 1200 : 800, t);
  g.gain.setValueAtTime(0.25, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.04);
  o.connect(g);
  g.connect(ctx.destination);
  o.start(t);
  o.stop(t + 0.045);
}

export async function renderLoopWav(notes, bpm, totalBeats) {
  const sr = 44100;
  const bd = 60 / bpm;
  const loopDur = totalBeats * bd;
  const oc = new OfflineAudioContext(1, Math.ceil((loopDur + 0.1) * sr), sr);

  notes.forEach((n) => {
    const dur = Math.max(0.05, (n.eb - n.sb) * bd);
    scheduleSynth(oc, oc.destination, n.sb * bd, dur, n.curve, bd);
  });

  const buf = await oc.startRendering();
  const frames = Math.floor(loopDur * sr);
  const ch = buf.getChannelData(0);
  const ab = new ArrayBuffer(44 + frames * 2);
  const v = new DataView(ab);

  const ws = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, 'RIFF'); v.setUint32(4, 36 + frames * 2, true); ws(8, 'WAVE');
  ws(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  ws(36, 'data'); v.setUint32(40, frames * 2, true);

  for (let i = 0, o = 44; i < frames; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, ch[i] || 0));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
  }
  return new Blob([ab], { type: 'audio/wav' });
}

