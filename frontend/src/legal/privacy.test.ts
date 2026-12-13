import { afterEach, describe, expect, it, vi } from 'vitest';

const openURL = vi.fn();
vi.mock('@apps-in-toss/web-framework', () => ({ Device: { openURL } }));

const { PRIVACY_POLICY_URL, openPrivacyPolicy } = await import('./privacy.ts');

describe('openPrivacyPolicy', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    openURL.mockReset();
  });

  it('opens the public HTTPS policy page through the SDK', async () => {
    openURL.mockResolvedValue(undefined);
    const fallback = vi.spyOn(window, 'open').mockReturnValue(null);
    await openPrivacyPolicy();
    expect(PRIVACY_POLICY_URL).toMatch(/^https:\/\/.+\/privacy$/);
    expect(openURL).toHaveBeenCalledWith(PRIVACY_POLICY_URL);
    expect(fallback).not.toHaveBeenCalled();
  });

  it('falls back to a plain web link when the SDK cannot open it', async () => {
    openURL.mockRejectedValue(
      Object.assign(new Error('unsupported'), { code: 'UNSUPPORTED_APP_VERSION' }),
    );
    const fallback = vi.spyOn(window, 'open').mockReturnValue(null);
    await openPrivacyPolicy();
    expect(fallback).toHaveBeenCalledWith(PRIVACY_POLICY_URL, '_blank', 'noopener,noreferrer');
  });
});
