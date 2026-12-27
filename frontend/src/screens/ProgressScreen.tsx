import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { trackScreen } from '../analytics/events.ts';
import { useProgress } from '../api/hooks.ts';
import { ERA_LABELS, type EraProgress } from '../api/types.ts';
import {
  AsyncBoundary,
  EmptyState,
  MIN_TOUCH_SIZE,
  Screen,
  Section,
  StatusTag,
} from '../components/common.tsx';
import { colors } from '../theme.ts';
import { wrongNotesPath } from './wrong-notes-path.ts';

/**
 * 학습현황 (02 UX §3, 07 §3).
 *
 * 절대 하지 않는 것:
 * - 노출 5회 미만 영역에 퍼센트를 만들어 보여주기 (서버가 null 로 주고 화면은 "데이터 부족"으로 표시)
 * - 합격 확률/예상 점수 표시
 * - 내부 모델 점수 노출
 */
export function ProgressScreen(): JSX.Element {
  const progress = useProgress(true);

  useEffect(() => {
    trackScreen('progress');
  }, []);

  return (
    <Screen>
      <Section>
        <h1 style={{ fontSize: 24, fontWeight: 700, margin: 0, paddingTop: 24 }}>학습현황</h1>
      </Section>

      <AsyncBoundary
        query={progress}
        loadingLabel="학습 기록을 불러오고 있어요"
        empty={(data) =>
          data.summary.totalSeen === 0 ? (
            <EmptyState
              title="아직 학습 기록이 없어요"
              description="오늘 5문제를 풀면 시대별 기록이 쌓여요."
            />
          ) : null
        }
      >
        {(data) => (
          <>
            <Section>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 12,
                  marginTop: 20,
                }}
              >
                <SummaryCard label="연속 학습" value={`${data.streak.days}일`} />
                <SummaryCard
                  label="전체 정답률"
                  value={
                    data.summary.accuracyPercent == null
                      ? '데이터 부족'
                      : `${data.summary.accuracyPercent}%`
                  }
                />
              </div>
            </Section>

            <Section>
              <h2 style={{ fontSize: 18, fontWeight: 700, margin: '24px 0 12px' }}>최근 7일</h2>
              <ul
                style={{
                  display: 'flex',
                  gap: 6,
                  listStyle: 'none',
                  padding: 0,
                  margin: 0,
                }}
              >
                {data.recentDays.map((day) => (
                  <li key={day.studyDate} style={{ flex: 1, minWidth: 0, textAlign: 'center' }}>
                    <div
                      aria-hidden="true"
                      style={{
                        minHeight: 44,
                        padding: '6px 2px',
                        boxSizing: 'border-box',
                        borderRadius: 10,
                        // 흰 13px 글자 대비 4.5:1 이상을 위해 blue700(#1b64da, 5.41:1)을 쓴다.
                        background: day.completed ? colors.primaryAccessible : colors.surfaceMuted,
                        color: colors.white,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 13,
                        fontWeight: 700,
                      }}
                    >
                      {/* 모두 제외된 날은 0점이 아니라 채점 대상이 없다. 완료 표시만 남긴다. */}
                      {day.completed
                        ? day.validCount > 0
                          ? `${day.score ?? 0}/${day.validCount}`
                          : '✓'
                        : ''}
                    </div>
                    <span
                      aria-hidden="true"
                      style={{
                        display: 'inline-block',
                        marginTop: 4,
                        fontSize: 13,
                        color: colors.textSecondary,
                      }}
                    >
                      {day.studyDate.slice(8)}일
                    </span>
                    <span className="sr-only">
                      {day.studyDate}{' '}
                      {!day.completed
                        ? '학습 없음'
                        : day.validCount > 0
                          ? `완료, ${day.validCount}문제 중 ${day.score ?? 0}개 맞힘`
                          : '완료, 채점 대상 없음'}
                    </span>
                  </li>
                ))}
              </ul>
            </Section>

            <Section>
              <h2 style={{ fontSize: 18, fontWeight: 700, margin: '24px 0 12px' }}>시대별 기록</h2>
              <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 24px' }}>
                {data.eras.map((era) => (
                  <EraRow key={era.era} era={era} />
                ))}
              </ul>
            </Section>
          </>
        )}
      </AsyncBoundary>
    </Screen>
  );
}

function SummaryCard({ label, value }: { label: string; value: string }): JSX.Element {
  return (
    <div className="progress-stat">
      <p style={{ color: colors.textSecondary, fontSize: 13, margin: 0 }}>{label}</p>
      <p style={{ margin: '4px 0 0', fontSize: 22, fontWeight: 700 }}>{value}</p>
    </div>
  );
}

function EraRow({ era }: { era: EraProgress }): JSX.Element {
  const label = ERA_LABELS[era.era] ?? era.era;
  const insufficient = era.status === 'insufficient_data' || era.accuracyPercent == null;

  return (
    <li className="era-row">
      <div className="era-name">
        <span>{label}</span>
        <span>{era.seenCount}문항</span>
      </div>
      <div className="era-data">
        {insufficient ? (
          // 07 §3: 표본이 적으면 퍼센트를 만들어 보여주지 않는다.
          <StatusTag tone="neutral">데이터 부족</StatusTag>
        ) : (
          <>
            {era.status === 'weak' && (
              // 취약 표시에서 바로 그 시대 미복습 오답으로 간다 (IMPROVEMENTS #6).
              <Link
                to={wrongNotesPath(era.era)}
                aria-label={`${label} 복습 필요, 오답노트에서 보기`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 2,
                  minHeight: MIN_TOUCH_SIZE,
                  color: colors.warningText,
                  textDecoration: 'none',
                }}
              >
                <StatusTag tone="warning">복습 필요</StatusTag>
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M6 3.5L10.5 8L6 12.5"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </Link>
            )}
            <span className="era-rate" aria-hidden="true">
              {era.accuracyPercent}%
            </span>
          </>
        )}
      </div>
      {!insufficient && era.accuracyPercent != null && (
        <span
          className="era-track"
          role="meter"
          aria-label={`${label} 정답률`}
          aria-valuenow={era.accuracyPercent}
          aria-valuetext={`${era.accuracyPercent}%`}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <span
            style={{
              width: `${era.accuracyPercent}%`,
              background: era.status === 'weak' ? colors.warningText : colors.primaryAccessible,
            }}
          />
        </span>
      )}
    </li>
  );
}
