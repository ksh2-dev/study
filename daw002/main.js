// main.js - UIの動的生成と LoopEngine の接続
import { LoopEngine } from './engine.js';

const engine = new LoopEngine();
const app = document.getElementById('app');

// ログ表示エリア
const logBox = document.createElement('div');
logBox.style.cssText = 'background:#27272a; padding:12px; border-radius:8px; margin-top:16px; font-size:14px;';
logBox.textContent = '準備完了（「▶ 再生スタート」を押してください）';
engine.onLog = (msg) => { logBox.textContent = msg; };

// ボタン生成ヘルパー
function makeBtn(label, bg, onClick) {
  const btn = document.createElement('button');
  btn.textContent = label;
  btn.style.cssText = `background:${bg}; color:white; border:none; padding:12px 16px; margin:4px; border-radius:8px; font-size:15px; font-weight:bold; cursor:pointer;`;
  btn.onclick = onClick;
  return btn;
}

// スライダー生成ヘルパー
function makeSlider(label, min, max, initial, unit, onChange) {
  const wrap = document.createElement('div');
  wrap.style.cssText = 'margin:12px 0; background:#27272a; padding:10px; border-radius:8px;';
  const text = document.createElement('div');
  text.textContent = `${label}: ${initial}${unit}`;
  const input = document.createElement('input');
  input.type = 'range';
  input.min = min; input.max = max; input.value = initial;
  input.style.cssText = 'width:100%; margin-top:6px;';
  input.oninput = () => {
    const val = Number(input.value);
    text.textContent = `${label}: ${val}${unit}`;
    onChange(val);
  };
  wrap.append(text, input);
  return wrap;
}

// 1. トランスポート（再生・停止・録音予約）
const transportDiv = document.createElement('div');
transportDiv.append(
  makeBtn('▶ 再生スタート', '#22c55e', () => { engine.start(); engine.onLog('▶ ループ再生中'); }),
  makeBtn('■ 停止', '#71717a', () => { engine.stop(); engine.onLog('■ 停止'); }),
  makeBtn('● 次の小節から録音', '#ef4444', () => { engine.armRecord = true; engine.onLog('⏳ 次の小節頭で録音開始待機...'); }),
  makeBtn('🗑 パッド消去', '#52525b', () => engine.clearPads()),
  makeBtn('🗑 録音消去', '#52525b', () => engine.clearVocal())
);

// 2. ドラムパッド（タップするとBTレイテンシを引いて一周後に発音）
const padDiv = document.createElement('div');
padDiv.style.marginTop = '12px';
padDiv.append(
  makeBtn('🥁 Kick', '#3b82f6', () => engine.hitPad('kick')),
  makeBtn('🥁 Snare', '#8b5cf6', () => engine.hitPad('snare')),
  makeBtn('🥁 HiHat', '#eab308', () => engine.hitPad('hihat'))
);

const padDiv2 = document.createElement('div');
padDiv2.style.marginTop = '12px';
padDiv2.append(
  makeBtn('🥁 BD', '#3b82f6', () => engine.hitPad('bd')),
  makeBtn('🥁 SD', '#8b5cf6', () => engine.hitPad('sd')),
  makeBtn('🥁 CH', '#eab308', () => engine.hitPad('maraca')),
  makeBtn('🥁 OH', '#eab308', () => engine.hitPad('cy'))
);

const padDiv3 = document.createElement('div');
padDiv3.style.marginTop = '12px';
padDiv3.append(
  makeBtn('🥁 LT', '#3b82f6', () => engine.hitPad('low_conga')),
  makeBtn('🥁 HT', '#8b5cf6', () => engine.hitPad('high_conga')),
  makeBtn('🥁 RM', '#eab308', () => engine.hitPad('click')),
  makeBtn('🥁 CL', '#eab308', () => engine.hitPad('claves'))
);

// 3. レイテンシ調整スライダー
const slidersDiv = document.createElement('div');
slidersDiv.append(
  makeSlider('BT出力レイテンシ（パッド一周後発音用）', 0, 500, engine.btOutMs, 'ms', (v) => engine.btOutMs = v),
  makeSlider('録音マイナスオフセット（頭出し補正用）', 0, 600, engine.recMinusMs, 'ms', (v) => engine.recMinusMs = v),
  makeSlider('BPM（テンポ）', 60, 180, engine.bpm, ' BPM', (v) => engine.bpm = v)
);

app.append(transportDiv, padDiv, padDiv2, padDiv3,
           slidersDiv, logBox);
