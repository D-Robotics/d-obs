/** Self-contained blind A/B review page for human preference voting on two archived camera frames. */
import { createHash } from 'node:crypto';
import { VISION_BLIND_REVIEW_SCHEMA } from './vision-workshop-auto-tune-preview.js';
import { VISION_BLIND_REVIEW_REVIEWER_MAX_LENGTH, type VisionBlindReviewReveal, type VisionBlindReviewVoteRecord } from './vision-workshop-domain-types.js';

export const VISION_BLIND_REVIEW_VOTE_SCHEMA = 'rdk.vision-review.vote.v1';
export const VISION_BLIND_REVIEW_SUMMARY_SCHEMA = 'rdk.vision-review.summary.v1';
export { VISION_BLIND_REVIEW_MAX_REVIEWS_PER_EXPERIMENT, VISION_BLIND_REVIEW_MAX_VOTES, VISION_BLIND_REVIEW_REVIEWER_MAX_LENGTH } from './vision-workshop-domain-types.js';
export type { VisionBlindReviewImageMeta, VisionBlindReviewReveal, VisionBlindReviewVoteRecord, VisionBlindReviewRecord } from './vision-workshop-domain-types.js';

export interface VisionBlindReviewSide {
  mimeType: 'image/png';
  data: Buffer;
  width: number;
  height: number;
  sha256: string;
}

export interface VisionBlindReviewPageInput {
  reviewId: string;
  createdAt: string;
  sideA: VisionBlindReviewSide;
  sideB: VisionBlindReviewSide;
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!));

/** Build a neutral, self-contained HTML page that hides which side is which and exports a vote JSON. */
export function buildVisionBlindReviewPage(input: VisionBlindReviewPageInput): { pageHtml: string; pageSha256: string; schema: typeof VISION_BLIND_REVIEW_SCHEMA } {
  const reviewId = escapeHtml(input.reviewId);
  const createdAt = escapeHtml(input.createdAt);
  const imageA = 'data:image/png;base64,' + input.sideA.data.toString('base64');
  const imageB = 'data:image/png;base64,' + input.sideB.data.toString('base64');
  const pageHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>画质 A/B 盲评</title>
<style>
  :root { --bg:#f4f5f7; --card:#fff; --border:#e1e5ea; --ink:#161a20; --muted:#68707c; --accent:#2557d6; --accent-bg:#eaf0ff; --ok:#0f7b56; }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif; -webkit-font-smoothing:antialiased; }
  .wrap { max-width:1180px; margin:0 auto; padding:30px 20px 60px; }
  h1 { font-size:26px; margin:0 0 8px; letter-spacing:-.01em; }
  .meta { color:var(--muted); font-size:13px; line-height:1.7; margin-bottom:18px; }
  .bar { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px; }
  .bar button { appearance:none; border:1px solid var(--border); background:#fff; color:#3b4250; border-radius:999px; padding:7px 14px; font-size:13px; font-weight:600; cursor:pointer; }
  .bar button.on { background:var(--ink); border-color:var(--ink); color:#fff; }
  .stage { display:grid; grid-template-columns:1fr 1fr; gap:14px; }
  .stage.single { grid-template-columns:1fr; }
  .panel { background:var(--card); border:1px solid var(--border); border-radius:16px; overflow:hidden; }
  .panel.hidden { display:none; }
  .panel .label { padding:10px 14px; font-size:14px; font-weight:700; display:flex; justify-content:space-between; color:#2c3340; }
  .panel .label span { font-size:12px; font-weight:500; color:var(--muted); }
  .panel img { display:block; width:100%; height:auto; background:#111; cursor:zoom-in; }
  .panel img.zoom { cursor:zoom-out; }
  .form { margin-top:20px; background:var(--card); border:1px solid var(--border); border-radius:16px; padding:18px 20px; }
  .form h2 { font-size:16px; margin:0 0 12px; }
  .opts { display:flex; gap:10px; flex-wrap:wrap; margin-bottom:14px; }
  .opt { position:relative; }
  .opt input { position:absolute; opacity:0; }
  .opt span { display:inline-flex; align-items:center; gap:6px; border:1px solid var(--border); border-radius:999px; padding:9px 16px; font-size:14px; font-weight:600; cursor:pointer; background:#fff; }
  .opt input:checked + span { background:var(--accent-bg); border-color:var(--accent); color:var(--accent); }
  .field { margin-bottom:12px; }
  .field label { display:block; font-size:13px; color:#3b4250; margin-bottom:6px; font-weight:600; }
  .field select, .field textarea, .field input { width:100%; border:1px solid var(--border); border-radius:10px; padding:9px 11px; font-size:14px; font-family:inherit; background:#fff; color:var(--ink); }
  .field textarea { min-height:72px; resize:vertical; }
  .actions { display:flex; gap:10px; flex-wrap:wrap; align-items:center; margin-top:6px; }
  .actions button { appearance:none; border:1px solid var(--ink); background:var(--ink); color:#fff; border-radius:10px; padding:10px 18px; font-size:14px; font-weight:700; cursor:pointer; }
  .actions button.ghost { background:#fff; color:var(--ink); }
  .actions .hint { font-size:12.5px; color:var(--muted); }
  .out { width:100%; min-height:84px; margin-top:12px; border:1px solid var(--border); border-radius:10px; padding:10px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; background:#fafbfc; color:#2c3340; }
  .foot { margin-top:16px; font-size:12.5px; color:var(--muted); line-height:1.8; }
  @media (max-width:760px) { .stage { grid-template-columns:1fr; } .wrap { padding:22px 14px 44px; } }
</style>
</head>
<body>
<div class="wrap">
  <h1>画质 A/B 盲评</h1>
  <div class="meta">编号 ${reviewId} · 创建于 ${createdAt}<br>下面两张图来自同一相机、同一场景的两次实拍，仅调整了一组控制参数，左右顺序已随机。请按第一眼观感判断你更喜欢哪一张（关注整体亮度、对比、色彩、细节与是否过曝），不要猜测参数。</div>
  <div class="bar" id="bar">
    <button type="button" data-mode="both" class="on">并排查看</button>
    <button type="button" data-mode="A">只看 A</button>
    <button type="button" data-mode="B">只看 B</button>
    <button type="button" id="swap">交换左右位置</button>
  </div>
  <div class="stage" id="stage">
    <div class="panel" id="panelA">
      <div class="label"><span style="color:#161a20;font-size:14px;font-weight:700">画面 A</span><span>${input.sideA.width}×${input.sideA.height}</span></div>
      <img id="imgA" src="${imageA}" alt="画面 A">
    </div>
    <div class="panel" id="panelB">
      <div class="label"><span style="color:#161a20;font-size:14px;font-weight:700">画面 B</span><span>${input.sideB.width}×${input.sideB.height}</span></div>
      <img id="imgB" src="${imageB}" alt="画面 B">
    </div>
  </div>
  <div class="form">
    <h2>你的选择</h2>
    <div class="opts" id="opts">
      <label class="opt"><input type="radio" name="pref" value="A"><span>A 更好</span></label>
      <label class="opt"><input type="radio" name="pref" value="tie"><span>几乎一样 / 说不清</span></label>
      <label class="opt"><input type="radio" name="pref" value="B"><span>B 更好</span></label>
    </div>
    <div class="field">
      <label for="confidence">判断把握（1 很不确定 – 5 非常确定）</label>
      <select id="confidence"><option value="1">1</option><option value="2">2</option><option value="3" selected>3</option><option value="4">4</option><option value="5">5</option></select>
    </div>
    <div class="field">
      <label for="notes">理由（可选）</label>
      <textarea id="notes" maxlength="500" placeholder="例如：更通透 / 亮处不刺眼 / 颜色更自然 …"></textarea>
    </div>
    <div class="field">
      <label for="reviewer">评审者标识（可选，便于多人统计去重）</label>
      <input id="reviewer" maxlength="64" placeholder="例如：alice 或 评审-1；同一标识重复提交只保留最新一票">
    </div>
    <div class="actions">
      <button type="button" id="export">生成结果 JSON</button>
      <button type="button" id="copy" class="ghost">复制结果 JSON</button>
      <span class="hint" id="status">把导出的 JSON 交给组织者计分；页面不含两侧对应参数版本的信息。</span>
    </div>
    <textarea class="out" id="out" readonly placeholder="点击“生成结果 JSON”后显示"></textarea>
  </div>
  <div class="foot">这是辅助人工偏好的盲评页，不构成画质认证；可在任何隐私窗口或另一台设备打开，页面完全离线、无外部请求。</div>
</div>
<script>
(function () {
  var REVIEW_ID = ${JSON.stringify(input.reviewId)};
  var SCHEMA = ${JSON.stringify(VISION_BLIND_REVIEW_VOTE_SCHEMA)};
  var stage = document.getElementById('stage');
  var panelA = document.getElementById('panelA');
  var panelB = document.getElementById('panelB');
  var bar = document.getElementById('bar');
  var order = ['A', 'B'];
  function applyMode(mode) {
    stage.classList.toggle('single', mode !== 'both');
    panelA.classList.toggle('hidden', mode === 'B');
    panelB.classList.toggle('hidden', mode === 'A');
    Array.prototype.forEach.call(bar.querySelectorAll('button[data-mode]'), function (b) { b.classList.toggle('on', b.getAttribute('data-mode') === mode); });
  }
  bar.addEventListener('click', function (event) {
    var button = event.target.closest('button'); if (!button) return;
    if (button.id === 'swap') {
      order.reverse(); stage.insertBefore(order[0] === 'A' ? panelA : panelB, order[0] === 'A' ? panelB : panelA);
      return;
    }
    applyMode(button.getAttribute('data-mode'));
  });
  Array.prototype.forEach.call(document.querySelectorAll('.panel img'), function (img) {
    img.addEventListener('click', function () { img.classList.toggle('zoom'); });
  });
  var out = document.getElementById('out');
  var status = document.getElementById('status');
  function buildPayload() {
    var checked = document.querySelector('input[name="pref"]:checked');
    if (!checked) { alert('请先选择你更喜欢的画面'); return null; }
    var payload = {
      schema: SCHEMA, reviewId: REVIEW_ID, preference: checked.value,
      confidence: Number(document.getElementById('confidence').value),
      notes: document.getElementById('notes').value.slice(0, 500),
      submittedAt: new Date().toISOString()
    };
    var reviewer = document.getElementById('reviewer').value.trim().slice(0, 64);
    if (reviewer) payload.reviewerId = reviewer;
    return JSON.stringify(payload, null, 2);
  }
  function copyFallback(text) {
    out.value = text;
    try { out.focus(); out.select(); return document.execCommand('copy'); } catch (error) { return false; }
  }
  document.getElementById('export').addEventListener('click', function () {
    var text = buildPayload(); if (!text) return;
    out.value = text;
    status.textContent = '已生成；可点“复制结果 JSON”或从下方文本框复制后交给组织者。';
    try {
      var blob = new Blob([text], { type: 'application/json' });
      var link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'vision-review-' + REVIEW_ID.slice(0, 8) + '.json';
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(function () { URL.revokeObjectURL(link.href); }, 1000);
    } catch (error) {}
  });
  document.getElementById('copy').addEventListener('click', function () {
    var text = out.value || buildPayload(); if (!text) return;
    var copied = function () { status.textContent = '已复制到剪贴板，可直接粘贴给组织者。'; };
    var failed = function () { status.textContent = copyFallback(text) ? '已复制到剪贴板，可直接粘贴给组织者。' : '自动复制被浏览器拦截，请在下方文本框全选后手动复制。'; };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(copied, failed);
    } else { failed(); }
  });
})();
</script>
</body>
</html>`;
  return { pageHtml, pageSha256: createHash('sha256').update(pageHtml).digest('hex'), schema: VISION_BLIND_REVIEW_SCHEMA };
}

export interface VisionBlindReviewVote {
  preference: 'A' | 'B' | 'tie';
  confidence?: number;
  notes?: string;
  reviewId?: string;
  reviewerId?: string | null;
  voteId?: string;
  submittedAt?: string;
}

export interface VisionBlindReviewSummaryInput {
  reveal: { A: 'before' | 'after'; B: 'before' | 'after' };
  votes: VisionBlindReviewVote[];
}

export interface VisionBlindReviewSummary {
  schema: typeof VISION_BLIND_REVIEW_SUMMARY_SCHEMA;
  source: 'deterministic';
  offline: true;
  writesDevice: false;
  totalVotes: number;
  afterWins: number;
  beforeWins: number;
  ties: number;
  afterWinRate: number;
  decisiveWinRate: number | null;
  confidenceWeightedWinRate: number | null;
  meanConfidence: number;
  majority: 'after' | 'before' | 'tie' | 'no_decisive_votes';
  decisiveAgreement: number | null;
  unanimous: boolean;
  wilson95DecisiveWinRate: [number, number] | null;
  highConfidence: { total: number; afterWins: number; beforeWins: number; ties: number };
  reviewerCount: number;
  anonymousVotes: number;
  duplicateVotesIgnored: number;
  limitations: string[];
}

const round4 = (value: number) => Number(value.toFixed(4));

function wilsonInterval(successes: number, trials: number): [number, number] | null {
  if (!trials) return null;
  const z = 1.96;
  const p = successes / trials;
  const denominator = 1 + (z * z) / trials;
  const center = (p + (z * z) / (2 * trials)) / denominator;
  const margin = (z * Math.sqrt((p * (1 - p)) / trials + (z * z) / (4 * trials * trials))) / denominator;
  return [round4(Math.max(0, center - margin)), round4(Math.min(1, center + margin))];
}

const voteTimestamp = (vote: VisionBlindReviewVote): number => {
  const parsed = typeof vote.submittedAt === 'string' ? Date.parse(vote.submittedAt) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
};

/** Deduplicate votes: one voteId counts once, a named reviewer counts once with their latest submission, anonymous votes count individually. */
function dedupeVisionBlindReviewVotes(votes: VisionBlindReviewVote[]): { votes: VisionBlindReviewVote[]; duplicateVotesIgnored: number } {
  const kept: VisionBlindReviewVote[] = [];
  const byVoteId = new Map<string, number>();
  const byReviewer = new Map<string, number>();
  let duplicateVotesIgnored = 0;
  for (const vote of votes) {
    const voteId = typeof vote.voteId === 'string' ? vote.voteId.trim() : '';
    const reviewerId = typeof vote.reviewerId === 'string' ? vote.reviewerId.trim().slice(0, VISION_BLIND_REVIEW_REVIEWER_MAX_LENGTH) : '';
    const existingIndex = voteId && byVoteId.has(voteId) ? byVoteId.get(voteId) : reviewerId && byReviewer.has(reviewerId) ? byReviewer.get(reviewerId) : undefined;
    if (existingIndex !== undefined) {
      if (voteTimestamp(vote) >= voteTimestamp(kept[existingIndex]!)) {
        kept[existingIndex] = vote;
        if (voteId) byVoteId.set(voteId, existingIndex);
        if (reviewerId) byReviewer.set(reviewerId, existingIndex);
      }
      duplicateVotesIgnored++;
      continue;
    }
    const index = kept.push(vote) - 1;
    if (voteId) byVoteId.set(voteId, index);
    if (reviewerId) byReviewer.set(reviewerId, index);
  }
  return { votes: kept, duplicateVotesIgnored };
}

/** Deterministic aggregation of locally exported or server-stored blind-review votes; it never claims statistical significance or perceptual certification. */
export function summarizeVisionBlindReviewVotes(input: VisionBlindReviewSummaryInput): VisionBlindReviewSummary {
  if (!input || !input.reveal || input.reveal.A === input.reveal.B) throw new Error('reveal must map A and B to different before/after labels');
  if (!Array.isArray(input.votes)) throw new Error('votes must be an array');
  const { votes, duplicateVotesIgnored } = dedupeVisionBlindReviewVotes(input.votes);
  let afterWins = 0; let beforeWins = 0; let ties = 0;
  let weightedAfter = 0; let weightedBefore = 0; let confidenceSum = 0;
  let anonymousVotes = 0;
  const reviewers = new Set<string>();
  const high = { total: 0, afterWins: 0, beforeWins: 0, ties: 0 };
  for (const vote of votes) {
    const reviewerId = typeof vote.reviewerId === 'string' ? vote.reviewerId.trim().slice(0, VISION_BLIND_REVIEW_REVIEWER_MAX_LENGTH) : '';
    if (reviewerId) reviewers.add(reviewerId); else anonymousVotes++;
    const confidence = typeof vote.confidence === 'number' && Number.isFinite(vote.confidence) ? Math.min(5, Math.max(1, vote.confidence)) : 3;
    confidenceSum += confidence;
    if (vote.preference === 'tie') {
      ties++;
      if (confidence >= 4) { high.total++; high.ties++; }
      continue;
    }
    const side = input.reveal[vote.preference];
    if (side !== 'before' && side !== 'after') throw new Error('invalid vote preference');
    if (side === 'after') {
      afterWins++; weightedAfter += confidence;
      if (confidence >= 4) { high.total++; high.afterWins++; }
    } else {
      beforeWins++; weightedBefore += confidence;
      if (confidence >= 4) { high.total++; high.beforeWins++; }
    }
  }
  const totalVotes = votes.length;
  const decisive = afterWins + beforeWins;
  const weightedTotal = weightedAfter + weightedBefore;
  const majority: VisionBlindReviewSummary['majority'] = decisive === 0 ? 'no_decisive_votes' : afterWins > beforeWins ? 'after' : beforeWins > afterWins ? 'before' : 'tie';
  return {
    schema: VISION_BLIND_REVIEW_SUMMARY_SCHEMA, source: 'deterministic', offline: true, writesDevice: false,
    totalVotes, afterWins, beforeWins, ties,
    afterWinRate: totalVotes ? round4(afterWins / totalVotes) : 0,
    decisiveWinRate: decisive ? round4(afterWins / decisive) : null,
    confidenceWeightedWinRate: weightedTotal ? round4(weightedAfter / weightedTotal) : null,
    meanConfidence: totalVotes ? round4(confidenceSum / totalVotes) : 0,
    majority,
    decisiveAgreement: decisive ? round4(Math.max(afterWins, beforeWins) / decisive) : null,
    unanimous: totalVotes > 0 && (afterWins === totalVotes || beforeWins === totalVotes),
    wilson95DecisiveWinRate: wilsonInterval(afterWins, decisive),
    highConfidence: high,
    reviewerCount: reviewers.size,
    anonymousVotes,
    duplicateVotesIgnored,
    limitations: [
      '汇总只按 reveal 映射纠正 A/B 并统计偏好比例，不做显著性宣称；Wilson 区间仅作样本量参考，单人多次或窄场景不能当成普遍结论。',
      '同一评审标识（reviewerId）只计最新一票，相同 voteId 的重复导入只计一次，匿名票逐票计入；评审者不是随机样本或未覆盖全部场景时统计仍会失真。',
      '主观偏好统计不替代客观测量、多人盲测方案或第三方画质验收。',
    ],
  };
}
