import { colors } from '../theme.ts';
import { ErrorState, Section } from './common.tsx';

/**
 * 시험 일정 조회 실패 안내.
 * "올라온 일정이 없음"과 구분한다. 실패를 일정 없음으로 보여 주면 사용자가 기다리기만 한다 (IMPROVEMENTS #1).
 */
export function ExamsLoadError({
  error,
  onRetry,
  heading: Heading = 'h1',
}: {
  error: unknown;
  onRetry: () => void;
  heading?: 'h1' | 'h2';
}): JSX.Element {
  return (
    <>
      <Section>
        <div style={{ paddingTop: 28 }}>
          <Heading style={{ fontSize: 20, fontWeight: 700, margin: '0 0 4px' }}>
            시험 일정을 불러오지 못했어요
          </Heading>
          <p style={{ color: colors.textSecondary, fontSize: 15, lineHeight: 1.5, margin: 0 }}>
            일정이 없는 것이 아니라 잠시 불러오지 못했어요. 다시 시도해 주세요.
          </p>
        </div>
      </Section>
      <ErrorState error={error} onRetry={onRetry} />
    </>
  );
}
