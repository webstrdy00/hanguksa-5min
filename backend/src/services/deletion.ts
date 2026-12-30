import { and, eq, inArray, sql } from 'drizzle-orm';
import { revokedFingerprint } from '../auth/fingerprint.ts';
import { db } from '../db/client.ts';
import { questionReports } from '../db/schema/content.ts';
import { users } from '../db/schema/identity.ts';
import { answers, mastery, studySessions, userQuestionState } from '../db/schema/learning.ts';
import {
  deletionJobs,
  deletionRestoreState,
  idempotencyKeys,
  notificationConsents,
} from '../db/schema/ops.ts';
import {
  assertDeletionJournalBinding,
  getDeletionJournal,
  recordDeletionIntent,
} from '../deletion-journal/runtime.ts';
import { AppError } from '../http/errors.ts';
import { logger } from '../observability/logger.ts';

/**
 * 계정 삭제 / 탈퇴 (공통 04 §5, 09 §6, 하드게이트 P0).
 *
 * 핵심 원칙:
 * - UI 에서 버튼을 눌렀다고 완료로 처리하지 않는다. 서버가 deletion_job 상태를 만든다.
 * - 운영 DB → 캐시 → 푸시 대상 → 파생 데이터 → 백업 소거 주기까지 **데이터 맵으로 추적**한다.
 * - 삭제 성공 후 토큰/세션/푸시 대상을 즉시 무효화한다.
 * - 콘텐츠 편집 이력과 신고 사유는 개인정보와 분리된 운영 기록이라 보존한다 (09 §6).
 *
 * 이 파일은 "무엇을 지웠는지"를 단계별로 기록한다. 기록이 없으면 삭제를 증명할 수 없다.
 */

/** 삭제 이행 단계. 공통 04 §5 의 데이터 맵과 1:1 로 맞춘다. */
export const DELETION_STEPS = [
  'operational_db',
  'cache',
  'push_target',
  'derived_data',
  'backup_lifecycle',
] as const;

export type DeletionStep = (typeof DELETION_STEPS)[number];

export interface DeletionStepRecord {
  step: DeletionStep;
  status: 'completed' | 'scheduled';
  /** 지운 행 수. 감사에서 "정말 지웠는지" 확인하는 근거다. */
  removed?: number;
  note?: string;
  at: string;
}

/**
 * 삭제 요청을 접수한다.
 *
 * 요청 즉시 하는 일:
 *  1. 식별키 매핑 폐기 (같은 anonKey 로 다시 들어와도 이 계정에 닿지 못한다)
 *  2. identity_status = deleted (토큰이 살아 있어도 다음 요청에서 403)
 *  3. deletion_job 생성
 *
 * 실제 데이터 파기는 배치가 이어서 처리한다.
 */
export async function requestDeletion(
  userId: string,
  now = new Date(),
): Promise<{ jobId: string }> {
  const [candidate] = await db
    .select({ status: users.identityStatus })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (candidate == null) throw new AppError('NOT_FOUND');
  if (candidate.status === 'deleted') throw new AppError('STATE_CONFLICT');
  // 원장 → main DB 순서를 고정한다. main 실패로 원장 intent를 취소하지 않는다.
  await recordDeletionIntent(userId, now);
  const jobId = await db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: users.id, identityStatus: users.identityStatus })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)
      .for('update');

    if (user == null || user.identityStatus === 'deleted') {
      // 원장에 기록한 뒤 워커나 동시 요청이 먼저 처리했다. 탈퇴는 접수됐으므로 그 작업을 돌려준다.
      const [accepted] = await tx
        .select({ id: deletionJobs.id })
        .from(deletionJobs)
        .where(eq(deletionJobs.subjectUserId, userId))
        .orderBy(deletionJobs.id)
        .limit(1);
      if (accepted != null) return accepted.id;
      throw new AppError('STATE_CONFLICT', { userMessage: '이미 삭제 요청이 접수됐어요.' });
    }

    // 공통 04 §4: 삭제 시 매핑을 폐기한다.
    await tx
      .update(users)
      .set({
        anonKeyFingerprint: revokedFingerprint(userId),
        anonKeyCiphertext: null,
        anonKeyKeyVersion: null,
        identityStatus: 'deleted',
        deletedAt: now,
      })
      .where(eq(users.id, userId));

    await revokeConsents(tx, userId);
    if (getDeletionJournal() != null) {
      await tx.execute(sql`select set_config('app.deletion_journal_recorded', 'on', true)`);
    }
    const [job] = await tx
      .insert(deletionJobs)
      .values({
        subjectUserId: userId,
        status: 'requested',
        requestedAt: now,
        steps: [],
      })
      .returning({ id: deletionJobs.id });

    return job?.id ?? null;
  });

  if (jobId == null) throw new AppError('INTERNAL_ERROR');

  // 어떤 사용자인지 로그에 남기지 않는다. job 으로만 추적한다.
  logger.info({ jobId }, 'deletion_requested');

  return { jobId };
}

async function revokeConsents(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  userId: string,
) {
  await tx
    .update(notificationConsents)
    .set({
      functionalAgreed: false,
      functionalAgreedAt: null,
      marketingAgreed: false,
      marketingAgreedAt: null,
      pushTargetStatus: 'revoked',
    })
    .where(eq(notificationConsents.userId, userId));
}

async function recordDeletionFailure(jobId: string): Promise<boolean> {
  const [failed] = await db
    .update(deletionJobs)
    .set({ status: 'failed', lastError: 'DELETION_EXECUTION_FAILED', updatedAt: new Date() })
    .where(
      and(
        eq(deletionJobs.id, jobId),
        inArray(deletionJobs.status, ['requested', 'failed', 'in_progress']),
      ),
    )
    .returning({ id: deletionJobs.id });
  if (failed != null) logger.error({ jobId }, 'deletion_job_failed');
  return failed != null;
}

/**
 * 삭제 이행 배치.
 *
 * 멱등하다. 중간에 실패해도 다시 돌리면 같은 상태가 된다.
 */
export async function runPendingDeletionJobs(limit = 50, now = new Date()): Promise<number> {
  const failedInReplay = await replayDeletionJournal(false, now);
  const pending = await db
    .select({ id: deletionJobs.id, subjectUserId: deletionJobs.subjectUserId })
    .from(deletionJobs)
    .where(inArray(deletionJobs.status, ['requested', 'failed', 'in_progress']))
    .orderBy(deletionJobs.updatedAt, deletionJobs.id)
    .limit(limit);

  let processed = 0;

  for (const job of pending) {
    if (failedInReplay.has(job.id)) continue;
    try {
      if (await executeDeletion(job.id, job.subjectUserId, now)) processed += 1;
    } catch {
      await recordDeletionFailure(job.id);
    }
  }

  return processed;
}

/** 개인정보 대신 집계 수치만 운영 알림으로 전달한다. */
export async function getDeletionQueueHealth(now = new Date()): Promise<{
  failed: number;
  overdue: number;
  pending: number;
}> {
  const cutoff = new Date(now.getTime() - 15 * 60_000);
  const [row] = await db
    .select({
      failed: sql<number>`count(*) filter (where ${deletionJobs.status} = 'failed')::integer`,
      overdue: sql<number>`count(*) filter (where ${deletionJobs.requestedAt} <= ${cutoff.toISOString()}::timestamptz)::integer`,
      pending: sql<number>`count(*)::integer`,
    })
    .from(deletionJobs)
    .where(inArray(deletionJobs.status, ['requested', 'failed', 'in_progress']));
  if (
    row == null ||
    !Number.isSafeInteger(row.pending) ||
    row.pending < 0 ||
    !Number.isSafeInteger(row.failed) ||
    row.failed < 0 ||
    !Number.isSafeInteger(row.overdue) ||
    row.overdue < 0 ||
    row.failed > row.pending ||
    row.overdue > row.pending
  ) {
    throw new AppError('DEPENDENCY_UNAVAILABLE');
  }
  return { failed: row.failed, overdue: row.overdue, pending: row.pending };
}

async function executeDeletion(
  jobId: string,
  userId: string,
  now: Date,
  force = false,
): Promise<boolean> {
  const steps: DeletionStepRecord[] = [];

  const outcome = await db.transaction(async (tx) => {
    // 여러 인스턴스와 재기동에서도 같은 삭제를 중복 실행하지 않는다.
    const [job] = await tx
      .select({ status: deletionJobs.status })
      .from(deletionJobs)
      .where(eq(deletionJobs.id, jobId))
      .for('update', force ? {} : { skipLocked: true });
    if (job == null || (!force && job.status === 'completed')) return null;

    // 이미 끝난 작업을 다시 확인하는 경우(기동 시 원장 재적용)다. 최초 이행 기록은 바꾸지 않는다.
    const reapplying = job.status === 'completed';
    if (!reapplying) {
      await tx
        .update(deletionJobs)
        .set({
          status: 'in_progress',
          completedAt: null,
          startedAt: now,
          updatedAt: now,
          lastError: null,
        })
        .where(eq(deletionJobs.id, jobId));
    }
    // ---------------------------------------------------------------------
    // 1. 운영 DB — 학습 개인 데이터 (09 §6: 삭제 요청 시 제거)
    // ---------------------------------------------------------------------
    const sessions = await tx
      .select({ id: studySessions.id })
      .from(studySessions)
      .where(eq(studySessions.userId, userId));

    // 세션마다 DELETE 를 돌리면 세션 수만큼 쿼리가 나간다.
    // 오래 사용한 계정일수록 느려지므로 한 번에 지운다.
    const sessionIds = sessions.map((session) => session.id);
    const removedAnswers =
      sessionIds.length === 0
        ? []
        : await tx
            .delete(answers)
            .where(inArray(answers.sessionId, sessionIds))
            .returning({ id: answers.id });
    const answerCount = removedAnswers.length;

    // 세션을 지우면 항목은 cascade 로 함께 사라진다.
    // 항목만 먼저 지우면 "세션당 5문항" deferred 제약에 걸린다.
    const removedSessions = await tx
      .delete(studySessions)
      .where(eq(studySessions.userId, userId))
      .returning({ id: studySessions.id });

    const removedState = await tx
      .delete(userQuestionState)
      .where(eq(userQuestionState.userId, userId))
      .returning({ userId: userQuestionState.userId });

    const removedMastery = await tx
      .delete(mastery)
      .where(eq(mastery.userId, userId))
      .returning({ userId: mastery.userId });

    const operationalDb = {
      step: 'operational_db',
      status: 'completed',
      removed: answerCount + removedSessions.length + removedState.length + removedMastery.length,
      note: 'answers, study_sessions(+items), user_question_state, mastery, users',
      at: new Date().toISOString(),
    } satisfies DeletionStepRecord;
    steps.push(operationalDb);

    // ---------------------------------------------------------------------
    // 2. 캐시 — V1 은 별도 캐시 계층이 없다 (공통 02 §1 "캐시는 필요 시에만")
    // ---------------------------------------------------------------------
    steps.push({
      step: 'cache',
      status: 'completed',
      removed: 0,
      note: 'V1 은 별도 캐시 계층 없음. 도입 시 이 단계에 무효화를 추가한다.',
      at: new Date().toISOString(),
    });

    // ---------------------------------------------------------------------
    // 3. 푸시 대상 — 동의 정보와 발송 대상 제거 (공통 04 §5 "푸시 대상 즉시 무효화")
    // ---------------------------------------------------------------------
    // 숙련도 정리 중에는 다른 작업이 탈퇴 상태를 읽을 수 있어야 한다.
    // 동의 행을 지우기 직전에만 접수·재생과 같은 순서(사용자 → 동의)로 잠근다.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
    const removedConsents = await tx
      .delete(notificationConsents)
      .where(eq(notificationConsents.userId, userId))
      .returning({ userId: notificationConsents.userId });

    steps.push({
      step: 'push_target',
      status: 'completed',
      removed: removedConsents.length,
      note: 'notification_consents 제거. 이후 발송 대상에서 제외된다.',
      at: new Date().toISOString(),
    });

    // ---------------------------------------------------------------------
    // 4. 파생 데이터 — 멱등 키, 신고에 남은 사용자 흔적 익명화
    // ---------------------------------------------------------------------
    const removedIdempotency = await tx
      .delete(idempotencyKeys)
      .where(eq(idempotencyKeys.userId, userId))
      .returning({ id: idempotencyKeys.id });

    // 신고 자체는 콘텐츠 품질 데이터로 남기되, 신고자와 작성 원문은 지운다 (09 §6).
    const anonymizedReports = await tx
      .update(questionReports)
      .set({ reporterUserId: null, detail: null })
      .where(eq(questionReports.reporterUserId, userId))
      .returning({ id: questionReports.id });

    steps.push({
      step: 'derived_data',
      status: 'completed',
      removed: removedIdempotency.length + anonymizedReports.length,
      note: 'idempotency_keys 삭제, question_reports 신고자/본문 익명화',
      at: new Date().toISOString(),
    });

    // ---------------------------------------------------------------------
    // 5. 사용자 행 파기
    // ---------------------------------------------------------------------
    const removedUsers = await tx
      .delete(users)
      .where(eq(users.id, userId))
      .returning({ id: users.id });
    operationalDb.removed += removedUsers.length;

    // ---------------------------------------------------------------------
    // 6. 백업 — 보관 주기가 지나야 소거된다. 예약으로 기록한다 (공통 04 §4).
    // ---------------------------------------------------------------------
    steps.push({
      step: 'backup_lifecycle',
      status: 'scheduled',
      note: '백업 보관 주기 종료 시 소거. 실제 보관일은 공급자 확정 후 기입한다(AGENTS.md §9 #2).',
      at: new Date().toISOString(),
    });

    if (reapplying) {
      // 되살아난 행을 실제로 지웠을 때만 최초 기록 뒤에 덧붙인다. 각 단계의 at 이 재이행 시각이다.
      if (!steps.some((step) => (step.removed ?? 0) > 0)) return 'unchanged';
      await tx
        .update(deletionJobs)
        .set({
          updatedAt: new Date(),
          steps: sql`${deletionJobs.steps} || ${JSON.stringify(steps)}::jsonb`,
        })
        .where(eq(deletionJobs.id, jobId));
      return 'reapplied';
    }

    await tx
      .update(deletionJobs)
      .set({
        status: 'completed',
        completedAt: new Date(),
        updatedAt: new Date(),
        steps: sql`${JSON.stringify(steps)}::jsonb`,
      })
      .where(eq(deletionJobs.id, jobId));
    return 'completed';
  });

  if (outcome === 'completed') logger.info({ jobId, steps: steps.length }, 'deletion_completed');
  if (outcome === 'reapplied') logger.warn({ jobId, steps: steps.length }, 'deletion_reapplied');
  return outcome != null;
}

/**
 * 기동 시 원장 전체 재적용. completed job도 복원 후 파기를 생략할 근거가 아니다.
 * 다시 파기하더라도 completed job의 최초 이행 기록(시각·건수)은 보존한다.
 * 실행 오류/불완전 원장은 전파하여 listen과 worker 시작을 막는다.
 */
export async function replayDeletionJournal(
  full = true,
  now = new Date(),
): Promise<ReadonlySet<string>> {
  const failed = new Set<string>();
  const journal = getDeletionJournal();
  if (journal == null) return failed;
  await assertDeletionJournalBinding();
  const [state] = await db
    .select()
    .from(deletionRestoreState)
    .where(eq(deletionRestoreState.id, 1));
  if (state == null) throw new AppError('DEPENDENCY_UNAVAILABLE');
  let after = full ? 0 : state.replayedOrdinal;
  const ceiling = (await journal.inspect()).entryCount;
  while (after < ceiling) {
    const entries = await journal.list(after, 100);
    if (entries.length === 0) throw new AppError('DEPENDENCY_UNAVAILABLE');
    for (const entry of entries) {
      if (entry.ordinal > ceiling) break;
      if (entry.ordinal !== after + 1) throw new AppError('DEPENDENCY_UNAVAILABLE');
      const job = await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({
            identityStatus: 'deleted',
            deletedAt: entry.requestedAt,
            anonKeyFingerprint: revokedFingerprint(entry.userId),
            anonKeyCiphertext: null,
            anonKeyKeyVersion: null,
          })
          .where(eq(users.id, entry.userId));
        // 원장만 기록된 접수도 실제 파기를 시도하기 전에 동의를 무효화한다.
        await revokeConsents(tx, entry.userId);
        const [existing] = await tx
          .select({ id: deletionJobs.id, status: deletionJobs.status })
          .from(deletionJobs)
          .where(eq(deletionJobs.subjectUserId, entry.userId))
          .orderBy(deletionJobs.id)
          .limit(1);
        if (existing != null) return existing;
        await tx.execute(sql`select set_config('app.deletion_journal_recorded', 'on', true)`);
        const [created] = await tx
          .insert(deletionJobs)
          .values({
            subjectUserId: entry.userId,
            requestedAt: entry.requestedAt,
            status: 'requested',
            steps: [],
          })
          .returning({ id: deletionJobs.id, status: deletionJobs.status });
        if (created == null) throw new AppError('INTERNAL_ERROR');
        return created;
      });
      // 앞선 실패로 같은 구간을 다시 읽어도 완료 기록과 잔존 여부를 모두 확인한다.
      if (full || job.status !== 'completed' || (await hasDeletionRemnants(entry.userId))) {
        let executed: boolean;
        try {
          executed = await executeDeletion(job.id, entry.userId, now, true);
        } catch (error) {
          // 기동·복원, 이행 증거 재적용, 원장·검증 오류는 격리하지 않는다.
          if (full || job.status === 'completed' || !(await recordDeletionFailure(job.id)))
            throw error;
          failed.add(job.id);
          after = entry.ordinal;
          continue;
        }
        if (!executed || (await hasDeletionRemnants(entry.userId))) {
          throw new AppError('DEPENDENCY_UNAVAILABLE');
        }
      }
      // 조회 순번은 계속 진행하되 영속 순번은 연속으로 파기가 확인된 지점까지만 쓴다.
      after = entry.ordinal;
      if (failed.size > 0) continue;
      await db
        .update(deletionRestoreState)
        .set({
          replayedOrdinal: sql`greatest(${deletionRestoreState.replayedOrdinal}, ${after})`,
        })
        .where(eq(deletionRestoreState.id, 1));
    }
  }
  return failed;
}

async function hasDeletionRemnants(userId: string): Promise<boolean> {
  const remnants = await db.execute(sql`
    select 1 from users where id = ${userId}::uuid
    union all select 1 from notification_consents where user_id = ${userId}::uuid
    union all select 1 from study_sessions where user_id = ${userId}::uuid
    union all select 1 from user_question_state where user_id = ${userId}::uuid
    union all select 1 from mastery where user_id = ${userId}::uuid
    union all select 1 from idempotency_keys where user_id = ${userId}::uuid
    union all select 1 from question_reports where reporter_user_id = ${userId}::uuid
    limit 1
  `);
  return remnants.length !== 0;
}

export interface DeletionStatusView {
  jobId: string;
  status: string;
  requestedAt: string;
  completedAt: string | null;
  steps: DeletionStepRecord[];
}

/** 삭제 진행 상황 조회. 운영자가 "정말 지워졌는지" 확인하는 경로다. */
export async function getDeletionStatus(jobId: string): Promise<DeletionStatusView> {
  const [job] = await db
    .select({
      id: deletionJobs.id,
      status: deletionJobs.status,
      requestedAt: deletionJobs.requestedAt,
      completedAt: deletionJobs.completedAt,
      steps: deletionJobs.steps,
    })
    .from(deletionJobs)
    .where(eq(deletionJobs.id, jobId))
    .limit(1);

  if (job == null) throw new AppError('NOT_FOUND');

  return {
    jobId: job.id,
    status: job.status,
    requestedAt: job.requestedAt.toISOString(),
    completedAt: job.completedAt?.toISOString() ?? null,
    steps: (job.steps ?? []) as DeletionStepRecord[],
  };
}
