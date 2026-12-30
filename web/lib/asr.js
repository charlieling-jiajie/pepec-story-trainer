/**
 * 浏览器内语音识别（Whisper-tiny.en，ONNX + WASM）
 * - 按需加载：只有用户点击「识别我说的」才下载约 43MB 模型（建议 Wi-Fi 首次下载）
 * - 全程本地推理，录音不出浏览器；手机链接使用优先
 * - 微信内置浏览器不启用（见 asrEnv），手机浏览器正常启用
 *
 * v1.1（移植自 pepec900 v2.1，适配长录音）：
 * - 长音频分块：chunk_length_s 30 + stride_length_s 5。bundled transformers.js
 *   2.17.2 的 Whisper pipeline 支持该参数；不传时特征提取会把 >30 秒音频
 *   直接截到 30 秒，后半篇全漏。max_new_tokens 按「每块」时长限制（pipeline
 *   对每块分别调用 generate），不会把长音频总输出截断。
 * - 送识别前预处理：80Hz 高通 + 掐头去尾静音（留 150ms 防切弱辅音）+
 *   RMS 归一（峰值归一会被单个爆音带偏），减少静音段幻觉。
 * - 不使用参考文本偏置：训练器靠 ASR 当独立裁判，偏置会掩盖真实漏说。
 */

const MODEL = 'whisper-tiny-en';
let pipePromise = null;

export function asrEnv() {
  const ua = (typeof navigator !== 'undefined' ? navigator.userAgent : '') || '';
  const wechat = /MicroMessenger/i.test(ua);
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  const wasm = typeof WebAssembly === 'object';
  let reason = '', warn = '';
  if (wechat) reason = '微信内置浏览器跑不动识别模型：点右上角「···」→「在浏览器打开」后再试';
  else if (!wasm) reason = '当前浏览器不支持 WebAssembly，无法本地识别';
  else if (mobile) warn = '手机识别：首次需下载约 43MB 模型（建议 Wi-Fi），之后识别耗时约与录音时长同量级（90 秒录音约 1–3 分钟），识别时请勿锁屏';
  return { wechat, mobile, wasm, ok: !reason, reason, warn };
}

export async function loadASR(onProgress) {
  if (!pipePromise) {
    pipePromise = (async () => {
      const mod = await import('./transformers/transformers.min.js?v=3');
      const { pipeline, env } = mod;
      env.allowRemoteModels = false;
      env.allowLocalModels = true;
      env.localModelPath = new URL('../models/', import.meta.url).href;
      env.backends.onnx.wasm.wasmPaths = new URL('./transformers/', import.meta.url).href;
      // 未开启 COOP/COEP 时 SharedArrayBuffer 不可用，必须单线程
      env.backends.onnx.wasm.numThreads = 1;
      return pipeline('automatic-speech-recognition', MODEL, {
        quantized: true,
        progress_callback: onProgress,
      });
    })();
    pipePromise.catch(() => { pipePromise = null; });
  }
  return pipePromise;
}

/**
 * 识别前预处理：80Hz 高通、掐头去尾静音、RMS 归一。
 * 静音不承载信息，却容易让 Whisper 幻觉出无关词（长录音头尾尤其明显）。
 */
export function prepAudio(samples) {
  const sr = 16000;
  const hp = new Float32Array(samples.length);
  const rc = 1 / (2 * Math.PI * 80), dt = 1 / sr, alpha = rc / (rc + dt);
  let prevIn = 0, prevOut = 0;
  for (let i = 0; i < samples.length; i++) {
    const y = alpha * (prevOut + samples[i] - prevIn);
    hp[i] = y; prevIn = samples[i]; prevOut = y;
  }
  samples = hp;
  const frame = Math.round(sr * 0.01);            // 10ms 帧
  const rms = [];
  for (let i = 0; i + frame <= samples.length; i += frame) {
    let s = 0;
    for (let j = 0; j < frame; j++) s += samples[i + j] * samples[i + j];
    rms.push(Math.sqrt(s / frame));
  }
  if (!rms.length) return samples;
  const peak = Math.max(...rms, 1e-6);
  const gate = Math.max(peak * 0.04, 1e-4);       // 相对静音门限
  let lo = 0, hi = rms.length - 1;
  while (lo <= hi && rms[lo] < gate) lo++;
  while (hi >= lo && rms[hi] < gate) hi--;
  if (lo > hi) { lo = 0; hi = rms.length - 1; }   // 全程低电平：不裁剪
  const pad = 15;   // 150ms：首尾弱辅音（t/k/s）能量低，留边防切掉
  const a = Math.max(0, (lo - pad)) * frame;
  const b = Math.min(samples.length, (hi + pad + 1) * frame);
  const out = samples.subarray(a, Math.max(b, a + 1));
  // RMS 归一到 0.12，峰值封顶 0.9，增益上限 24x（防把底噪一起放大成幻觉）
  let mx = 1e-6, sq = 0;
  for (let i = 0; i < out.length; i++) { mx = Math.max(mx, Math.abs(out[i])); sq += out[i] * out[i]; }
  const outRms = Math.sqrt(sq / Math.max(1, out.length)) || 1e-6;
  const gain = Math.min(0.9 / mx, 0.12 / outRms, 24);
  const norm = new Float32Array(out.length);
  for (let i = 0; i < out.length; i++) norm[i] = out[i] * gain;
  return norm;
}

/** 长音频分块计划（可单测）：步进 = 30-2*5 = 20 秒/块。
 *  max_new_tokens 按每块时长限制，防幻觉长尾；长音频靠分块拼接，总输出不受此限。 */
export function chunkPlan(durS) {
  const chunkS = 30, strideS = 5;
  const totalChunks = Math.max(1, Math.ceil(Math.max(0, durS - 2 * strideS) / (chunkS - 2 * strideS)));
  const maxNew = Math.min(224, Math.max(32, Math.ceil(Math.min(durS, chunkS) * 6) + 20));
  return { chunkS, strideS, totalChunks, maxNew };
}

/**
 * @param {Float32Array} samples 16kHz 单声道
 * onProgress 除模型下载进度外，还会收到 {status:'chunk', done, total}
 * （长音频逐块识别进度，total 为估算块数）。
 */
export async function transcribe(samples, onProgress, opts = {}) {
  if (!samples || !samples.length) throw new Error('录音为空，无法识别');
  if (samples.length < 1600) throw new Error('录音太短（<0.1 秒），无法识别');
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  if (peak < 0.01) throw new Error('录音音量太低，请靠近手机重录');
  const asr = await loadASR(onProgress);
  const audio = new Float32Array(opts.prep === false ? samples : prepAudio(samples));
  const durS = audio.length / 16000;
  const { chunkS, strideS, totalChunks, maxNew } = chunkPlan(durS);
  let doneChunks = 0;
  const out = await asr(audio, {
    chunk_length_s: chunkS,
    stride_length_s: strideS,
    max_new_tokens: maxNew,
    chunk_callback: () => {
      doneChunks++;
      if (onProgress) onProgress({ status: 'chunk', done: doneChunks, total: totalChunks });
    },
  });
  return String((out && out.text) || '').trim();
}
