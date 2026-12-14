const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const BASE_MIDI = 31; // G1
const TOTAL_SEMITONES = 25; // 2オクターブ (G1〜G3)

let transpose = 0;
let bendRange = 2;
let bpm = 110;
let clickEnabled = true;

// ルーパー状態管理（2小節 = 8拍）
const TOTAL_BEATS = 8;
let isPlaying = false;
let isRecording = false;
let isCountingIn = false;
let loopStartTime = 0;
let countInStartTime = 0;
let lastScheduledBeat = -1;
let schedulerTimer = null;
let animFrameId = null;

// 記録されたノートイベント配列
// { startBeat, endBeat, curve: [{ beatOffset, midi, normY }] }
let recordedNotes = [];
let activeRecordings = new Map(); // touchId -> noteObj

let audioCtx = null;
const activeVoices = new Map();

// DOM要素
const whiteKeysContainer = document.getElementById('white-keys');
const blackKeysContainer = document.getElementById('black-keys');
const kbContainer = document.getElementById('keyboard-container');
const transposeValEl = document.getElementById('transpose-val');
const bpmValEl = document.getElementById('bpm-val');
const statusEl = document.getElementById('status');
const playheadEl = document.getElementById('playhead');
const btnPlay = document.getElementById('btn-play');
const btnRec = document.getElementById('btn-rec');
const btnClick = document.getElementById('btn-click');

const keyElements = new Map();
const whiteOffsets = [];

// 鍵盤生成
for (let i = 0; i < TOTAL_SEMITONES; i++) {
  const noteInOct = (BASE_MIDI + i) % 12;
  if (![1, 3, 6, 8, 10].includes(noteInOct)) {
    whiteOffsets.push(i);
  }
}

const numWhite = whiteOffsets.length;
whiteOffsets.forEach((offset) => {
  const div = document.createElement('div');
  div.className = 'white-key';
  div.dataset.offset = offset;
  whiteKeysContainer.appendChild(div);
  keyElements.set(offset, div);
});

let whiteIdxCounter = 0;
for (let i = 0; i < TOTAL_SEMITONES; i++) {
  const noteInOct = (BASE_MIDI + i) % 12;
  if (![1, 3, 6, 8, 10].includes(noteInOct)) {
    whiteIdxCounter++;
  } else {
    const div = document.createElement('div');
    div.className = 'black-key';
    div.dataset.offset = i;
    const whiteWidthPct = 100 / numWhite;
    const blackWidthPct = whiteWidthPct * 0.62;
    const leftPct = (whiteIdxCounter * whiteWidthPct) - (blackWidthPct / 2);
    div.style.width = `${blackWidthPct}%`;
    div.style.left = `${leftPct}%`;
    blackKeysContainer.appendChild(div);
    keyElements.set(i, div);
  }
}

function updateTransposeDisplay() {
  const rootMidi = BASE_MIDI + transpose;
  const noteName = NOTE_NAMES[((rootMidi % 12) + 12) % 12];
  const octave = Math.floor(rootMidi / 12) - 1;
  const sign = transpose > 0 ? '+' : '';
  transposeValEl.textContent = `${sign}${transpose} (${noteName}${octave})`;

  whiteOffsets.forEach((offset) => {
    const el = keyElements.get(offset);
    if (el) {
      const actualMidi = BASE_MIDI + transpose + offset;
      const actualName = NOTE_NAMES[((actualMidi % 12) + 12) % 12];
      el.textContent = actualName;
      el.style.color = actualName === 'C' ? '#00c853' : '#555';
    }
  });
}
updateTransposeDisplay();

function initAudio() {
  if (!audioCtx) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AudioContextClass({ latencyHint: 'interactive' });
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume();
  }
}

function midiToFreq(midiFloat) {
  return 440 * Math.pow(2, (midiFloat - 69) / 12);
}

function getBeatDuration() {
  return 60 / bpm;
}

// 共通シンセ発音エンジン（リアルタイム再生 & Offline WAV書き出し兼用）
function scheduleSynthNote(ctx, dest, startTime, duration, curve) {
  if (!curve || curve.length === 0) return null;

  const initMidi = curve[0].midi;
  const initFreq = midiToFreq(initMidi);

  const oscMain = ctx.createOscillator();
  const oscSub = ctx.createOscillator();
  const subGain = ctx.createGain();
  const filter = ctx.createBiquadFilter();
  const masterGain = ctx.createGain();

  oscMain.type = 'sawtooth';
  oscMain.frequency.setValueAtTime(initFreq, startTime);

  oscSub.type = 'triangle';
  oscSub.frequency.setValueAtTime(initFreq * 0.5, startTime);
  subGain.gain.setValueAtTime(0.45, startTime);

  filter.type = 'lowpass';
  filter.Q.setValueAtTime(2.5, startTime);
  filter.frequency.setValueAtTime(1300, startTime);
  filter.frequency.exponentialRampToValueAtTime(320, startTime + 0.35);

  masterGain.gain.setValueAtTime(0.01, startTime);
  masterGain.gain.linearRampToValueAtTime(0.55, startTime + 0.012);
  masterGain.gain.exponentialRampToValueAtTime(0.25, startTime + 1.5);

  oscMain.connect(filter);
  oscSub.connect(subGain);
  subGain.connect(filter);
  filter.connect(masterGain);
  masterGain.connect(dest);

  oscMain.start(startTime);
  oscSub.start(startTime);

  // ピッチ＆フィルターのベンドカーブ適用（ループ再生・WAV出力時）
  const beatDur = getBeatDuration();
  for (let i = 1; i < curve.length; i++) {
    const pt = curve[i];
    const t = startTime + pt.beatOffset * beatDur;
    const f = midiToFreq(pt.midi);
    oscMain.frequency.setTargetAtTime(f, t, 0.012);
    oscSub.frequency.setTargetAtTime(f * 0.5, t, 0.012);
    const extraCutoff = Math.max(0, pt.normY) * 1400;
    filter.frequency.setTargetAtTime(320 + extraCutoff, t, 0.02);
  }

  if (duration !== null) {
    const stopTime = startTime + duration;
    masterGain.gain.setValueAtTime(0.25, Math.max(startTime + 0.02, stopTime - 0.02));
    masterGain.gain.linearRampToValueAtTime(0.0001, stopTime + 0.04);
    oscMain.stop(stopTime + 0.05);
    oscSub.stop(stopTime + 0.05);
  }

  return { oscMain, oscSub, filter, masterGain };
}

// クリック音生成
function playClickSound(time, isDownbeat) {
  if (!clickEnabled) return;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(isDownbeat ? 1200 : 800, time);
  gain.gain.setValueAtTime(0.25, time);
  gain.gain.exponentialRampToValueAtTime(0.001, time + 0.04);
  osc.connect(gain);
  gain.connect(audioCtx.destination);
  osc.start(time);
  osc.stop(time + 0.045);
}

// ルーパー先読みスケジューラ
function runScheduler() {
  if (!isPlaying && !isCountingIn) return;
  const now = audioCtx.currentTime;
  const beatDur = getBeatDuration();
  const lookahead = 0.1;

  if (isCountingIn) {
    const elapsedBeats = (now - countInStartTime) / beatDur;
    const currentBeatIdx = Math.floor(elapsedBeats + (lookahead / beatDur));
    if (currentBeatIdx > lastScheduledBeat && currentBeatIdx < 4) {
      const beatTime = countInStartTime + currentBeatIdx * beatDur;
      playClickSound(beatTime, currentBeatIdx === 0);
      lastScheduledBeat = currentBeatIdx;
      statusEl.textContent = `Count: ${currentBeatIdx + 1}`;
    }
    if (elapsedBeats >= 4) {
      isCountingIn = false;
      isPlaying = true;
      loopStartTime = countInStartTime + 4 * beatDur;
      lastScheduledBeat = -1;
      statusEl.textContent = "REC ●";
      statusEl.style.color = "#ff5252";
    }
    return;
  }

  // 2小節（8拍）ループのスケジューリング
  const totalElapsedBeats = (now - loopStartTime) / beatDur;
  const targetBeat = Math.floor(totalElapsedBeats + (lookahead / beatDur));

  while (lastScheduledBeat < targetBeat) {
    lastScheduledBeat++;
    const beatInLoop = lastScheduledBeat % TOTAL_BEATS;
    const beatTime = loopStartTime + lastScheduledBeat * beatDur;

    // 1小節の頭（0拍目と4拍目）は高いクリック音
    playClickSound(beatTime, beatInLoop % 4 === 0);

    // この拍の区間 [beatInLoop, beatInLoop + 1) に開始する記録済みノートを予約再生
    recordedNotes.forEach((note) => {
      if (note.startBeat >= beatInLoop && note.startBeat < beatInLoop + 1) {
        const noteStartTime = beatTime + (note.startBeat - beatInLoop) * beatDur;
        const noteDur = Math.max(0.05, (note.endBeat - note.startBeat) * beatDur);
        scheduleSynthNote(audioCtx, audioCtx.destination, noteStartTime, noteDur, note.curve);
      }
    });
  }
}

function updatePlayhead() {
  if (!isPlaying && !isCountingIn) {
    playheadEl.style.left = '0%';
    return;
  }
  if (isPlaying) {
    const beatDur = getBeatDuration();
    const elapsedBeats = (audioCtx.currentTime - loopStartTime) / beatDur;
    const loopPos = ((elapsedBeats % TOTAL_BEATS) + TOTAL_BEATS) % TOTAL_BEATS;
    playheadEl.style.left = `${(loopPos / TOTAL_BEATS) * 100}%`;
  }
  animFrameId = requestAnimationFrame(updatePlayhead);
}

function getCurrentLoopBeat() {
  if (!isPlaying) return 0;
  const beatDur = getBeatDuration();
  const elapsedBeats = (audioCtx.currentTime - loopStartTime) / beatDur;
  return ((elapsedBeats % TOTAL_BEATS) + TOTAL_BEATS) % TOTAL_BEATS;
}

// 鍵盤操作イベント
function getKeyOffsetAt(x, y) {
  const rect = kbContainer.getBoundingClientRect();
  const relX = Math.max(0, Math.min(rect.width - 1, x - rect.left));
  const relY = Math.max(0, Math.min(rect.height - 1, y - rect.top));

  if (relY < rect.height * 0.56) {
    const blackKeys = blackKeysContainer.children;
    for (let i = 0; i < blackKeys.length; i++) {
      const bRect = blackKeys[i].getBoundingClientRect();
      if (x >= bRect.left && x <= bRect.right) {
        return parseInt(blackKeys[i].dataset.offset, 10);
      }
    }
  }
  const whiteWidth = rect.width / numWhite;
  const wIndex = Math.min(numWhite - 1, Math.floor(relX / whiteWidth));
  return whiteOffsets[wIndex];
}

function getContinuousOffsetAt(x) {
  const rect = kbContainer.getBoundingClientRect();
  const relX = Math.max(0, Math.min(rect.width, x - rect.left));
  const whiteWidth = rect.width / numWhite;
  const exactWhitePos = relX / whiteWidth;
  const wIdx = Math.min(numWhite - 1, Math.floor(exactWhitePos));
  const frac = exactWhitePos - wIdx;
  const currentOffset = whiteOffsets[wIdx];
  const nextOffset = wIdx + 1 < numWhite ? whiteOffsets[wIdx + 1] : currentOffset;
  return currentOffset + (nextOffset - currentOffset) * frac;
}

function createVoice(id, x, y) {
  initAudio();
  const keyOffset = getKeyOffsetAt(x, y);
  const basePitch = BASE_MIDI + transpose + keyOffset;
  const now = audioCtx.currentTime;

  const initCurve = [{ beatOffset: 0, midi: basePitch, normY: 0 }];
  const nodes = scheduleSynthNote(audioCtx, audioCtx.destination, now, null, initCurve);

  const keyEl = keyElements.get(keyOffset);
  if (keyEl) keyEl.classList.add('active');

  const indicator = document.createElement('div');
  indicator.className = 'touch-indicator';
  indicator.style.left = `${x}px`;
  indicator.style.top = `${y}px`;
  document.body.appendChild(indicator);

  activeVoices.set(id, {
    ...nodes,
    startX: x,
    startY: y,
    initialKeyOffset: keyOffset,
    activeKeyEl: keyEl,
    indicator
  });

  if (isRecording && isPlaying) {
    const startBeat = getCurrentLoopBeat();
    activeRecordings.set(id, {
      startBeat,
      endBeat: startBeat + 0.25,
      curve: [{ beatOffset: 0, midi: basePitch, normY: 0 }]
    });
  }
}

function updateVoice(id, x, y) {
  const v = activeVoices.get(id);
  if (!v) return;

  v.indicator.style.left = `${x}px`;
  v.indicator.style.top = `${y}px`;

  const rect = kbContainer.getBoundingClientRect();
  const deltaX = Math.abs(x - v.startX);
  const deltaY = v.startY - y;
  const maxSlidePx = rect.height * 0.45;
  const normalizedY = Math.max(-1, Math.min(1, deltaY / maxSlidePx));
  const verticalBendSemitones = normalizedY * bendRange;

  let targetOffset = v.initialKeyOffset;
  const currentKeyOffset = getKeyOffsetAt(x, y);

  if (currentKeyOffset !== v.initialKeyOffset && deltaX > 15) {
    targetOffset = getContinuousOffsetAt(x);
    const newKeyEl = keyElements.get(currentKeyOffset);
    if (v.activeKeyEl !== newKeyEl) {
      if (v.activeKeyEl) v.activeKeyEl.classList.remove('active');
      if (newKeyEl) newKeyEl.classList.add('active');
      v.activeKeyEl = newKeyEl;
    }
  }

  const totalMidi = BASE_MIDI + transpose + targetOffset + verticalBendSemitones;
  const newFreq = midiToFreq(totalMidi);
  const now = audioCtx.currentTime;

  v.oscMain.frequency.setTargetAtTime(newFreq, now, 0.012);
  v.oscSub.frequency.setTargetAtTime(newFreq * 0.5, now, 0.012);
  const extraCutoff = Math.max(0, normalizedY) * 1400;
  v.filter.frequency.setTargetAtTime(320 + extraCutoff, now, 0.02);

  const rec = activeRecordings.get(id);
  if (rec && isPlaying) {
    let currBeat = getCurrentLoopBeat();
    if (currBeat < rec.startBeat) currBeat += TOTAL_BEATS;
    rec.curve.push({
      beatOffset: currBeat - rec.startBeat,
      midi: totalMidi,
      normY: normalizedY
    });
  }
}

function releaseVoice(id) {
  const v = activeVoices.get(id);
  if (!v) return;

  if (v.activeKeyEl) v.activeKeyEl.classList.remove('active');
  if (v.indicator) v.indicator.remove();

  const now = audioCtx.currentTime;
  v.masterGain.gain.cancelScheduledValues(now);
  v.masterGain.gain.setValueAtTime(v.masterGain.gain.value, now);
  v.masterGain.gain.linearRampToValueAtTime(0.0001, now + 0.05);
  v.oscMain.stop(now + 0.06);
  v.oscSub.stop(now + 0.06);

  activeVoices.delete(id);

  const rec = activeRecordings.get(id);
  if (rec) {
    let endBeat = getCurrentLoopBeat();
    if (endBeat <= rec.startBeat) endBeat += TOTAL_BEATS;
    rec.endBeat = Math.min(rec.startBeat + TOTAL_BEATS, endBeat);
    recordedNotes.push(rec);
    activeRecordings.delete(id);
  }
}

btnPlay.onclick = () => {
  initAudio();
  if (isPlaying || isCountingIn) {
    isPlaying = false;
    isCountingIn = false;
    isRecording = false;
    clearInterval(schedulerTimer);
    cancelAnimationFrame(animFrameId);
    btnPlay.textContent = "▶ Play";
    btnPlay.classList.remove('active-green');
    btnRec.classList.remove('active-red');
    statusEl.textContent = `Notes: ${recordedNotes.length}`;
    statusEl.style.color = "#ffeb3b";
    playheadEl.style.left = '0%';
  } else {
    isPlaying = true;
    loopStartTime = audioCtx.currentTime + 0.05;
    lastScheduledBeat = -1;
    btnPlay.textContent = "■ Stop";
    btnPlay.classList.add('active-green');
    statusEl.textContent = "Playing";
    statusEl.style.color = "#00e676";
    schedulerTimer = setInterval(runScheduler, 25);
    updatePlayhead();
  }
};

btnRec.onclick = () => {
  initAudio();
  if (isRecording) {
    isRecording = false;
    btnRec.classList.remove('active-red');
    statusEl.textContent = isPlaying ? "Playing" : "Ready";
    statusEl.style.color = "#00e676";
  } else {
    isRecording = true;
    btnRec.classList.add('active-red');
    if (!isPlaying) {
      isCountingIn = true;
      countInStartTime = audioCtx.currentTime + 0.05;
      lastScheduledBeat = -1;
      btnPlay.textContent = "■ Stop";
      btnPlay.classList.add('active-green');
      schedulerTimer = setInterval(runScheduler, 25);
      updatePlayhead();
    } else {
      statusEl.textContent = "REC ●";
      statusEl.style.color = "#ff5252";
    }
  }
};

document.getElementById('btn-clear').onclick = () => {
  recordedNotes = [];
  activeRecordings.clear();
  statusEl.textContent = "Cleared";
};

btnClick.onclick = () => {
  clickEnabled = !clickEnabled;
  btnClick.textContent = clickEnabled ? "Click: ON" : "Click: OFF";
  btnClick.classList.toggle('active-green', clickEnabled);
};

document.getElementById('btn-bpm-down').onclick = () => { bpm = Math.max(50, bpm - 5); bpmValEl.textContent = bpm; };
document.getElementById('btn-bpm-up').onclick = () => { bpm = Math.min(220, bpm + 5); bpmValEl.textContent = bpm; };
document.getElementById('btn-oct-down').onclick = () => { transpose = Math.max(-12, transpose - 12); updateTransposeDisplay(); };
document.getElementById('btn-oct-up').onclick = () => { transpose = Math.min(24, transpose + 12); updateTransposeDisplay(); };
document.getElementById('btn-semi-down').onclick = () => { transpose = Math.max(-12, transpose - 1); updateTransposeDisplay(); };
document.getElementById('btn-semi-up').onclick = () => { transpose = Math.min(24, transpose + 1); updateTransposeDisplay(); };

const btnBendRange = document.getElementById('btn-bend-range');
btnBendRange.onclick = () => {
  bendRange = bendRange === 2 ? 12 : 2;
  btnBendRange.textContent = `Bend: ±${bendRange}`;
};

document.getElementById('btn-export').onclick = async () => {
  if (recordedNotes.length === 0) {
    statusEl.textContent = "No notes!";
    return;
  }
  statusEl.textContent = "Rendering...";
  const sampleRate = 44100;
  const beatDur = getBeatDuration();
  const loopDuration = TOTAL_BEATS * beatDur;
  const totalSamples = Math.ceil((loopDuration + 0.1) * sampleRate);

  const offlineCtx = new OfflineAudioContext(1, totalSamples, sampleRate);

  recordedNotes.forEach((note) => {
    const startTime = note.startBeat * beatDur;
    const dur = Math.max(0.05, (note.endBeat - note.startBeat) * beatDur);
    scheduleSynthNote(offlineCtx, offlineCtx.destination, startTime, dur, note.curve);
  });

  const renderedBuffer = await offlineCtx.startRendering();
  const exactLoopSamples = Math.floor(loopDuration * sampleRate);
  const wavBlob = audioBufferToWav(renderedBuffer, exactLoopSamples);

  const url = URL.createObjectURL(wavBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `bass_loop_${bpm}bpm.wav`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  statusEl.textContent = "WAV Saved!";
};

function audioBufferToWav(buffer, numFrames) {
  const sampleRate = buffer.sampleRate;
  const channelData = buffer.getChannelData(0);
  const dataSize = numFrames * 2;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  function writeString(offset, str) {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  }

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const s = Math.max(-1, Math.min(1, channelData[i] || 0));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    offset += 2;
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

kbContainer.addEventListener('touchstart', (e) => {
  e.preventDefault();
  for (const t of e.changedTouches) createVoice(t.identifier, t.clientX, t.clientY);
}, { passive: false });

window.addEventListener('touchmove', (e) => {
  if (activeVoices.size > 0) e.preventDefault();
  for (const t of e.changedTouches) updateVoice(t.identifier, t.clientX, t.clientY);
}, { passive: false });

window.addEventListener('touchend', (e) => {
  for (const t of e.changedTouches) releaseVoice(t.identifier);
});
window.addEventListener('touchcancel', (e) => {
  for (const t of e.changedTouches) releaseVoice(t.identifier);
});

if (!('ontouchstart' in window)) {
  kbContainer.addEventListener('mousedown', (e) => createVoice('mouse', e.clientX, e.clientY));
  window.addEventListener('mousemove', (e) => updateVoice('mouse', e.clientX, e.clientY));
  window.addEventListener('mouseup', () => releaseVoice('mouse'));
}
