import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildShareMessage, SHARE_PATH, shareDailyResult } from './result-share.ts';

const { share } = vi.hoisted(() => ({
  share: { createLink: vi.fn(), sendMessage: vi.fn() },
}));
vi.mock('@apps-in-toss/web-framework', () => ({ Share: share }));

beforeEach(() => {
  share.createLink.mockReset();
  share.sendMessage.mockReset().mockResolvedValue(undefined);
});

describe('buildShareMessage', () => {
  it('완료 사실·연속일·링크만 담고 점수나 결과를 담지 않는다', () => {
    const message = buildShareMessage(3, 'https://toss.im/_m/MOCK');
    expect(message).toBe(
      [
        '한능검 5분으로 오늘의 한국사 5문제를 풀었어요.',
        '3일째 이어서 공부하고 있어요.',
        '하루 5분, 같이 풀어 봐요.',
        'https://toss.im/_m/MOCK',
      ].join('\n'),
    );
    expect(message).not.toMatch(/\d+\s*\/\s*\d+|점|틀|합격|급/);
  });

  it.each([undefined, 0, 1, 2.5])('연속일 %s는 문장으로 넣지 않는다', (days) => {
    expect(buildShareMessage(days, 'https://toss.im/_m/MOCK')).not.toContain('일째');
  });

  it('링크가 없으면 토스 검색 안내로 대신한다', () => {
    const message = buildShareMessage(5, null);
    expect(message).toContain("토스에서 '한능검 5분'을 검색해 보세요.");
    expect(message).not.toContain('http');
  });
});

describe('shareDailyResult', () => {
  it('앱 딥링크로 공유 링크를 만들어 공유 창에 넘긴다', async () => {
    share.createLink.mockResolvedValue('https://toss.im/_m/MOCK');
    await shareDailyResult(2);
    expect(share.createLink).toHaveBeenCalledExactlyOnceWith({ path: SHARE_PATH });
    expect(SHARE_PATH).toBe('intoss://hanguksa5min');
    expect(share.sendMessage).toHaveBeenCalledExactlyOnceWith({
      message: buildShareMessage(2, 'https://toss.im/_m/MOCK'),
    });
  });

  it.each([
    ['실패', () => share.createLink.mockRejectedValue(new Error('MOCK unsupported'))],
    ['빈 링크', () => share.createLink.mockResolvedValue('')],
  ])('링크 생성이 %s이면 검색 안내 문구로 공유한다', async (_label, arrange) => {
    arrange();
    await shareDailyResult(2);
    expect(share.sendMessage).toHaveBeenCalledExactlyOnceWith({
      message: buildShareMessage(2, null),
    });
  });

  it('공유 창을 열 수 없으면 오류를 그대로 알린다', async () => {
    share.createLink.mockResolvedValue('https://toss.im/_m/MOCK');
    share.sendMessage.mockRejectedValue(new Error('MOCK no bridge'));
    await expect(shareDailyResult(2)).rejects.toThrow('MOCK no bridge');
  });
});
