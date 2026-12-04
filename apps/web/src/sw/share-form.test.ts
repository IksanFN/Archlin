import { describe, expect, it } from 'vitest';
import { readShareForm } from './share-form';

describe('readShareForm', () => {
  it('reads title, text, url and non-empty files and fills missing fields with empty strings', () => {
    const form = new FormData();
    form.set('text', 'Server down');
    form.append('files', new File(['abc'], 'foto.png', { type: 'image/png' }));
    form.append('files', new File([], 'kosong.txt', { type: 'text/plain' }));
    form.append('other', new File(['ignored'], 'other.txt', { type: 'text/plain' }));

    const parsed = readShareForm(form);
    expect(parsed.title).toBe('');
    expect(parsed.text).toBe('Server down');
    expect(parsed.url).toBe('');
    expect(parsed.files.map((file) => file.name)).toEqual(['foto.png']);
  });
});
