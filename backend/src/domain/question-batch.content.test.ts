import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ABILITIES, ERAS, TOPICS } from '../db/schema/enums.ts';
import { evaluateCoverage } from './questions.ts';

// Private content suite: run explicitly with pnpm test:content.
// New question batches live in content/batch-NN-YYYYMMDD.json and are published
// as new canonical questions only (never by re-importing all-300.json).
// Each batch must match the SHA-256 recorded in its review receipt, so a later
// edit cannot silently inherit an earlier review or publication. Passing this
// suite does not grant human approval or publish anything.
const contentDir = new URL('../../../content/', import.meta.url);
const outreachDir = new URL('../../../assets/outreach/', import.meta.url);
const BATCH_FILE = /^batch-(\d{2})-(\d{8})\.json$/;
const LABELS = ['①', '②', '③', '④', '⑤'] as const;

const batchQuestionSchema = z
  .object({
    era: z.enum(ERAS),
    topic: z.enum(TOPICS),
    ability: z.enum(ABILITIES),
    difficulty: z.number().int().min(1).max(3),
    prompt: z.string().min(5).max(2000),
    choices: z.array(z.string().min(1).max(500)).length(5),
    correctIndex: z.number().int().min(0).max(4),
    explanation: z.string().min(5).max(2000),
    memoryKeyword: z.string().min(1).max(100),
    wrongAnswerNotes: z.array(z.string().min(1).max(500)).length(4),
    sourceRefs: z
      .array(z.object({ title: z.string().min(1).max(200), url: z.string().url().max(500) }))
      .min(1)
      .max(10),
    sourceAccessedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    rightsType: z.literal('self_created'),
    rightsNote: z.string().min(1).max(500),
    // AGENTS.md §9 #13 (2026-12-13): generic model label, <batch>-<stage>-v<n>, UTC ISO time.
    aiGenerationMeta: z
      .object({
        model: z.string().min(1).max(100),
        promptVersion: z
          .string()
          .regex(/^batch-\d{2}-[a-z]+-v\d+$/)
          .max(50),
        generatedAt: z.string().datetime(),
      })
      .strict(),
  })
  .strict();

const receiptSchema = z
  .object({
    status: z.enum([
      'user_review_passed_not_publication_approved',
      'user_publication_approved_pending_execution',
      'published_verified',
    ]),
    batch: z.string().regex(/^batch-\d{2}$/),
    userStatement: z.string().min(1),
    publicationCandidate: z
      .object({
        file: z.string().regex(/^content\/batch-\d{2}-\d{8}\.json$/),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        count: z.number().int().positive(),
      })
      .passthrough(),
  })
  .passthrough();

// Hash LF-normalized text so Windows checkouts (CRLF) and CI agree.
const sha256 = (text: string) =>
  createHash('sha256').update(text.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
const readText = (dir: URL, name: string) => readFileSync(new URL(name, dir), 'utf8');

const batchNames = readdirSync(contentDir)
  .filter((name) => BATCH_FILE.test(name))
  .sort();
const batches = batchNames.map((name) => {
  const text = readText(contentDir, name);
  return {
    name,
    id: `batch-${BATCH_FILE.exec(name)![1]}`,
    text,
    questions: z.array(batchQuestionSchema).min(1).parse(JSON.parse(text)),
  };
});
const receipts = readdirSync(outreachDir)
  .filter((name) => /^batch-\d{2}-review-receipt-\d{8}\.json$/.test(name))
  .map((name) => ({ name, receipt: receiptSchema.parse(JSON.parse(readText(outreachDir, name))) }));
const base = z
  .array(
    z
      .object({
        era: z.enum(ERAS),
        topic: z.enum(TOPICS),
        prompt: z.string(),
        memoryKeyword: z.string().optional(),
      })
      .passthrough(),
  )
  .parse(JSON.parse(readText(contentDir, 'all-300.json')));

describe('published question batches (not publication approval)', () => {
  it('has at least one batch and one receipt per batch', () => {
    expect(batches.length).toBeGreaterThan(0);
    expect(new Set(batches.map((b) => b.id)).size, 'batch ids must be unique').toBe(batches.length);
    for (const batch of batches) {
      const matching = receipts.filter(
        (r) => r.receipt.publicationCandidate.file === `content/${batch.name}`,
      );
      expect(matching, batch.name).toHaveLength(1);
    }
  });

  it.each(batchNames)('%s matches the reviewed SHA-256 and count in its receipt', (name) => {
    const batch = batches.find((b) => b.name === name)!;
    const { receipt } = receipts.find(
      (r) => r.receipt.publicationCandidate.file === `content/${name}`,
    )!;
    expect(receipt.batch).toBe(batch.id);
    expect(sha256(batch.text)).toBe(receipt.publicationCandidate.sha256);
    expect(batch.questions).toHaveLength(receipt.publicationCandidate.count);
  });

  it.each(batchNames)('%s keeps a well-formed, explicit answer key', (name) => {
    for (const q of batches.find((b) => b.name === name)!.questions) {
      expect(new Set(q.choices.map((c) => c.trim())).size, q.prompt).toBe(5);
      expect(
        q.wrongAnswerNotes.map((note) => note[0]),
        q.prompt,
      ).toEqual(LABELS.filter((_label, index) => index !== q.correctIndex));
      for (const ref of q.sourceRefs) expect(new URL(ref.url).protocol, q.prompt).toBe('https:');
      if (q.ability === 'source_reading') {
        expect(q.prompt.startsWith('학습용 설명:'), q.prompt).toBe(true);
        expect(q.prompt, q.prompt).not.toContain(q.choices[q.correctIndex]!);
      }
    }
  });

  it('adds only new prompts and memory keywords across all-300 and every batch', () => {
    const prompts = new Set(base.map((q) => q.prompt.trim()));
    const keywords = new Set(base.map((q) => q.memoryKeyword).filter(Boolean));
    for (const batch of batches) {
      expect(
        batch.questions[0]!.aiGenerationMeta.promptVersion.startsWith(batch.id),
        batch.name,
      ).toBe(true);
      for (const q of batch.questions) {
        expect(prompts.has(q.prompt.trim()), q.prompt).toBe(false);
        expect(keywords.has(q.memoryKeyword), q.memoryKeyword).toBe(false);
        prompts.add(q.prompt.trim());
        keywords.add(q.memoryKeyword);
      }
    }
  });

  it('keeps the combined pool above the era coverage gate', () => {
    const rows = [...base, ...batches.flatMap((b) => b.questions)].map((q) => ({
      era: q.era,
      topic: q.topic,
      count: 1,
    }));
    expect(evaluateCoverage(rows).gate.passed).toBe(true);
  });
});
