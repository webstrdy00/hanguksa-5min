import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMarkReviewed, useWrongNotes } from '../api/hooks.ts';
import { trackComplete, trackScreen } from '../analytics/events.ts';
import { ERA_LABELS, type WrongNoteItem } from '../api/types.ts';
import {
  ActionButton,
  AsyncBoundary,
  ChoiceNote,
  EmptyState,
  ErrorState,
  MIN_TOUCH_SIZE,
  Screen,
  Section,
  StatusTag,
} from '../components/common.tsx';
import { choiceNumber, colors } from '../theme.ts';
import { parseWrongNotesFilter, type WrongNotesTab } from './wrong-notes-path.ts';

/**
 * 오답노트 (02 UX §3, 03 §3).
 *
 * 미복습 / 복습완료 필터와 시대 필터를 제공한다.
 * 필터는 주소(?tab=&era=)에 둔다. 학습현황·결과 화면에서 특정 시대로 바로 열고, 뒤로가기에도 유지된다.
 * 사용자가 실제로 푼 revision 이 그대로 보인다. 문항이 수정돼도 그때 본 내용이다 (09 §2).
 */

type Tab = WrongNotesTab;

const TABS: { value: Tab; label: string }[] = [
  { value: 'unreviewed', label: '미복습' },
  { value: 'reviewed', label: '복습완료' },
  { value: 'all', label: '전체' },
];

const EMPTY_NOUN: Record<Tab, string> = {
  unreviewed: '미복습 오답이',
  reviewed: '복습한 문항이',
  all: '틀린 문항이',
};

export function WrongNotesScreen(): JSX.Element {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { tab, era } = parseWrongNotesFilter(params);
  // 필터만 바꾼 것이라 방문 기록을 쌓지 않는다.
  const setFilter = (next: { tab: Tab; era: string | null }): void => {
    const query = new URLSearchParams();
    if (next.tab !== 'unreviewed') query.set('tab', next.tab);
    if (next.era != null) query.set('era', next.era);
    setParams(query, { replace: true });
  };
  const setTab = (value: Tab): void => setFilter({ tab: value, era });
  const setEra = (value: string | null): void => setFilter({ tab, era: value });
  const notes = useWrongNotes(tab, era, true);
  // 복습 직후에는 다음 페이지의 시작 위치도 바뀐다. 진행 중인 갱신을 취소하지 않는다.
  const loadMore = (): void => {
    if (notes.isFetching || notes.isRefetchError || !notes.hasNextPage) return;
    void notes.fetchNextPage({ cancelRefetch: false });
  };
  // 받은 페이지를 한 목록으로 합친다. 페이지 사이에 목록이 바뀌어 겹친 문항은 한 번만 보여 준다.
  const pages = notes.data?.pages;
  const merged = useMemo(() => {
    if (pages == null || pages.length === 0) return undefined;
    const seen = new Set<string>();
    const items = pages
      .flatMap((page) => page.items)
      .filter((item) => {
        if (seen.has(item.canonicalQuestionId)) return false;
        seen.add(item.canonicalQuestionId);
        return true;
      });
    return { items, total: pages[pages.length - 1]?.total ?? items.length };
  }, [pages]);

  useEffect(() => {
    trackScreen('wrong_notes');
  }, []);

  // 다른 화면에서 뒤쪽 시대(예: 현대)로 열면 고른 칩이 화면 밖에 있다. 그 칩이 보이게 가로로만 넘긴다.
  const chipRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = chipRow.current;
    const active = row?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (row == null || active == null) return;
    const left = active.offsetLeft - row.offsetLeft;
    if (left < row.scrollLeft || left + active.offsetWidth > row.scrollLeft + row.clientWidth) {
      row.scrollLeft = Math.max(0, left - 20);
    }
  }, [era]);

  return (
    <Screen>
      <Section>
        <h1 style={{ fontSize: 24, fontWeight: 700, margin: 0, paddingTop: 24 }}>오답노트</h1>

        {/* 세그먼트 필터: 시대 칩과 시각 위계를 구분하고 aria-pressed 버튼 그룹으로 제공한다. */}
        <div
          role="group"
          aria-label="복습 상태"
          style={{
            display: 'flex',
            gap: 4,
            marginTop: 16,
            padding: 4,
            borderRadius: 12,
            background: colors.surfaceMuted,
          }}
        >
          {TABS.map((item) => {
            const active = tab === item.value;
            return (
              <button
                key={item.value}
                type="button"
                aria-pressed={active}
                onClick={() => setTab(item.value)}
                style={{
                  flex: 1,
                  minHeight: MIN_TOUCH_SIZE,
                  padding: '0 12px',
                  borderRadius: 8,
                  border: 'none',
                  background: active ? colors.white : 'transparent',
                  color: active ? colors.primaryAccessible : colors.textSecondary,
                  boxShadow: active ? '0 1px 2px rgba(0, 0, 0, 0.08)' : 'none',
                  fontSize: 15,
                  fontWeight: active ? 700 : 600,
                  cursor: 'pointer',
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div
          ref={chipRow}
          role="group"
          aria-label="시대 필터"
          style={{ display: 'flex', gap: 6, marginTop: 12, overflowX: 'auto', paddingBottom: 4 }}
        >
          <FilterChip label="전체 시대" active={era == null} onClick={() => setEra(null)} />
          {Object.entries(ERA_LABELS).map(([code, label]) => (
            <FilterChip
              key={code}
              label={label}
              active={era === code}
              onClick={() => setEra(code)}
            />
          ))}
        </div>
      </Section>

      {notes.isRefetchError && notes.data != null && (
        <Section>
          <p role="status">오답 목록을 갱신하지 못했어요. 이전 목록을 보여드리고 있어요.</p>
          <ErrorState
            error={notes.error}
            onRetry={
              notes.isFetching ? undefined : () => void notes.refetch({ cancelRefetch: false })
            }
          />
        </Section>
      )}
      <AsyncBoundary
        query={{
          data: merged,
          isPending: notes.isPending,
          // 더 보기가 실패해도 이미 받은 목록은 그대로 둔다. 오류는 버튼 아래에 보여 준다.
          isError: notes.isError && !notes.isFetchNextPageError,
          error: notes.error,
          refetch: () => void notes.refetch({ cancelRefetch: false }),
        }}
        loadingLabel="오답을 불러오고 있어요"
        empty={(data) =>
          data.items.length === 0 && era != null ? (
            // 필터 때문에 비었는데 "아직 없어요"라고 하면 기록이 사라진 것처럼 보인다.
            <EmptyState
              title={`${ERA_LABELS[era] ?? era} 시대에 ${EMPTY_NOUN[tab]} 없어요`}
              description="다른 시대를 고르거나 전체 시대로 볼 수 있어요."
              action={
                <ActionButton variant="secondary" onClick={() => setEra(null)}>
                  전체 시대 보기
                </ActionButton>
              }
            />
          ) : data.items.length === 0 && tab === 'unreviewed' ? (
            // 미복습만 비었을 수 있다. 오답이 없다고 단정하지 않고 전체 오답으로 안내한다.
            <EmptyState
              title="미복습 오답이 없어요"
              description="틀린 문항을 모두 다시 봤거나 아직 틀린 문항이 없어요."
              action={
                <ActionButton variant="secondary" onClick={() => setTab('all')}>
                  전체 오답 보기
                </ActionButton>
              }
            />
          ) : data.items.length === 0 ? (
            <EmptyState
              title={tab === 'reviewed' ? '복습한 문항이 아직 없어요' : '틀린 문항이 없어요'}
              description={
                tab === 'reviewed'
                  ? '오답을 다시 확인하면 여기에 쌓여요.'
                  : '오늘 5문제를 풀면 틀린 문항이 여기 모여요.'
              }
              action={
                <ActionButton onClick={() => void navigate('/study')}>문제 풀러 가기</ActionButton>
              }
            />
          ) : null
        }
      >
        {(data) => (
          <Section>
            <p style={{ color: colors.textSecondary, fontSize: 13, margin: '16px 0 8px' }}>
              {data.total}개 문항
            </p>
            <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {data.items.map((item) => (
                <WrongNoteCard key={item.canonicalQuestionId} item={item} />
              ))}
            </ul>
            {notes.hasNextPage && (
              <div style={{ margin: '4px 0 24px' }}>
                <ActionButton
                  variant="secondary"
                  onClick={loadMore}
                  disabled={notes.isFetching || notes.isRefetchError}
                  pending={notes.isFetchingNextPage}
                  pendingLabel="오답을 더 불러오고 있어요"
                >
                  더 보기 ({data.items.length}/{data.total})
                </ActionButton>
                {notes.isFetchNextPageError && (
                  <ErrorState error={notes.error} onRetry={loadMore} />
                )}
              </div>
            )}
          </Section>
        )}
      </AsyncBoundary>
    </Screen>
  );
}

function FilterChip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      style={{
        flexShrink: 0,
        minHeight: MIN_TOUCH_SIZE,
        padding: '0 12px',
        borderRadius: 999,
        border: `1px solid ${active ? colors.primary : colors.border}`,
        background: active ? colors.surfaceAccent : colors.white,
        color: active ? colors.primaryAccessible : colors.textSecondary,
        fontSize: 14,
        fontWeight: active ? 600 : 400,
        cursor: 'pointer',
      }}
    >
      {label}
    </button>
  );
}

function WrongNoteCard({ item }: { item: WrongNoteItem }): JSX.Element {
  const [open, setOpen] = useState(false);
  const markReviewed = useMarkReviewed();

  return (
    <li className="note-entry">
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
        <StatusTag tone="neutral">{ERA_LABELS[item.era] ?? item.era}</StatusTag>
        {item.reviewed ? (
          <StatusTag tone="correct">복습완료</StatusTag>
        ) : (
          <StatusTag tone="warning">미복습</StatusTag>
        )}
        {item.retired && <StatusTag tone="neutral">출제 중단</StatusTag>}
      </div>

      <p style={{ margin: '0 0 8px', fontSize: 17, fontWeight: 600, lineHeight: 1.5 }}>
        {item.prompt}
      </p>

      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="note-toggle"
      >
        {open ? '해설 접기' : '해설 보기'}
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18">
          <path d="m4 7 5 5 5-5" stroke="currentColor" strokeWidth="2" fill="none" />
        </svg>
      </button>

      {open && (
        <div style={{ marginTop: 12 }}>
          <ol style={{ listStyle: 'none', margin: '0 0 12px', padding: 0 }}>
            {item.choices.map((choice, index) => (
              <li
                key={`${item.canonicalQuestionId}-${index}`}
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 8,
                  fontSize: 15,
                  lineHeight: 1.55,
                  padding: '10px 12px',
                  marginBottom: 8,
                  borderRadius: 10,
                  border: `1px solid ${
                    index === item.correctIndex
                      ? colors.primaryAccessible
                      : index === item.selectedIndex
                        ? colors.danger
                        : colors.border
                  }`,
                  background:
                    index === item.correctIndex
                      ? colors.surfaceAccent
                      : index === item.selectedIndex
                        ? colors.surfaceDanger
                        : colors.white,
                  color:
                    index === item.correctIndex
                      ? colors.primaryAccessible
                      : index === item.selectedIndex
                        ? colors.danger
                        : colors.textSecondary,
                  fontWeight:
                    index === item.correctIndex || index === item.selectedIndex ? 700 : 400,
                  overflowWrap: 'break-word',
                }}
              >
                <span aria-hidden="true" style={{ fontWeight: 600, flexShrink: 0 }}>
                  {choiceNumber(index)}
                </span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  {choice}
                  {index === item.correctIndex && ' (정답)'}
                  {index === item.selectedIndex && index !== item.correctIndex && ' (내 선택)'}
                </span>
              </li>
            ))}
          </ol>
          <div
            style={{
              padding: 12,
              borderRadius: 10,
              background: colors.surfaceSubtle,
            }}
          >
            <p
              style={{
                margin: 0,
                fontSize: 15,
                lineHeight: 1.6,
                color: colors.textStrong,
                wordBreak: 'keep-all',
              }}
            >
              {item.explanation}
            </p>
            {item.choiceNote != null && <ChoiceNote note={item.choiceNote} />}
            {item.memoryKeyword != null && (
              <p
                style={{
                  margin: '10px 0 0',
                  fontSize: 15,
                  lineHeight: 1.5,
                  color: colors.textSecondary,
                }}
              >
                기억 키워드 · {item.memoryKeyword}
              </p>
            )}
          </div>

          {markReviewed.isError && <ErrorState error={markReviewed.error} />}

          {!item.reviewed && (
            <div style={{ marginTop: 12 }}>
              <ActionButton
                variant="secondary"
                onClick={() =>
                  markReviewed.mutate(item.canonicalQuestionId, {
                    onSuccess: () => trackComplete('review'),
                  })
                }
                pending={markReviewed.isPending}
                pendingLabel="기록하고 있어요"
              >
                복습 완료로 표시
              </ActionButton>
            </div>
          )}
        </div>
      )}
    </li>
  );
}
