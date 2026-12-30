// v1.1 本地回归测试：node tools/test_v11.mjs
// 覆盖 ASR 预处理（合成信号）、长音频分块计划、gen 过期丢弃模式、版本/文案静态检查。
// 不含真机结论：长音频是否完整转写需手机录 90 秒实测。
import { readFileSync } from 'node:fs';
import { prepAudio, chunkPlan, asrEnv } from '../web/lib/asr.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' ' + extra : ''}`);
  cond ? pass++ : fail++;
};
const SR = 16000;
const sine = (sec, amp, freq = 440) => {
  const a = new Float32Array(Math.round(sec * SR));
  for (let i = 0; i < a.length; i++) a[i] = amp * Math.sin(2 * Math.PI * freq * i / SR);
  return a;
};
const stats = (a) => {
  let mx = 0, sq = 0, sum = 0;
  for (const v of a) { mx = Math.max(mx, Math.abs(v)); sq += v * v; sum += v; }
  return { peak: mx, rms: Math.sqrt(sq / a.length), mean: sum / a.length, sec: a.length / SR };
};

// 1) 静音裁剪：1s 静音 + 2s 语音 + 1s 静音 → 约 2.3s（两端各留 150ms pad）
{
  const x = new Float32Array(4 * SR);
  x.set(sine(2, 0.05), SR);
  const y = prepAudio(x), st = stats(y);
  ok('trim silence to ~2.3s', st.sec > 2.1 && st.sec < 2.6, `got ${st.sec.toFixed(2)}s`);
  ok('rms normalized ~0.12', Math.abs(st.rms - 0.12) < 0.02, `rms=${st.rms.toFixed(3)}`);
  ok('peak capped <=0.9', st.peak <= 0.9 + 1e-6, `peak=${st.peak.toFixed(3)}`);
}
// 2) 极低音量：增益上限 24x，不把底噪放大到目标 RMS
{
  const st = stats(prepAudio(sine(2, 0.001)));
  ok('gain cap 24x on quiet input', st.rms < 0.05 && st.peak <= 0.03, // 高通起始瞬态使峰值略高于 24*0.001
    `rms=${st.rms.toFixed(4)} peak=${st.peak.toFixed(4)}`);
}
// 3) 大音量：峰值封顶
{
  const st = stats(prepAudio(sine(2, 1.0)));
  ok('loud input peak <=0.9', st.peak <= 0.9 + 1e-6, `peak=${st.peak.toFixed(3)}`);
}
// 4) 80Hz 高通去直流/低频隆隆
{
  const x = sine(2, 0.05); for (let i = 0; i < x.length; i++) x[i] += 0.5;
  const st = stats(prepAudio(x));
  ok('highpass removes DC', Math.abs(st.mean) < 0.01, `mean=${st.mean.toFixed(4)}`);
}
// 5) 长音频分块计划：90s→4 块、180s→9 块、10s→1 块；maxNew 按块不截总输出
{
  ok('chunkPlan 90s', chunkPlan(90).totalChunks === 4 && chunkPlan(90).maxNew === 200);
  ok('chunkPlan 180s', chunkPlan(180).totalChunks === 9);
  ok('chunkPlan 10s single', chunkPlan(10).totalChunks === 1 && chunkPlan(10).maxNew === 80);
  ok('chunk params 30/5', chunkPlan(90).chunkS === 30 && chunkPlan(90).strideS === 5);
}
// 6) gen 过期丢弃模式（与 app.js 相同校验逻辑的最小复刻）
{
  let gen = 0; const applied = [];
  const run = async (myGen, val) => { await new Promise(r => setTimeout(r, 5)); if (myGen === gen) applied.push(val); };
  const p1 = run(gen, 'old'); gen++; const p2 = run(gen, 'new');
  await Promise.all([p1, p2]);
  ok('stale gen result discarded', applied.join() === 'new', applied.join());
}
// 7) 静态检查：版本统一 ?v=3、手机文案、无「建议电脑」、分块参数已传
{
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  const asr = readFileSync(new URL('../web/lib/asr.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  ok('import chain versioned ?v=3',
    app.includes("stories.js?v=3") && app.includes("asr.js?v=3") && app.includes("diff.js?v=3")
    && asr.includes('transformers.min.js?v=3') && html.includes('app.js?v=3') && html.includes('styles.css?v=3'));
  ok('no stale ?v=2 / 建议电脑', !/(\?v=2|建议电脑|建议在电脑)/.test(app + asr + html));
  ok('chunk_length_s passed', asr.includes('chunk_length_s: chunkS') && asr.includes('stride_length_s: strideS'));
  ok('v1.1 label', html.includes('v1.1'));
  ok('asrEnv node-safe', typeof asrEnv().ok === 'boolean');
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
