import { describe, expect, it } from 'vitest';
import { leadToFirstMark } from './snippet-lead';

describe('leadToFirstMark', () => {
  it('keeps the last four words before the first match and marks the cut', () => {
    const parts = [
      { text: 'Untuk memulihkan database setelah migrasi gagal, jalankan ', mark: false },
      { text: 'rollback', mark: true },
      { text: ' lalu cek tabel.', mark: false },
    ];
    expect(leadToFirstMark(parts)).toEqual([
      { text: '… setelah migrasi gagal, jalankan ', mark: false },
      { text: 'rollback', mark: true },
      { text: ' lalu cek tabel.', mark: false },
    ]);
  });

  it('leaves a lead of four words or fewer as it is', () => {
    const parts = [
      { text: 'Cara cepat menjalankan ', mark: false },
      { text: 'rollback', mark: true },
    ];
    expect(leadToFirstMark(parts)).toEqual(parts);
  });

  it('leaves a snippet that starts with a match or has none as it is', () => {
    const startsMarked = [
      { text: 'Rollback', mark: true },
      { text: ' database produksi setelah migrasi gagal di tengah jalan', mark: false },
    ];
    const unmarked = [{ text: 'Langkah memulihkan database setelah migrasi gagal di tengah jalan', mark: false }];
    expect(leadToFirstMark(startsMarked)).toEqual(startsMarked);
    expect(leadToFirstMark(unmarked)).toEqual(unmarked);
  });
});
