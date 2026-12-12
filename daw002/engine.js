// engine.js - ループ再生スケジューラ・レイテンシ補正パッド・無圧縮録音
import { playDrum } from './synth.js';

export class LoopEngine {
  constructor() {
    this.ctx = null;
    this.bpm = 120;
    this.beatsPerBar = 4;
    this.isPlaying = false;
    this.timerId = null;

    this.loopIndex = 0;
    this.loopStartTime = 0;
    this.padEvents = [];      // { type, offset }
    this.vocalBuffer = null;  // 録音済みの1小節ループ波形
    this.btOutMs = 200;       // BT出力レイテンシ(ms)
    this.recMinusMs = 280;    // 録音マイナスオフセット(ms)
    this.isRecording = false;
    this.armRecord = false;
    this.onLog = () => {};
  }

  get barSec() { return (60 / this.bpm) * this.beatsPerBar; }

  init() {
    if (!this.ctx) this.ctx = new AudioContext();
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  start() {
    this.init();
    if (this.isPlaying) return;
    this.isPlaying = true;
    this.loopIndex = 0;
    this.loopStartTime = this.ctx.currentTime + 0.05;
    this.scheduleBar(this.loopStartTime);

    this.timerId = setInterval(() => {
      const nextStart = this.loopStartTime + this.barSec;
      // 次の小節開始の100ms前に先読み予約する
      if (this.ctx.currentTime + 0.1 >= nextStart) {
        this.loopIndex++;
        this.loopStartTime = nextStart;
        this.scheduleBar(this.loopStartTime);
      }
    }, 20);
  }

  stop() {
    this.isPlaying = false;
    clearInterval(this.timerId);
  }

  scheduleBar(barStart) {
    // 1. メトロノーム（4拍分）
    const beatSec = 60 / this.bpm;
    for (let b = 0; b < this.beatsPerBar; b++) {
      playDrum(this.ctx, 'click', barStart + b * beatSec);
    }
    // 2. パッドイベント予約（一周後に発音）
    for (const ev of this.padEvents) {
      playDrum(this.ctx, ev.type, barStart + ev.offset);
    }
    // 3. 録音済みボーカル/楽器ループ再生
    if (this.vocalBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.vocalBuffer;
      src.connect(this.ctx.destination);
      src.start(barStart);
    }
    // 4. 録音予約が入っていれば小節頭から録音開始
    if (this.armRecord && !this.isRecording) {
      this.armRecord = false;
      this.recordOneBar();
    }
  }

  // BT出力レイテンシを引いて一周後の同じ位置に予約
  hitPad(type) {
    if (!this.isPlaying) return;
    const intended = this.ctx.currentTime - (this.btOutMs / 1000);
    const offset = (((intended - this.loopStartTime) % this.barSec) + this.barSec) % this.barSec;
    this.padEvents.push({ type, offset });
    this.onLog(`🥁 ${type} 予約 (小節内 ${offset.toFixed(3)}s)`);
  }

  clearPads() { this.padEvents = []; this.onLog('🧹 パッド全消去'); }
  clearVocal() { this.vocalBuffer = null; this.onLog('🧹 録音トラック消去'); }

  // マイナスオフセット分だけ長めに無圧縮録音し、頭をカットして1小節にする
  async recordOneBar() {
    this.isRecording = true;
    this.onLog('🔴 録音中... (1小節 + オフセット分)');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    });
    const src = this.ctx.createMediaStreamSource(stream);
    const proc = this.ctx.createScriptProcessor(4096, 1, 1);
    const offsetSec = this.recMinusMs / 1000;
    const needSamples = Math.floor((this.barSec + offsetSec) * this.ctx.sampleRate);
    const chunks = [];
    let total = 0;

    proc.onaudioprocess = (e) => {
      const ch = e.inputBuffer.getChannelData(0);
      chunks.push(new Float32Array(ch));
      total += ch.length;
      if (total >= needSamples) {
        proc.disconnect();
        src.disconnect();
        stream.getTracks().forEach(t => t.stop());
        this.finalizeRecording(chunks, total, offsetSec);
      }
    };
    src.connect(proc);
    proc.connect(this.ctx.destination);
  }

  finalizeRecording(chunks, total, offsetSec) {
    const full = new Float32Array(total);
    let pos = 0;
    for (const c of chunks) { full.set(c, pos); pos += c.length; }

    const skip = Math.floor(offsetSec * this.ctx.sampleRate);
    const len = Math.floor(this.barSec * this.ctx.sampleRate);
    const trimmed = full.slice(skip, skip + len);

    const buf = this.ctx.createBuffer(1, trimmed.length, this.ctx.sampleRate);
    buf.copyToChannel(trimmed, 0);
    this.vocalBuffer = buf;
    this.isRecording = false;
    this.onLog(`✅ 録音完了！マイナスオフセット -${this.recMinusMs}ms 適用済み`);
  }
}
