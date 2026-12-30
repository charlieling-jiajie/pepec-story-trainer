// PEPEC Part 4 故事复诵训练 — 交互 + 录音 + Route A 信息点评分 + 训练记录
import { STORIES, CAT_EN } from './data/stories.js?v=3';
import { asrEnv, transcribe } from './lib/asr.js?v=3';
import { toUnits, expandAbbr } from './lib/diff.js?v=3';

const ASSET_V = '?v=3';   // 资源版本：改版递增，import 链与参考音统一带版本号防旧缓存

const $ = (id) => document.getElementById(id);
const ABBR = { fl: 'flight level', ils: 'i l s', vor: 'v o r', gps: 'g p s' };
const LS_KEY = 'pepec-story-progress-v1';

/* ---------------- 进度存储 ---------------- */
function loadProgress() {
  try {
    const p = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    return { perStory: p.perStory || {}, wrongBook: p.wrongBook || [], lastIdx: p.lastIdx || 0 };
  } catch { return { perStory: {}, wrongBook: [], lastIdx: 0 }; }
}
function saveProgress(p) { localStorage.setItem(LS_KEY, JSON.stringify(p)); }
const progress = loadProgress();

/* ---------------- 篇目选择 ---------------- */
let idx = 0;
let gen = 0;              // 篇目代次：异步识别完成时校验，防结果串篇
let starting = false;     // getUserMedia 进行中，防连点开两路流
let recording = false;
let asrRunning = false;
const busy = () => starting || recording || asrRunning;
function shortTitle(story) { return story.title.replace(/^Story \d+ · /, ''); }

$('picker').innerHTML = STORIES.map((s, i) =>
  `<button class="pick" data-i="${i}">${s.id}. ${shortTitle(s)}</button>`).join('');
$('picker').addEventListener('click', (e) => {
  const b = e.target.closest('.pick');
  if (b) selectStory(+b.dataset.i);
});

function selectStory(i) {
  if (busy()) {   // 录音/识别中禁止切篇（与 pepec900 一致），防分数记到新篇
    $('recState').textContent = recording || starting
      ? '录音中不能切篇，请先停止录音' : '识别中不能切篇，请等识别完成';
    return;
  }
  idx = i;
  progress.lastIdx = i;
  saveProgress(progress);
  renderStory();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ---------------- 渲染当前篇 ---------------- */
function renderStory() {
  gen++;            // 切篇/重来即作废上一代异步结果
  const s = STORIES[idx];
  $('storyTitle').textContent = `— ${s.title}`;
  $('refAudio').src = s.audio + ASSET_V;
  $('origText').textContent = s.text;
  $('zhText').textContent = s.zh;
  $('spokenText').textContent = s.spoken;
  $('textPanel').classList.add('hidden');
  $('result').innerHTML = '';
  $('asrProgress').textContent = '';
  $('selfResult').innerHTML = '';
  $('recState').textContent = '未录音';
  $('btnRec').textContent = '● 开始录音';
  $('btnRec').disabled = false;
  $('btnPlayMine').disabled = true;
  $('btnAsr').disabled = true;
  recBlob = null; recDur = 0;
  $('selfCheck').innerHTML = s.units.map(u =>
    `<label class="selfItem"><input type="checkbox" data-w="${u.w}" data-num="${u.num || ''}">
     <span>${u.en}</span><em>${CAT_EN[u.cat] || u.cat} · ${u.w} pts</em></label>`).join('');
  document.querySelectorAll('.pick').forEach((b, j) =>
    b.classList.toggle('active', j === idx));
  renderStats();
}

$('btnText').onclick = () => $('textPanel').classList.toggle('hidden');

const env = asrEnv();
if (!env.ok) {
  $('envWarn').innerHTML = `⚠️ ${env.reason}`;
  $('btnAsr').title = env.reason;
} else if (env.warn) {
  $('envWarn').innerHTML = `⚠️ ${env.warn}`;
}

/* ---------------- 录音 ---------------- */
let rec = null, recBlob = null, recDur = 0;

function cleanupStream(stream) {
  if (stream) stream.getTracks().forEach(t => t.stop());
}

$('btnRec').onclick = async () => {
  if (recording && rec) { rec.stop(); return; }
  if (starting || asrRunning) return;      // 连点/识别中不重复开流
  starting = true;
  $('btnRec').disabled = true;
  $('btnRec').textContent = '申请麦克风…';
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    starting = false;
    $('btnRec').disabled = false;
    $('btnRec').textContent = '● 开始录音';
    $('recState').textContent = '无法访问麦克风：' + e.message;
    return;
  }
  // 本次录音的实例全部局部捕获：停止后立刻再录不会串上一段的数据
  const chunks = [];
  const myGen = gen;
  const startAt = Date.now();
  let recorder;
  try {
    try { recorder = new MediaRecorder(stream, { audioBitsPerSecond: 128000 }); }
    catch { recorder = new MediaRecorder(stream); }
  } catch (e) {
    starting = false;
    cleanupStream(stream);
    $('btnRec').disabled = false;
    $('btnRec').textContent = '● 开始录音';
    $('recState').textContent = '本机不支持录音：' + e.message;
    return;
  }
  rec = recorder;
  let timer = null;
  const finish = (errMsg) => {
    clearInterval(timer);
    cleanupStream(stream);
    if (rec === recorder) rec = null;
    recording = false;
    $('btnRec').disabled = false;
    $('btnRec').textContent = '● 开始录音';
    if (errMsg) { $('recState').textContent = errMsg; return; }
    if (myGen !== gen) return;             // 已切篇（正常路径被 busy 拦截）：丢弃
    recDur = (Date.now() - startAt) / 1000;
    recBlob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
    $('recState').textContent = `已录 ${recDur.toFixed(1)} 秒（点「识别我说的」评分）`;
    $('btnPlayMine').disabled = false;
    $('btnAsr').disabled = !env.ok;
  };
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  recorder.onstop = () => finish(null);
  recorder.onerror = (e) => finish('录音出错：' + ((e.error && e.error.message) || '未知错误') + '，请重录');
  try {
    recorder.start();
  } catch (e) {
    starting = false;
    finish('录音启动失败：' + e.message);
    return;
  }
  starting = false;
  recording = true;
  recBlob = null; recDur = 0;
  $('btnRec').disabled = false;
  $('btnRec').textContent = '■ 停止';
  $('btnAsr').disabled = true;
  $('btnPlayMine').disabled = true;
  $('result').innerHTML = '';
  $('asrProgress').textContent = '';
  $('recState').textContent = '录音中… 0 秒（录音中不能切篇）';
  timer = setInterval(() => {
    const sec = (Date.now() - startAt) / 1000;
    $('recState').textContent = `录音中… ${sec.toFixed(0)} 秒（上限 180 秒）`;
    if (sec >= 180 && recorder.state === 'recording') recorder.stop();
  }, 500);
};

$('btnPlayMine').onclick = () => {
  if (!recBlob) return;
  new Audio(URL.createObjectURL(recBlob)).play();
};

/* ---------------- 录音 → 16kHz Float32 ---------------- */
// 用 OfflineAudioContext 重采样（浏览器内置抗混叠低通），不用抽点降采样
async function blobToSamples(blob) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  let buf;
  try {
    buf = await ctx.decodeAudioData(await blob.arrayBuffer());
  } finally { ctx.close(); }
  const target = 16000;
  if (buf.sampleRate === target && buf.numberOfChannels === 1)
    return new Float32Array(buf.getChannelData(0));
  const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (OfflineCtx) {
    const len = Math.max(1, Math.ceil(buf.duration * target));
    const off = new OfflineCtx(1, len, target);   // 单声道输出自动混音
    const src = off.createBufferSource();
    src.buffer = buf;
    src.connect(off.destination);
    src.start();
    const rendered = await off.startRendering();
    return new Float32Array(rendered.getChannelData(0));
  }
  // 兜底（极老浏览器）：线性插值，仍好于抽点
  const ch = buf.getChannelData(0);
  const ratio = buf.sampleRate / target;
  const out = new Float32Array(Math.floor(ch.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const pos = i * ratio, j = Math.floor(pos), f = pos - j;
    out[i] = ch[j] * (1 - f) + (ch[j + 1] || ch[j]) * f;
  }
  return out;
}

/* ---------------- 匹配引擎（Route A） ---------------- */
const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'or', 'was', 'were', 'is', 'in',
  'on', 'for', 'with', 'that', 'it', 'its', 'would', 'be', 'been', 'he', 'she', 'they',
  'his', 'her', 'their', 'this', 'at', 'from', 'as', 'but', 'so', 'by', 'about', 'during',
  'after', 'before', 'when', 'had', 'has', 'have', 'could', 'should', 'there']);

function stem(w) {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && w.endsWith('es')) return w.slice(0, -2);
  if (w.length > 4 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  return w;
}

function lev(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++)
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

// 文本 → 匹配单元：词（去停用词+词干）/ 数值 / 字母组
// 字母 A 的读法归一：ei / eh / ay / a（单独成词）视为同一单元
function matchUnits(text) {
  const t = String(text || '').replace(/\b(ei|eh|ay)\b/gi, 'a');
  return toUnits(expandAbbr(t, ABBR))
    .filter(u => u.kind !== 'word' || !STOP.has(u.s))
    .map(u => u.kind === 'word' ? { ...u, s: stem(u.s) } : u);
}

function unitMatch(vu, tu) {
  if (vu.s === tu.s) return true;
  if (vu.kind === 'word' && tu.kind === 'word' && vu.s.length >= 5 && lev(vu.s, tu.s) <= 1) return true;
  return false;
}

function hitVariant(vUnits, tUnits, used) {
  for (let i = 0; i < vUnits.length; i++) {
    let found = -1;
    for (let j = 0; j < tUnits.length; j++) {
      if (used[j]) continue;
      if (unitMatch(vUnits[i], tUnits[j])) { found = j; break; }
    }
    if (found < 0) return false;
    used[found] = true;
  }
  return true;
}

function compact(units) { return units.map(u => u.s).join(''); }

// 英文数词 → 数值（补 diff.js 只认 0–9 的缺口：teens/tens + 复合）
const W2N = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const UNIT1 = { one: 1, two: 2, three: 3, tree: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, niner: 9 };

function numCandidates(text) {
  const set = new Set();
  for (const u of toUnits(text)) if (u.kind === 'num') set.add(u.s);
  const w = String(text || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  for (let i = 0; i < w.length; i++) {
    let v = null;
    if (w[i] in W2N) {
      v = W2N[w[i]];
      if (w[i + 1] in UNIT1) { v += UNIT1[w[i + 1]]; i++; }         // thirty seven → 37
    } else if (w[i] in UNIT1) {
      v = UNIT1[w[i]];
    } else continue;
    if (w[i + 1] === 'hundred') { v = (v || 1) * 100; i++; }         // fifteen hundred → 1500
    if (w[i + 1] === 'thousand') { v = (v || 1) * 1000; i++; }       // twelve thousand → 12000
    set.add(String(v));
  }
  return set;
}

function matchUnit(u, tUnits, tCompact) {
  for (const v of u.variants) {
    const vUnits = matchUnits(v);
    if (vUnits.length && hitVariant(vUnits, tUnits, new Array(tUnits.length).fill(false)))
      return v;
    const cv = compact(vUnits);
    if (cv.length >= 3 && tCompact.includes(cv)) return v;
  }
  return null;
}

function findProbes(text, probes) {
  const t = ' ' + text.toLowerCase().replace(/[^a-z0-9 ]/g, ' ') + ' ';
  return probes
    .map(p => ({ label: p.label, hits: p.words.filter(w => t.includes(' ' + w.replace(/[^a-z0-9 ]/g, '') + ' ') || t.includes(w)) }))
    .filter(p => p.hits.length);
}

function countWords(text) {
  return String(text || '').trim().split(/\s+/).filter(Boolean).length;
}

function scoreAll(hypText, storyIdx = idx, dur = recDur) {
  const s = STORIES[storyIdx];
  const tUnits = matchUnits(hypText);
  const tCompact = compact(tUnits);
  const tNums = numCandidates(hypText);
  let wHit = 0, wAll = 0;
  const rows = [];
  let numOk = 0, numAll = 0;
  for (const u of s.units) {
    const via = matchUnit(u, tUnits, tCompact);
    let numOkU = null;
    if (u.num) {
      numAll++;
      numOkU = tNums.has(u.num) || tCompact.includes(u.num);
      if (numOkU) numOk++;
    }
    if (via) wHit += u.w;
    wAll += u.w;
    rows.push({ ...u, hit: !!via, via, numOkU });
  }
  const probes = findProbes(hypText, s.probes);
  const words = countWords(hypText);
  const wpm = dur > 0 ? Math.round(words / (dur / 60)) : 0;
  const [lo, hi] = s.refWpm;
  const flu = wpm >= lo && wpm <= hi ? 1 : 0.5;
  const cov = wAll ? wHit / wAll : 0;
  const num = numAll ? numOk / numAll : 1;
  let total = Math.round(70 * cov + 15 * num + 15 * flu - 5 * probes.length);
  total = Math.max(0, Math.min(100, total));
  return { rows, probes, words, wpm, cov, num, flu, total, numOk, numAll, wHit, wAll };
}

/* ---------------- 识别 + 结果渲染 ---------------- */
$('btnAsr').onclick = async () => {
  if (!recBlob || asrRunning || recording || starting) return;
  // 捕获本次识别的篇目/录音/代次：完成时校验，过期结果丢弃不串篇
  const myGen = gen, storyIdx = idx, blob = recBlob, dur = recDur;
  asrRunning = true;
  $('btnAsr').disabled = true;
  $('btnRec').disabled = true;
  $('btnReset').disabled = true;
  $('asrProgress').textContent = '准备中…';
  try {
    const samples = await blobToSamples(blob);
    const files = new Map();   // 下载进度按文件聚合，避免逐文件百分比跳动
    let shownPct = -1;
    const hyp = await transcribe(samples, (p) => {
      if (!p || myGen !== gen) return;
      if (p.status === 'progress' && p.total) {
        files.set(p.file || 'model', [p.loaded, p.total]);
        let loaded = 0, total = 0;
        for (const [l, t] of files.values()) { loaded += l; total += t; }
        const pct = total ? Math.round(loaded / total * 100) : 0;
        if (pct !== shownPct) {
          shownPct = pct;
          $('asrProgress').textContent = `下载识别模型 ${pct}%（约 43MB，仅首次，建议 Wi-Fi）`;
        }
      } else if (p.status === 'chunk') {
        $('asrProgress').textContent =
          `识别中… 第 ${Math.min(p.done, p.total)}/${p.total} 段（耗时约与录音时长同量级，请勿锁屏/切篇）`;
      }
    });
    if (myGen !== gen) return;             // 识别期间已切篇/重来：丢弃
    $('asrProgress').textContent = '识别完成';
    const r = scoreAll(hyp, storyIdx, dur);
    renderResult(r, hyp, dur);
    recordScore(r.total, storyIdx);
  } catch (e) {
    if (myGen === gen) $('asrProgress').textContent = '识别失败：' + e.message;
  } finally {
    asrRunning = false;
    if (myGen === gen) {
      $('btnAsr').disabled = !recBlob || !env.ok;
      $('btnRec').disabled = false;
      $('btnReset').disabled = false;
    }
  }
};

function renderResult(r, hyp, dur = recDur) {
  const covPct = Math.round(r.cov * 100);
  const cls = r.total >= 80 ? 'good' : r.total >= 60 ? 'mid' : 'bad';
  let html = `<div class="score ${cls}">
    <div class="big">${r.total}<span>分</span></div>
    <div class="detail">
      信息点覆盖 <b>${covPct}%</b>（${r.wHit}/${r.wAll} 权重）
      · 数字 <b>${r.numOk}/${r.numAll}</b>
      · 语速 <b>${r.wpm}</b> 词/分（${dur.toFixed(0)} 秒 / ${r.words} 词）
      ${r.probes.length ? `· <b class="bad">疑似串题 ${r.probes.length} 处</b>` : ''}
    </div></div>`;
  html += '<table class="units"><tr><th>信息点</th><th>类别</th><th>结果</th></tr>';
  for (const u of r.rows) {
    const mark = u.hit ? '✅' : '❌';
    const num = u.num ? (u.numOkU ? ' 数字✓' : ' <b class="bad">数字✗</b>') : '';
    const via = u.via ? `<span class="via">命中说法：${u.via}</span>` : '';
    html += `<tr class="${u.hit ? 'ok' : 'no'}"><td>${u.label}${via}</td><td>${u.cat}</td><td>${mark}${num}</td></tr>`;
  }
  html += '</table>';
  if (r.probes.length) {
    html += '<div class="warn">⚠️ 疑似把其他故事的内容混进来了：'
      + r.probes.map(p => `${p.label}（${p.hits.join('/')}）`).join('；') + '</div>';
  }
  html += `<details><summary>识别原文（点开核对）</summary><p class="mono">${hyp}</p></details>`;
  html += `<details><summary>漏掉的信息点（中文提示）</summary><p>${
    r.rows.filter(u => !u.hit).map(u => u.label).join('；') || '无，全命中'}</p></details>`;
  $('result').innerHTML = html;
}

/* ---------------- 自查清单 ---------------- */
$('btnSelf').onclick = () => {
  const boxes = [...$('selfCheck').querySelectorAll('input')];
  let wHit = 0, wAll = 0, numOk = 0, numAll = 0;
  for (const b of boxes) {
    const w = +b.dataset.w;
    wAll += w;
    if (b.checked) wHit += w;
    if (b.dataset.num) { numAll++; if (b.checked) numOk++; }
  }
  const cov = Math.round((wHit / wAll) * 100);
  $('selfResult').innerHTML = `自查覆盖率 <b>${cov}%</b>（${wHit}/${wAll} 权重，数字点 ${numOk}/${numAll}）`
    + (cov >= 80 ? ' 👏 关键信息基本齐了' : cov >= 50 ? ' 👍 主线有了，再补细节' : ' 💪 多听一遍，注意问题→处置→结局的链条');
};

/* ---------------- 训练记录 ---------------- */
function recordScore(total, storyIdx = idx) {
  const key = String(STORIES[storyIdx].id);
  const st = progress.perStory[key] || { count: 0, best: 0 };
  st.count++;
  st.best = Math.max(st.best, total);
  st.last = total;
  progress.perStory[key] = st;
  const wid = STORIES[storyIdx].id;
  if (total < 70 && !progress.wrongBook.includes(wid)) progress.wrongBook.push(wid);
  if (total >= 85) progress.wrongBook = progress.wrongBook.filter(x => x !== wid);
  saveProgress(progress);
  renderStats();
}

function renderStats() {
  const entries = Object.entries(progress.perStory);
  const totalPrac = entries.reduce((a, [, v]) => a + v.count, 0);
  let html = totalPrac
    ? `共练习 <b>${totalPrac}</b> 次：<br>` + entries.map(([k, v]) => {
        const s = STORIES.find(x => String(x.id) === k);
        return `<span class="statChip">${s ? shortTitle(s) : k} · ${v.count}次 · 最高${v.best}</span>`;
      }).join(' ')
    : '还没有练习记录。';
  $('stats').innerHTML = html;
  $('wrongBook').innerHTML = progress.wrongBook.length
    ? '<div class="wrongTitle">错题本（低于 70 分自动收录，85 分以上自动移出）：</div>'
      + progress.wrongBook.map(id => {
          const s = STORIES.find(x => x.id === id);
          return `<button class="wrongChip" data-i="${STORIES.indexOf(s)}">${s ? shortTitle(s) : id}</button>`;
        }).join(' ')
    : '';
}

$('wrongBook').addEventListener('click', (e) => {
  const b = e.target.closest('.wrongChip');
  if (b) selectStory(+b.dataset.i);
});

$('btnClear').onclick = () => {
  if (!confirm('确定清空全部训练记录？')) return;
  progress.perStory = {}; progress.wrongBook = [];
  saveProgress(progress);
  renderStats();
};

$('btnReset').onclick = () => { if (!busy()) renderStory(); };

/* ---------------- 启动 ---------------- */
(function init() {
  const m = location.hash.match(/^#s(\d+)$/);
  let start = progress.lastIdx || 0;
  if (m) {
    const id = +m[1];
    const j = STORIES.findIndex(s => s.id === id);
    if (j >= 0) start = j;
  }
  idx = Math.min(Math.max(0, start), STORIES.length - 1);
  renderStory();
})();
