import { m2f, scheduleSynth, playClick, renderLoopWav } from './synth.js';

const NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
const BASE = 31, TOTAL = 25, BEATS = 8;
let tr = 0, bnd = 2, bpm = 110, clkOn = true;
let playing = false, recording = false, counting = false;
let loopStart = 0, countStart = 0, lastBeat = -1, timer = null, raf = null;
let notes = [], activeRecs = new Map(), ctx = null, voices = new Map();

const wBox = document.getElementById('w-keys'), bBox = document.getElementById('b-keys'), kb = document.getElementById('kb');
const trV = document.getElementById('tr-v'), bpmV = document.getElementById('bpm-v'), st = document.getElementById('st'), ph = document.getElementById('playhead');
const btnPlay = document.getElementById('play'), btnRec = document.getElementById('rec'), btnClk = document.getElementById('clk');
const keyEls = new Map(), wOffsets = [];

for (let i = 0; i < TOTAL; i++) {
  if (![1,3,6,8,10].includes((BASE + i) % 12)) wOffsets.push(i);
}
const numW = wOffsets.length;
wOffsets.forEach(off => {
  const d = document.createElement('div'); d.className = 'w-key'; d.dataset.off = off;
  wBox.appendChild(d); keyEls.set(off, d);
});
let wIdx = 0;
for (let i = 0; i < TOTAL; i++) {
  if (![1,3,6,8,10].includes((BASE + i) % 12)) wIdx++;
  else {
    const d = document.createElement('div'); d.className = 'b-key'; d.dataset.off = i;
    const wPct = 100 / numW, bPct = wPct * 0.62;
    d.style.width = bPct + '%'; d.style.left = (wIdx * wPct - bPct / 2) + '%';
    bBox.appendChild(d); keyEls.set(i, d);
  }
}

function updTr() {
  const r = BASE + tr, n = NAMES[((r % 12) + 12) % 12], oct = Math.floor(r / 12) - 1;
  trV.textContent = `${tr > 0 ? '+' : ''}${tr} (${n}${oct})`;
  wOffsets.forEach(off => {
    const el = keyEls.get(off), m = BASE + tr + off, nm = NAMES[((m % 12) + 12) % 12];
    el.textContent = nm; el.style.color = nm === 'C' ? '#00c853' : '#555';
  });
}
updTr();

function initAudio() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
  if (ctx.state === 'suspended') ctx.resume();
}
const bDur = () => 60 / bpm;

function sched() {
  if (!playing && !counting) return;
  const now = ctx.currentTime, bd = bDur();
  if (counting) {
    const eb = (now - countStart) / bd, idx = Math.floor(eb + 0.1 / bd);
    if (idx > lastBeat && idx < 4) { if (clkOn) playClick(ctx, countStart + idx * bd, idx === 0); lastBeat = idx; st.textContent = `Count: ${idx + 1}`; }
    if (eb >= 4) { counting = false; playing = true; loopStart = countStart + 4 * bd; lastBeat = -1; st.textContent = "REC ●"; st.style.color = "#ff5252"; }
    return;
  }
  const tb = Math.floor((now - loopStart) / bd + 0.1 / bd);
  while (lastBeat < tb) {
    lastBeat++;
    const bLoop = lastBeat % BEATS, bt = loopStart + lastBeat * bd;
    if (clkOn) playClick(ctx, bt, bLoop % 4 === 0);
    notes.forEach(n => {
      if (n.sb >= bLoop && n.sb < bLoop + 1) {
        scheduleSynth(ctx, ctx.destination, bt + (n.sb - bLoop) * bd, Math.max(0.05, (n.eb - n.sb) * bd), n.curve, bd);
      }
    });
  }
}

function anim() {
  if (!playing && !counting) { ph.style.left = '0%'; return; }
  if (playing) ph.style.left = ((((ctx.currentTime - loopStart) / bDur()) % BEATS + BEATS) % BEATS / BEATS * 100) + '%';
  raf = requestAnimationFrame(anim);
}
const curBeat = () => playing ? (((ctx.currentTime - loopStart) / bDur()) % BEATS + BEATS) % BEATS : 0;

function keyAt(x, y) {
  const r = kb.getBoundingClientRect(), rx = Math.max(0, Math.min(r.width - 1, x - r.left)), ry = Math.max(0, Math.min(r.height - 1, y - r.top));
  if (ry < r.height * 0.56) {
    for (const bk of bBox.children) {
      const br = bk.getBoundingClientRect();
      if (x >= br.left && x <= br.right) return +bk.dataset.off;
    }
  }
  return wOffsets[Math.min(numW - 1, Math.floor(rx / (r.width / numW)))];
}
function contAt(x) {
  const r = kb.getBoundingClientRect(), pos = Math.max(0, Math.min(r.width, x - r.left)) / (r.width / numW);
  const idx = Math.min(numW - 1, Math.floor(pos)), fr = pos - idx;
  return wOffsets[idx] + ((idx + 1 < numW ? wOffsets[idx + 1] : wOffsets[idx]) - wOffsets[idx]) * fr;
}

function vStart(id, x, y) {
  initAudio();
  const off = keyAt(x, y), m = BASE + tr + off, nd = scheduleSynth(ctx, ctx.destination, ctx.currentTime, null, [{ bOff: 0, midi: m, ny: 0 }], bDur());
  const el = keyEls.get(off); if (el) el.classList.add('active');
  const dot = document.createElement('div'); dot.className = 'dot'; dot.style.left = x + 'px'; dot.style.top = y + 'px'; document.body.appendChild(dot);
  voices.set(id, { ...nd, sx: x, sy: y, off, el, dot });
  if (recording && playing) {
    const sb = curBeat();
    activeRecs.set(id, { sb, eb: sb + 0.25, curve: [{ bOff: 0, midi: m, ny: 0 }] });
  }
}
function vMove(id, x, y) {
  const v = voices.get(id); if (!v) return;
  v.dot.style.left = x + 'px'; v.dot.style.top = y + 'px';
  const r = kb.getBoundingClientRect(), ny = Math.max(-1, Math.min(1, (v.sy - y) / (r.height * 0.45)));
  let off = v.off, cOff = keyAt(x, y);
  if (cOff !== v.off && Math.abs(x - v.sx) > 15) {
    off = contAt(x); const nEl = keyEls.get(cOff);
    if (v.el !== nEl) { if (v.el) v.el.classList.remove('active'); if (nEl) nEl.classList.add('active'); v.el = nEl; }
  }
  const m = BASE + tr + off + ny * bnd, f = m2f(m), now = ctx.currentTime;
  v.o1.frequency.setTargetAtTime(f, now, 0.012); v.o2.frequency.setTargetAtTime(f * 0.5, now, 0.012);
  v.flt.frequency.setTargetAtTime(320 + Math.max(0, ny) * 1400, now, 0.02);
  const rc = activeRecs.get(id);
  if (rc && playing) { let cb = curBeat(); if (cb < rc.sb) cb += BEATS; rc.curve.push({ bOff: cb - rc.sb, midi: m, ny }); }
}
function vEnd(id) {
  const v = voices.get(id); if (!v) return;
  if (v.el) v.el.classList.remove('active'); if (v.dot) v.dot.remove();
  const now = ctx.currentTime;
  v.mg.gain.cancelScheduledValues(now); v.mg.gain.setValueAtTime(v.mg.gain.value, now); v.mg.gain.linearRampToValueAtTime(0.0001, now + 0.05);
  v.o1.stop(now + 0.06); v.o2.stop(now + 0.06); voices.delete(id);
  const rc = activeRecs.get(id);
  if (rc) { let eb = curBeat(); if (eb <= rc.sb) eb += BEATS; rc.eb = Math.min(rc.sb + BEATS, eb); notes.push(rc); activeRecs.delete(id); }
}

btnPlay.onclick = () => {
  initAudio();
  if (playing || counting) {
    playing = counting = recording = false; clearInterval(timer); cancelAnimationFrame(raf);
    btnPlay.textContent = "▶ Play"; btnPlay.classList.remove('on-g'); btnRec.classList.remove('on-r');
    st.textContent = `Notes: ${notes.length}`; st.style.color = "#ffeb3b"; ph.style.left = '0%';
  } else {
    playing = true; loopStart = ctx.currentTime + 0.05; lastBeat = -1;
    btnPlay.textContent = "■ Stop"; btnPlay.classList.add('on-g'); st.textContent = "Playing"; st.style.color = "#00e676";
    timer = setInterval(sched, 25); anim();
  }
};
btnRec.onclick = () => {
  initAudio();
  if (recording) { recording = false; btnRec.classList.remove('on-r'); st.textContent = playing ? "Playing" : "Ready"; st.style.color = "#00e676"; }
  else {
    recording = true; btnRec.classList.add('on-r');
    if (!playing) { counting = true; countStart = ctx.currentTime + 0.05; lastBeat = -1; btnPlay.textContent = "■ Stop"; btnPlay.classList.add('on-g'); timer = setInterval(sched, 25); anim(); }
    else { st.textContent = "REC ●"; st.style.color = "#ff5252"; }
  }
};
document.getElementById('clr').onclick = () => { notes = []; activeRecs.clear(); st.textContent = "Cleared"; };
btnClk.onclick = () => { clkOn = !clkOn; btnClk.textContent = clkOn ? "Click: ON" : "Click: OFF"; btnClk.classList.toggle('on-g', clkOn); };
document.getElementById('bpm-d').onclick = () => { bpm = Math.max(50, bpm - 5); bpmV.textContent = bpm; };
document.getElementById('bpm-u').onclick = () => { bpm = Math.min(220, bpm + 5); bpmV.textContent = bpm; };
document.getElementById('oct-d').onclick = () => { tr = Math.max(-12, tr - 12); updTr(); };
document.getElementById('oct-u').onclick = () => { tr = Math.min(24, tr + 12); updTr(); };
document.getElementById('sem-d').onclick = () => { tr = Math.max(-12, tr - 1); updTr(); };
document.getElementById('sem-u').onclick = () => { tr = Math.min(24, tr + 1); updTr(); };
document.getElementById('bnd').onclick = e => { bnd = bnd === 2 ? 12 : 2; e.target.textContent = `Bend: ±${bnd}`; };

document.getElementById('exp').onclick = async () => {
  if (!notes.length) { st.textContent = "No notes!"; return; }
  st.textContent = "Rendering...";
  const blob = await renderLoopWav(notes, bpm, BEATS);
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `bass_${bpm}bpm.wav`; a.click();
  st.textContent = "WAV Saved!";
};

kb.addEventListener('touchstart', e => { e.preventDefault(); for (const t of e.changedTouches) vStart(t.identifier, t.clientX, t.clientY); }, { passive: false });
window.addEventListener('touchmove', e => { if (voices.size) e.preventDefault(); for (const t of e.changedTouches) vMove(t.identifier, t.clientX, t.clientY); }, { passive: false });
window.addEventListener('touchend', e => { for (const t of e.changedTouches) vEnd(t.identifier); });
window.addEventListener('touchcancel', e => { for (const t of e.changedTouches) vEnd(t.identifier); });
if (!('ontouchstart' in window)) {
  kb.addEventListener('mousedown', e => vStart('m', e.clientX, e.clientY));
  window.addEventListener('mousemove', e => vMove('m', e.clientX, e.clientY));
  window.addEventListener('mouseup', () => vEnd('m'));
}
