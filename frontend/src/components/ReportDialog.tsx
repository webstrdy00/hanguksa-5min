import { useState } from 'react';
import { trackOperational } from '../analytics/events.ts';
import { useReportQuestion } from '../api/hooks.ts';
import { REPORT_REASONS, REPORT_REASON_LABELS, type ReportReason } from '../api/types.ts';
import { colors } from '../theme.ts';
import { ActionButton, BottomSheetDialog, ErrorState, MIN_TOUCH_SIZE } from './common.tsx';

/**
 * 오류 제보 (06 백로그 P0, 08 §2).
 *
 * 사용자가 고른 답은 보내지 않는다. 서버도 저장하지 않는다 (08 §2).
 * 사유는 라디오로 고르고 보충 설명만 선택 입력이다. 운영 데이터 편향을 막기 위해 기본 선택을 두지 않는다.
 */
export function ReportDialog({
  questionRevisionId,
  onClose,
}: {
  questionRevisionId: string;
  onClose: () => void;
}): JSX.Element {
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [detail, setDetail] = useState('');
  const [done, setDone] = useState(false);
  const report = useReportQuestion();

  const submit = (): void => {
    if (reason == null) return;
    report.mutate(
      {
        questionRevisionId,
        reason,
        ...(detail.trim().length > 0 ? { detail: detail.trim() } : {}),
      },
      {
        onSuccess: ({ merged }) => {
          setDone(true);
          // 이미 접수된 신고에 합쳐진 것은 세지 않는다. 보충 설명은 보내지 않는다 (07 §7).
          if (!merged) trackOperational('question_report', { reason });
        },
      },
    );
  };

  return (
    <BottomSheetDialog label="문항 오류 제보" onDismiss={report.isPending ? null : onClose}>
      {done ? (
        <>
          <h2 style={{ fontSize: 18, margin: '0 0 8px' }}>제보를 받았어요</h2>
          <p
            style={{
              color: colors.textSecondary,
              fontSize: 15,
              lineHeight: 1.5,
              margin: '0 0 20px',
            }}
          >
            검토 후 반영할게요. 이미 푼 기록과 연속 학습일은 그대로 유지돼요.
          </p>
          <ActionButton onClick={onClose}>닫기</ActionButton>
        </>
      ) : (
        <>
          <h2 style={{ fontSize: 18, margin: '0 0 4px' }}>어떤 문제가 있나요?</h2>
          <p
            style={{
              color: colors.textSecondary,
              fontSize: 15,
              lineHeight: 1.5,
              margin: '0 0 16px',
            }}
          >
            고른 답은 전송되지 않아요.
          </p>

          <fieldset style={{ border: 'none', padding: 0, margin: '0 0 16px' }}>
            <legend className="sr-only">제보 사유</legend>
            {REPORT_REASONS.map((value) => (
              <label
                key={value}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  minHeight: MIN_TOUCH_SIZE,
                  fontSize: 15,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="radio"
                  name="report-reason"
                  value={value}
                  checked={reason === value}
                  onChange={() => setReason(value)}
                  style={{ width: 20, height: 20 }}
                />
                {REPORT_REASON_LABELS[value]}
              </label>
            ))}
          </fieldset>

          <label style={{ display: 'block', fontSize: 15, marginBottom: 6 }}>
            보충 설명 (선택)
            <textarea
              value={detail}
              onChange={(event) => setDetail(event.target.value.slice(0, 500))}
              rows={3}
              maxLength={500}
              placeholder="어떤 점이 이상한지 알려주세요"
              style={{
                width: '100%',
                marginTop: 6,
                padding: 12,
                borderRadius: 8,
                border: `1px solid ${colors.borderStrong}`,
                fontSize: 15,
                fontFamily: 'inherit',
                resize: 'vertical',
                boxSizing: 'border-box',
              }}
            />
          </label>

          {report.isError && <ErrorState error={report.error} />}

          <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
            {/* 보내는 중에 닫으면 실패해도 알 수 없다. 배경 탭·Escape 와 같은 규칙을 쓴다. */}
            <ActionButton variant="secondary" onClick={onClose} disabled={report.isPending}>
              닫기
            </ActionButton>
            <ActionButton
              onClick={submit}
              disabled={reason == null}
              pending={report.isPending}
              pendingLabel="보내는 중이에요"
            >
              제보하기
            </ActionButton>
          </div>
        </>
      )}
    </BottomSheetDialog>
  );
}
