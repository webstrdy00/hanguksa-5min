import { useEffect, useRef, type PropsWithChildren, type ReactNode } from 'react';
import { ApiError, NetworkError, ResponseFormatError } from '../api/client.ts';
import { AuthInitializationError } from '../auth/errors.ts';
import { colors } from '../theme.ts';

/**
 * 공통 UI 조각 (공통 05 §3 접근성 P0, 02 UX §5).
 *
 * 여기서 강제하는 것:
 * - loading / empty / error 상태를 화면마다 빠뜨리지 않게 한 곳에 모은다.
 * - 오류를 토스트로 흘려보내지 않고 **재시도 경로**를 함께 준다.
 * - 색만으로 상태를 구분하지 않는다. 항상 텍스트와 아이콘을 함께 쓴다.
 * - 터치 영역은 최소 44px 를 유지한다.
 */

export const MIN_TOUCH_SIZE = 44;

export function Screen({
  hasBottomCta = false,
  children,
}: PropsWithChildren<{ hasBottomCta?: boolean }>): JSX.Element {
  return (
    <main
      style={{
        display: 'flex',
        flexDirection: 'column',
        minHeight: '100dvh',
        boxSizing: 'border-box',
        // BottomCta 가 자체 하단 안전영역을 가지므로 이중 여백을 두지 않는다 (02 UX §5).
        paddingBottom: hasBottomCta ? 0 : 'calc(env(safe-area-inset-bottom, 0px) + 16px)',
      }}
    >
      {children}
    </main>
  );
}

export function Section({ children }: PropsWithChildren): JSX.Element {
  return <section style={{ padding: '0 20px' }}>{children}</section>;
}

export function LoadingState({ label }: { label: string }): JSX.Element {
  return (
    <div
      role="status"
      aria-live="polite"
      style={{ padding: 24, fontSize: 15, color: colors.textSecondary }}
    >
      {label}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}): JSX.Element {
  return (
    <div style={{ padding: '32px 20px', textAlign: 'center', color: colors.textSecondary }}>
      <p style={{ fontSize: 16, fontWeight: 600, color: colors.textStrong, margin: '0 0 8px' }}>
        {title}
      </p>
      {description != null && (
        <p style={{ fontSize: 15, lineHeight: 1.5, margin: '0 0 16px' }}>{description}</p>
      )}
      {action}
    </div>
  );
}

function describeError(error: unknown): { message: string; retryable: boolean } {
  if (error instanceof AuthInitializationError) return { message: error.message, retryable: true };
  if (error instanceof ResponseFormatError) return { message: error.message, retryable: true };
  if (error instanceof NetworkError) return { message: error.message, retryable: true };
  if (error instanceof ApiError) return { message: error.message, retryable: error.retryable };
  return { message: '알 수 없는 오류가 발생했어요.', retryable: true };
}

/**
 * 오류 표시.
 * 문서 요구대로 사라지는 토스트가 아니라 **화면에 남고 재시도 버튼을 준다** (공통 05 §3).
 */
export function ErrorState({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry?: () => void;
}): JSX.Element {
  const { message, retryable } = describeError(error);

  return (
    <div
      role="alert"
      style={{
        margin: '16px 20px',
        padding: 16,
        borderRadius: 12,
        border: `1px solid ${colors.borderDanger}`,
        background: colors.surfaceDanger,
      }}
    >
      <p
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          gap: 8,
          margin: onRetry != null ? '0 0 12px' : 0,
          color: colors.danger,
          fontSize: 15,
          lineHeight: 1.5,
        }}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
          style={{ flexShrink: 0, marginTop: 3 }}
        >
          <path
            d="M8 1.75L14.5 13.25H1.5L8 1.75Z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path d="M8 6V9.25" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="8" cy="11.4" r="0.85" fill="currentColor" />
        </svg>
        <span>{message}</span>
      </p>
      {onRetry != null && (
        <button
          type="button"
          onClick={onRetry}
          style={{
            minHeight: MIN_TOUCH_SIZE,
            padding: '0 16px',
            borderRadius: 8,
            border: `1px solid ${colors.danger}`,
            background: colors.white,
            color: colors.danger,
            fontSize: 15,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          {retryable ? '다시 시도' : '새로고침'}
        </button>
      )}
    </div>
  );
}

/**
 * 로딩·오류·빈 상태를 한 번에 다루는 경계. 화면마다 반복하지 않는다.
 * 이미 받은 데이터가 있으면 자동 재조회가 실패해도 보던 내용을 치우지 않는다.
 */
export function AsyncBoundary<T>({
  query,
  loadingLabel,
  empty,
  children,
}: {
  query: {
    data: T | undefined;
    isPending: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => void;
  };
  loadingLabel: string;
  empty?: (data: T) => ReactNode | null;
  children: (data: T) => ReactNode;
}): JSX.Element {
  if (query.isPending) return <LoadingState label={loadingLabel} />;
  if (query.isError && query.data === undefined) {
    return (
      <ErrorState
        error={query.error}
        onRetry={() => {
          query.refetch();
        }}
      />
    );
  }
  if (query.data === undefined) return <LoadingState label={loadingLabel} />;

  const emptyNode = empty?.(query.data);
  if (emptyNode != null) return <>{emptyNode}</>;

  return <>{children(query.data)}</>;
}

/**
 * 국사편찬위원회 공식 서비스가 아니라는 고지 (09 §4, 하드게이트 P0).
 * 첫 화면과 설정에 반드시 노출한다.
 */
/**
 * 고른 오답 보기가 왜 틀렸는지 (01 PRD). 풀이 화면과 오답노트가 같은 모양을 쓴다.
 * 해설은 서버가 보기 번호로 찾아 준 것만 보여 준다.
 */
export function ChoiceNote({ note }: { note: string }): JSX.Element {
  return (
    <div
      style={{
        marginTop: 12,
        padding: '12px 14px',
        borderRadius: 10,
        border: `1px solid ${colors.borderDanger}`,
        background: colors.surfaceDanger,
      }}
    >
      <p style={{ margin: 0, fontSize: 15, fontWeight: 700, color: colors.danger }}>
        내가 고른 보기
      </p>
      <p
        style={{
          margin: '6px 0 0',
          fontSize: 15,
          lineHeight: 1.6,
          color: colors.textStrong,
          wordBreak: 'keep-all',
        }}
      >
        {note}
      </p>
    </div>
  );
}

export function UnofficialNotice({ compact = false }: { compact?: boolean }): JSX.Element {
  return (
    <p
      style={{
        margin: compact ? '8px 20px 0' : '16px 20px',
        padding: compact ? 0 : '12px 14px',
        borderRadius: 8,
        background: compact ? 'transparent' : colors.surfaceMuted,
        color: colors.textSecondary,
        fontSize: 15,
        lineHeight: 1.5,
      }}
    >
      국사편찬위원회 공식 서비스가 아닌 비공식 학습 보조 서비스예요.
    </p>
  );
}

/**
 * 설정 화면의 서비스 정보 문구 (09 §4, 07 §7).
 *
 * 비공식 고지와 금지 표현 기준을 한 곳에 모아 테스트로 고정한다.
 * 문구를 바꾸면 UnofficialNotice.test.tsx 가 깨진다.
 */
export function SettingsScreenNotice(): JSX.Element {
  return (
    <p
      style={{
        margin: 0,
        padding: 14,
        borderRadius: 12,
        background: colors.surfaceMuted,
        color: colors.textSecondary,
        fontSize: 15,
        lineHeight: 1.65,
      }}
    >
      이 서비스는 국사편찬위원회 공식 서비스가 아닌 비공식 학습 보조 서비스예요.
      <br />
      시험 일정과 접수는 공식 홈페이지에서 확인해주세요.
      <br />
      문항은 자체 제작했고, 오류를 발견하면 문제 화면에서 제보할 수 있어요.
    </p>
  );
}

function StatusIcon({ tone }: { tone: 'correct' | 'wrong' | 'neutral' | 'warning' }): JSX.Element {
  if (tone === 'correct') {
    return (
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path
          d="M2.25 6.25L4.75 8.75L9.75 3.5"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (tone === 'wrong') {
    return (
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M3 3L9 9M9 3L3 9" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      </svg>
    );
  }
  if (tone === 'warning') {
    return (
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M6 2.25V6.75" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
        <circle cx="6" cy="9.25" r="0.95" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <circle cx="6" cy="6" r="2.2" fill="currentColor" />
    </svg>
  );
}

/** 상태를 색이 아니라 텍스트와 아이콘으로 구분한다 (공통 05 §3). */
export function StatusTag({
  tone,
  children,
}: PropsWithChildren<{ tone: 'correct' | 'wrong' | 'neutral' | 'warning' }>): JSX.Element {
  const styles: Record<typeof tone, { background: string; color: string }> = {
    correct: { background: colors.surfaceCorrect, color: colors.primaryAccessible },
    wrong: { background: colors.surfaceDangerTag, color: colors.danger },
    neutral: { background: colors.surfaceMuted, color: colors.textSecondary },
    warning: { background: colors.surfaceWarning, color: colors.warningText },
  };
  const style = styles[tone];

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '2px 8px',
        borderRadius: 6,
        background: style.background,
        color: style.color,
        fontSize: 13,
        fontWeight: 600,
        // 좁은 줄에서 태그가 "꺼/짐"처럼 세로로 접히지 않게 한다.
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}
    >
      <StatusIcon tone={tone} />
      {children}
    </span>
  );
}

/**
 * 기본 버튼.
 * 중복 제출을 막기 위해 pending 중에는 비활성화하고 문구로 진행 상태를 알린다 (02 UX §5).
 */
export function ActionButton({
  onClick,
  disabled = false,
  pending = false,
  pendingLabel = '처리 중이에요',
  variant = 'primary',
  children,
}: PropsWithChildren<{
  onClick: () => void;
  disabled?: boolean;
  pending?: boolean;
  pendingLabel?: string;
  variant?: 'primary' | 'secondary' | 'danger';
}>): JSX.Element {
  const isDisabled = disabled || pending;
  const isSecondary = variant === 'secondary';
  const isDanger = variant === 'danger';

  const background = isDisabled
    ? colors.disabledBg
    : isDanger
      ? colors.danger
      : isSecondary
        ? colors.white
        : colors.primary;
  const color = isDisabled
    ? colors.disabledText
    : isSecondary
      ? colors.textSecondary
      : colors.white;

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={isDisabled}
      aria-busy={pending}
      style={{
        width: '100%',
        minHeight: 52,
        padding: '0 16px',
        boxSizing: 'border-box',
        borderRadius: 12,
        border: isSecondary && !isDisabled ? `1px solid ${colors.borderStrong}` : 'none',
        background,
        color,
        fontSize: 17,
        fontWeight: 700,
        cursor: isDisabled ? 'not-allowed' : 'pointer',
      }}
    >
      {pending ? pendingLabel : children}
    </button>
  );
}

/** 하단 고정 CTA. 키보드가 올라와도 가려지지 않게 safe-area 를 더한다. */
export function BottomCta({ children }: PropsWithChildren): JSX.Element {
  return (
    <div
      style={{
        position: 'sticky',
        bottom: 0,
        boxSizing: 'border-box',
        padding: '12px 20px calc(env(safe-area-inset-bottom, 0px) + 12px)',
        background: 'linear-gradient(to top, #fff 70%, rgba(255,255,255,0))',
      }}
    >
      {children}
    </div>
  );
}

const FOCUSABLE =
  'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * 하단 시트 모달.
 *
 * 열리면 포커스를 시트로 옮기고, Tab 은 시트 안에서만 돈다. Escape 와 딤 영역 탭으로 닫고,
 * 닫히면 연 버튼으로 포커스를 돌려준다. 뒤 화면은 스크롤되지 않는다 (공통 05 §3).
 * `onDismiss` 가 null 이면 처리 중이라 닫지 않는다.
 */
export function BottomSheetDialog({
  label,
  onDismiss,
  maxHeight = '80dvh',
  children,
}: PropsWithChildren<{
  label: string;
  onDismiss: (() => void) | null;
  maxHeight?: string;
}>): JSX.Element {
  const panelRef = useRef<HTMLDivElement>(null);
  const dismissRef = useRef(onDismiss);

  useEffect(() => {
    dismissRef.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    const panel = panelRef.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panel?.focus();

    const onKeyDown = (event: KeyboardEvent): void => {
      if (panel == null) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        dismissRef.current?.();
        return;
      }
      if (event.key !== 'Tab') return;

      const focusables = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (first == null || last == null) {
        event.preventDefault();
        panel.focus();
      } else if (!panel.contains(active)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && (active === first || active === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      if (opener?.isConnected === true) opener.focus();
    };
  }, []);

  return (
    <div
      onClick={(event) => {
        if (event.target === event.currentTarget) dismissRef.current?.();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        background: colors.backdrop,
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'flex-end',
        zIndex: 100,
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        style={{
          width: '100%',
          maxWidth: 480,
          boxSizing: 'border-box',
          background: colors.white,
          borderTopLeftRadius: 20,
          borderTopRightRadius: 20,
          padding: '20px 20px calc(env(safe-area-inset-bottom, 0px) + 20px)',
          maxHeight,
          overflowY: 'auto',
          outline: 'none',
        }}
      >
        {children}
      </div>
    </div>
  );
}
