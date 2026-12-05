import { issueOwnerScope } from '@archlin/kernel/trusted';
import { describe, expect, it } from 'vitest';
import { handleShareCapture, normalizeSharePayload } from './capture-routes';
import type { CaptureRouteDeps } from './capture-routes';

describe('handleShareCapture', () => {
  it('refuses a session past its share budget before reading the body', async () => {
    const keys: string[] = [];
    let bodyRead = false;
    const body = new ReadableStream({ pull: () => void (bodyRead = true) }, { highWaterMark: 0 });
    const request = new Request('http://localhost/capture/share', { method: 'POST', body, duplex: 'half' } as RequestInit);
    const auth = { scope: issueOwnerScope('0193a000-0000-7000-8000-000000000001'), sessionPublicId: 'session-1', reauthUntil: null };
    const shareLimiter: CaptureRouteDeps['shareLimiter'] = {
      take: (key) => {
        keys.push(key);
        return { allowed: false, retryAfterSeconds: 42 };
      },
    };
    const deps = { shareLimiter } as CaptureRouteDeps;

    await expect(handleShareCapture({ request, auth }, deps)).rejects.toMatchObject({
      code: 'rate_limited',
      details: { retryAfterSeconds: 42 },
    });
    expect(keys).toEqual(['session-1']);
    expect(bodyRead).toBe(false);
  });
});

describe('normalizeSharePayload', () => {
  it('keeps text and a web url as they are', () => {
    expect(normalizeSharePayload({ title: '', text: ' Server down ', url: 'https://status.x.id' })).toEqual({
      text: 'Server down',
      url: 'https://status.x.id',
    });
  });

  it('puts a title that the text does not contain on the first line', () => {
    expect(normalizeSharePayload({ title: 'Grup Infra', text: 'deploy jam 9', url: '' })).toEqual({
      text: 'Grup Infra\ndeploy jam 9',
      url: null,
    });
    expect(normalizeSharePayload({ title: 'deploy', text: 'deploy jam 9', url: '' }).text).toBe('deploy jam 9');
  });

  it('moves a url field that is not http or https into the text', () => {
    expect(normalizeSharePayload({ title: '', text: 'cek', url: 'javascript:alert(1)' })).toEqual({
      text: 'cek\njavascript:alert(1)',
      url: null,
    });
  });
});
