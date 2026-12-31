import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { trackScreen } from '../analytics/events.ts';
import { useCorrections, useExams } from '../api/hooks.ts';
import { DeleteAccountDialog } from '../components/DeleteAccountDialog.tsx';
import { NotificationSetting } from '../components/NotificationSetting.tsx';
import {
  ActionButton,
  AsyncBoundary,
  Screen,
  SettingsScreenNotice,
  Section,
  StatusTag,
} from '../components/common.tsx';
import { openPrivacyPolicy } from '../legal/privacy.ts';
import { notificationsLaunched } from '../notifications/consent.ts';
import { colors, formatDday, formatKstDate } from '../theme.ts';

/**
 * 설정 (02 UX §3).
 *
 * V1 항목: 목표 변경, 정정 안내, 비공식 고지, 문의.
 * 알림 동의는 9단계, 데이터 삭제는 10단계에서 붙인다.
 * 문서에 없는 메뉴는 만들지 않는다.
 */
export function SettingsScreen(): JSX.Element {
  const navigate = useNavigate();
  const client = useQueryClient();
  const exams = useExams(true);
  const corrections = useCorrections(true);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    trackScreen('settings');
  }, []);

  return (
    <Screen>
      <Section>
        <h1 style={{ fontSize: 24, fontWeight: 700, margin: 0, paddingTop: 24 }}>설정</h1>
      </Section>

      <Section>
        <h2 style={{ fontSize: 17, fontWeight: 700, margin: '24px 0 12px' }}>학습 목표</h2>
        <AsyncBoundary query={exams} loadingLabel="목표를 불러오고 있어요">
          {(data) => (
            <div
              style={{
                padding: 16,
                borderRadius: 12,
                background: colors.surfaceAccent,
              }}
            >
              {data.goal.exam == null && data.goal.targetGrade != null ? (
                // 회차를 나중에 고르기로 한 상태 (§9 #20)
                <>
                  <p style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
                    심화 {data.goal.targetGrade}급 목표
                  </p>
                  <p
                    style={{
                      margin: '4px 0 0',
                      fontSize: 15,
                      lineHeight: 1.5,
                      color: colors.textSecondary,
                    }}
                  >
                    시험 회차는 아직 고르지 않았어요.
                  </p>
                </>
              ) : data.goal.exam == null ? (
                <p style={{ margin: 0, fontSize: 15, color: colors.textSecondary }}>
                  아직 목표를 고르지 않았어요.
                </p>
              ) : (
                <>
                  <p style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
                    제{data.goal.exam.round}회 심화
                    {data.goal.targetGrade != null && ` · ${data.goal.targetGrade}급 목표`}
                  </p>
                  <p
                    style={{
                      margin: '4px 0 0',
                      fontSize: 15,
                      lineHeight: 1.5,
                      color: colors.textSecondary,
                    }}
                  >
                    {data.goal.exam.examDate} · {formatDday(data.goal.exam.dday)}
                  </p>
                  {data.goal.needsReselection && (
                    <p style={{ marginTop: 8 }}>
                      <StatusTag tone="warning">다시 골라야 해요</StatusTag>
                    </p>
                  )}
                </>
              )}

              <div style={{ marginTop: 12 }}>
                <ActionButton variant="secondary" onClick={() => void navigate('/onboarding')}>
                  목표 변경하기
                </ActionButton>
              </div>
            </div>
          )}
        </AsyncBoundary>
      </Section>

      {corrections.data != null && corrections.data.corrections.length > 0 && (
        <Section>
          <h2 style={{ fontSize: 17, fontWeight: 700, margin: '24px 0 12px' }}>정정 안내</h2>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {corrections.data.corrections.map((notice) => (
              <li
                key={notice.id}
                style={{
                  padding: 14,
                  marginBottom: 8,
                  borderRadius: 12,
                  background: colors.surfaceSubtle,
                  fontSize: 15,
                  lineHeight: 1.6,
                  color: colors.textSecondary,
                }}
              >
                {notice.message}
                <span
                  style={{
                    display: 'block',
                    marginTop: 4,
                    fontSize: 13,
                    color: colors.textSecondary,
                  }}
                >
                  {formatKstDate(notice.publishedAt)}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {/* 콘솔 승인 전(템플릿 코드 없음)에는 알림이 없으므로 영역을 두지 않는다 (§9 #23). */}
      {notificationsLaunched() && (
        <Section>
          <h2 style={{ fontSize: 17, fontWeight: 700, margin: '24px 0 12px' }}>알림</h2>
          <NotificationSetting />
        </Section>
      )}

      <Section>
        <h2 style={{ fontSize: 17, fontWeight: 700, margin: '24px 0 12px' }}>데이터 삭제</h2>
        <p
          style={{
            margin: '0 0 12px',
            color: colors.textSecondary,
            fontSize: 15,
            lineHeight: 1.6,
          }}
        >
          학습 기록과 오답노트, 연속 학습일이 모두 사라져요. 되돌릴 수 없어요.
        </p>
        <ActionButton variant="secondary" onClick={() => setDeleteOpen(true)}>
          데이터 삭제 및 탈퇴
        </ActionButton>
      </Section>

      <Section>
        <h2 style={{ fontSize: 17, fontWeight: 700, margin: '24px 0 12px' }}>서비스 정보</h2>
        <SettingsScreenNotice />
        <div style={{ marginTop: 12 }}>
          <ActionButton variant="secondary" onClick={() => void openPrivacyPolicy()}>
            개인정보처리방침
          </ActionButton>
        </div>
      </Section>

      <div style={{ height: 32 }} />

      {deleteOpen && (
        <DeleteAccountDialog
          onClose={() => setDeleteOpen(false)}
          onDeleted={() => {
            // 확인을 누르지 않고 뒤로 가도 삭제한 계정의 목표·기록이 남지 않게 한다.
            if (mounted.current) client.clear();
            // 처리 중에 이미 뒤로 갔으면 보고 있는 화면도 새 계정으로 다시 받는다.
            else void client.resetQueries();
          }}
          onDone={() => {
            setDeleteOpen(false);
            // 삭제한 계정의 목표·기록이 첫 화면에 남지 않게 한다.
            client.clear();
            // 세션이 끝나 첫 화면으로 돌아간다. AuthProvider 가 다시 bootstrap 한다.
            void navigate('/', { replace: true });
          }}
        />
      )}
    </Screen>
  );
}
