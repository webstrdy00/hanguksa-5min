import postgres from 'postgres';

export interface DeletionJournalMetadata {
  journalId: string;
  datasetId: string;
  initialized: boolean;
  entryCount: number;
}

export interface DeletionJournalEntry {
  userId: string;
  requestedAt: Date;
  ordinal: number;
}

export interface DeletionJournalStore {
  /** Checks the pinned journal and its complete, contiguous physical history. */
  inspect(): Promise<DeletionJournalMetadata>;
  /** Idempotent by user UUID; the first request timestamp and ordinal are immutable. */
  append(userId: string, requestedAt: Date): Promise<DeletionJournalEntry>;
  has(userId: string): Promise<boolean>;
  /** Serializes protected work with deletion; callback errors retain their original identity. */
  withActiveSubject<T>(userId: string, operation: () => Promise<T>): Promise<T>;
  /** Same guarantee for a whole batch in one transaction; the callback gets only undeleted IDs. */
  withActiveSubjects<T>(
    userIds: readonly string[],
    operation: (activeIds: string[]) => Promise<T>,
  ): Promise<T>;
  /** Ascending exclusive cursor; limit must be an integer in 1..1000. */
  list(afterOrdinal: number, limit: number): Promise<DeletionJournalEntry[]>;
  close(): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ENTRY_COUNT = 2_147_483_647;

function unavailable(): Error {
  // Never attach the original error: driver errors can contain credentials and SQL values.
  return new Error('DELETION_JOURNAL_UNAVAILABLE');
}

function validUuid(value: string): boolean {
  return typeof value === 'string' && value.length === 36 && UUID.test(value);
}

async function sanitized<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch {
    throw unavailable();
  }
}

/** Connects lazily; it never creates tables, metadata, or an empty replacement journal. */
export function createDeletionJournalStore(
  databaseUrl: string,
  expectedJournalId: string,
): DeletionJournalStore {
  if (!validUuid(expectedJournalId) || typeof databaseUrl !== 'string' || !databaseUrl.trim()) {
    throw unavailable();
  }

  let sql: postgres.Sql;
  try {
    const url = new URL(databaseUrl);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname) {
      throw unavailable();
    }
    // postgres.js URL connection parameters override the connection options object.
    url.searchParams.set('statement_timeout', '10000');
    sql = postgres(url.toString(), {
      connect_timeout: 10,
      idle_timeout: 20,
      // 재계산과 해당 사용자의 제출이 두 연결을 점유해도 다른 사용자의 인증을 처리할 여유를 둔다.
      max: 4,
      debug: false,
      connection: {
        statement_timeout: 10_000,
        TimeZone: 'UTC',
      },
      // postgres.js prints server notices by default; do not expose server text.
      onnotice: () => {},
    });
  } catch {
    throw unavailable();
  }
  const pinnedJournalId = expectedJournalId.toLowerCase();

  async function lockSubject(transaction: postgres.TransactionSql, userId: string): Promise<void> {
    // Canonicalize UUID case so all callers lock the same subject before metadata or main DB work.
    await transaction`
      select pg_advisory_xact_lock(hashtextextended(${userId.toLowerCase()}, 0))
    `;
  }

  async function metadata(
    transaction: postgres.TransactionSql,
    lock: 'share' | 'update' = 'share',
  ): Promise<DeletionJournalMetadata> {
    const rows = await transaction<DeletionJournalMetadata[]>`
      select journal_id as "journalId", dataset_id as "datasetId",
             initialized, entry_count as "entryCount"
      from journal_metadata where id = 1
      ${lock === 'update' ? transaction`for update` : transaction`for share`}
    `;
    return readyMetadata(rows);
  }

  function readyMetadata(rows: readonly DeletionJournalMetadata[]): DeletionJournalMetadata {
    const row = rows[0];
    if (
      rows.length !== 1 ||
      !row ||
      row.journalId !== pinnedJournalId ||
      !validUuid(row.datasetId) ||
      row.initialized !== true ||
      !Number.isInteger(row.entryCount) ||
      row.entryCount < 0 ||
      row.entryCount > MAX_ENTRY_COUNT
    ) {
      throw unavailable();
    }
    return row;
  }

  const store: DeletionJournalStore = {
    inspect: () =>
      sanitized(() =>
        sql.begin(async (transaction) => {
          // All writers lock this singleton before insertion, so counts cannot race append.
          const ready = await metadata(transaction);
          const [physical] = await transaction<{ count: string; maximum: number }[]>`
            select count(*)::text as count, coalesce(max(ordinal), 0) as maximum
            from journal_entries
          `;
          if (
            !physical ||
            Number(physical.count) !== ready.entryCount ||
            physical.maximum !== ready.entryCount
          ) {
            throw unavailable();
          }
          return ready;
        }),
      ),

    append: (userId, requestedAt) =>
      sanitized(async () => {
        if (
          !validUuid(userId) ||
          !(requestedAt instanceof Date) ||
          !Number.isFinite(requestedAt.getTime())
        ) {
          throw unavailable();
        }
        const timestamp = requestedAt.toISOString();
        return sql.begin(async (transaction) => {
          await lockSubject(transaction, userId);
          const ready = await metadata(transaction, 'update');
          const [existing] = await transaction<DeletionJournalEntry[]>`
            select subject_user_id as "userId", requested_at as "requestedAt", ordinal
            from journal_entries where subject_user_id = ${userId}::uuid
          `;
          if (existing) return existing;
          if (ready.entryCount === MAX_ENTRY_COUNT) throw unavailable();
          const [inserted] = await transaction<DeletionJournalEntry[]>`
            insert into journal_entries (subject_user_id, requested_at, ordinal)
            values (${userId}::uuid, ${timestamp}::timestamptz, ${ready.entryCount + 1})
            returning subject_user_id as "userId", requested_at as "requestedAt", ordinal
          `;
          if (!inserted) throw unavailable();
          await transaction`
            update journal_metadata set entry_count = ${ready.entryCount + 1} where id = 1
          `;
          return inserted;
        });
      }),

    withActiveSubject: (userId, operation) =>
      store.withActiveSubjects([userId], async (activeIds) => {
        if (activeIds.length === 0) throw new Error('DELETION_JOURNAL_SUBJECT_DELETED');
        return await operation();
      }),

    async withActiveSubjects<T>(
      userIds: readonly string[],
      operation: (activeIds: string[]) => Promise<T>,
    ): Promise<T> {
      if (!userIds.every(validUuid)) throw unavailable();
      if (userIds.length === 0) return await operation([]);
      // 모든 묶음이 같은 순서로 잠가야 서로 기다리다 멈추지 않는다.
      const subjects = [...new Set(userIds.map((userId) => userId.toLowerCase()))].sort();
      let operationFailed = false;
      let operationError: unknown;
      try {
        const completed = await sql.begin('isolation level read committed', async (transaction) => {
          // 원장까지 왕복 한 번에 잠금·메타데이터·탈퇴 여부를 차례로 실행한다. READ COMMITTED 는 문장마다
          // 새 snapshot 을 잡으므로 마지막 조회는 잠금을 기다리는 동안 커밋된 탈퇴를 본다.
          // Binding/ready는 DB trigger로 불변이라 잠그지 않는다. 다른 사용자의 삭제를 막지 않기 위해서다.
          // 바인드 값을 쓸 수 없는 프로토콜이라 위에서 검증한 UUID 만 리터럴로 넣는다.
          const literals = subjects.map((subject) => `'${subject}'`).join(',');
          const results = (await transaction.unsafe(`
            select pg_advisory_xact_lock(hashtextextended(subject, 0))
            from (
              select subject from unnest(array[${literals}]::text[]) as requested(subject)
              order by subject collate "C" offset 0
            ) as ordered;
            select journal_id as "journalId", dataset_id as "datasetId",
                   initialized, entry_count as "entryCount"
            from journal_metadata where id = 1;
            select subject_user_id as "userId" from journal_entries
            where subject_user_id = any(array[${literals}]::uuid[]);
          `)) as unknown as [unknown[], DeletionJournalMetadata[], { userId: string }[]];
          if (
            !Array.isArray(results) ||
            results.length !== 3 ||
            results[0].length !== subjects.length
          )
            throw unavailable();
          readyMetadata(results[1]);
          const deletedIds = new Set(results[2].map((row) => row.userId));
          for (const id of deletedIds) {
            if (!subjects.includes(id)) throw unavailable();
          }
          try {
            return { value: await operation(subjects.filter((id) => !deletedIds.has(id))) };
          } catch (error) {
            operationFailed = true;
            operationError = error;
            throw error;
          }
        });
        return completed.value;
      } catch (error) {
        if (operationFailed && error === operationError) throw error;
        // Includes failed BEGIN, COMMIT, lock acquisition, metadata reads, and tombstone reads.
        throw unavailable();
      }
    },

    has: (userId) =>
      sanitized(async () => {
        if (!validUuid(userId)) throw unavailable();
        // Runs on every authenticated request, so it must cost one network round trip.
        // A simple-protocol message with two statements runs them in one implicit transaction,
        // in order: the FOR SHARE lock waits for an in-flight append, and the second statement
        // takes a fresh read-committed snapshot that sees the committed entry, exactly like the
        // former BEGIN / metadata / exists / COMMIT sequence. The simple protocol takes no bind
        // parameters, so the only interpolated value is the UUID validated above, as a literal.
        const subject = userId.toLowerCase();
        const results = (await sql.unsafe(`
          select journal_id as "journalId", dataset_id as "datasetId",
                 initialized, entry_count as "entryCount"
          from journal_metadata where id = 1
          for share;
          select exists (
            select 1 from journal_entries where subject_user_id = '${subject}'::uuid
          ) as present;
        `)) as unknown as [DeletionJournalMetadata[], { present: unknown }[]];
        if (!Array.isArray(results) || results.length !== 2) throw unavailable();
        readyMetadata(results[0]);
        const presence = results[1];
        const [result] = presence;
        if (presence.length !== 1 || !result || typeof result.present !== 'boolean') {
          throw unavailable();
        }
        return result.present;
      }),

    list: (afterOrdinal, limit) =>
      sanitized(async () => {
        if (
          !Number.isSafeInteger(afterOrdinal) ||
          afterOrdinal < 0 ||
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > 1000
        ) {
          throw unavailable();
        }
        return sql.begin(async (transaction) => {
          await metadata(transaction);
          return transaction<DeletionJournalEntry[]>`
            select subject_user_id as "userId", requested_at as "requestedAt", ordinal
            from journal_entries where ordinal > ${afterOrdinal}::bigint
            order by ordinal asc limit ${limit}
          `;
        });
      }),

    close: () => sanitized(() => sql.end({ timeout: 5 })),
  };
  return store;
}
