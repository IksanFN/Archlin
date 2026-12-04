import { describe, expect, it } from 'vitest';
import { normalizeSharePayload } from './capture-routes';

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
