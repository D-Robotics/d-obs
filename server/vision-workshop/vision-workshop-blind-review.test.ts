import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { buildVisionBlindReviewPage, summarizeVisionBlindReviewVotes, VISION_BLIND_REVIEW_MAX_VOTES, VISION_BLIND_REVIEW_VOTE_SCHEMA } from './vision-workshop-blind-review.js';

const side = (seed: string) => ({
  mimeType: 'image/png' as const,
  data: Buffer.from(seed),
  width: 760,
  height: 380,
  sha256: createHash('sha256').update(seed).digest('hex'),
});

test('blind review page offers reviewer identity, copy and download without leaking side labels or frame ids', () => {
  const reviewId = '11111111-1111-4111-8111-111111111111';
  const beforeFrameId = '22222222-2222-4222-8222-222222222222';
  const afterFrameId = '33333333-3333-4333-8333-333333333333';
  const page = buildVisionBlindReviewPage({ reviewId, createdAt: '2026-12-23T00:00:00.000Z', sideA: side('A'), sideB: side('B') });
  assert.equal(page.schema, 'rdk.vision-review.v1');
  assert.equal(page.pageSha256, createHash('sha256').update(page.pageHtml).digest('hex'));
  assert.match(page.pageHtml, /id="reviewer" maxlength="64"/);
  assert.match(page.pageHtml, /id="copy"/);
  assert.match(page.pageHtml, /navigator\.clipboard\.writeText/);
  assert.match(page.pageHtml, new RegExp(VISION_BLIND_REVIEW_VOTE_SCHEMA.replace(/\./g, '\\.')));
  assert.match(page.pageHtml, /if \(reviewer\) payload\.reviewerId = reviewer;/);
  assert.ok(!page.pageHtml.includes('调前') && !page.pageHtml.includes('调后'), 'page must not reveal before/after wording');
  assert.ok(!page.pageHtml.includes(beforeFrameId) && !page.pageHtml.includes(afterFrameId), 'page must not leak frame ids');
});

test('summary deduplicates by voteId and reviewerId while counting anonymous votes individually', () => {
  const summary = summarizeVisionBlindReviewVotes({
    reveal: { A: 'after', B: 'before' },
    votes: [
      { preference: 'A', confidence: 5, reviewerId: 'alice', submittedAt: '2026-12-23T01:00:00.000Z' },
      { preference: 'B', confidence: 2, reviewerId: 'alice', submittedAt: '2026-12-23T02:00:00.000Z' },
      { preference: 'B', confidence: 4, reviewerId: 'bob', submittedAt: '2026-12-23T01:00:00.000Z' },
      { preference: 'A', confidence: 5, voteId: 'import-1', submittedAt: '2026-12-23T01:00:00.000Z' },
      { preference: 'B', confidence: 1, voteId: 'import-1', submittedAt: '2026-12-23T03:00:00.000Z' },
      { preference: 'tie', confidence: 3 },
      { preference: 'A', confidence: 3, reviewerId: null },
    ],
  });
  assert.equal(summary.schema, 'rdk.vision-review.summary.v1');
  assert.equal(summary.totalVotes, 5);
  assert.equal(summary.duplicateVotesIgnored, 2);
  assert.equal(summary.reviewerCount, 2);
  assert.equal(summary.anonymousVotes, 3, 'import-1, tie and reviewerId=null votes count as anonymous');
  assert.equal(summary.afterWins, 1, 'alice latest vote is B and the latest import-1 vote is B');
  assert.equal(summary.beforeWins, 3);
  assert.equal(summary.ties, 1);
  assert.equal(summary.majority, 'before');
  assert.equal(summary.decisiveWinRate, 0.25);
  assert.ok(summary.limitations.some((line) => line.includes('reviewerId')));
  assert.ok(summary.limitations.some((line) => line.includes('voteId')));
});

test('summary keeps legacy anonymous statistics unchanged and rejects malformed input', () => {
  const votes = [
    { preference: 'A' as const, confidence: 5 },
    { preference: 'A' as const, confidence: 4 },
    { preference: 'B' as const, confidence: 4 },
    { preference: 'tie' as const, confidence: 2 },
  ];
  const summary = summarizeVisionBlindReviewVotes({ reveal: { A: 'after', B: 'before' }, votes });
  assert.equal(summary.totalVotes, 4);
  assert.equal(summary.afterWins, 2);
  assert.equal(summary.beforeWins, 1);
  assert.equal(summary.ties, 1);
  assert.equal(summary.decisiveWinRate, 0.6667);
  assert.equal(summary.reviewerCount, 0);
  assert.equal(summary.anonymousVotes, 4);
  assert.equal(summary.duplicateVotesIgnored, 0);
  assert.equal(summary.highConfidence.total, 3);
  assert.equal(VISION_BLIND_REVIEW_MAX_VOTES, 500);
  assert.throws(() => summarizeVisionBlindReviewVotes({ reveal: { A: 'before', B: 'before' }, votes }), /reveal/);
  assert.throws(() => summarizeVisionBlindReviewVotes({ reveal: { A: 'after', B: 'before' }, votes: null as never }), /array/);
});
