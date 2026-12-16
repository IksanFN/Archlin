import type { ContextTriggerView } from '@archlin/platform/contracts';
import { describe, expect, it } from 'vitest';
import { describeTrigger, triggerIconName } from './trigger-labels';

const rule = (extra: Partial<ContextTriggerView>): ContextTriggerView => ({
  id: 'r',
  type: 'tag',
  value: 'x',
  valueLabel: 'deploy',
  severity: 'info',
  message: null,
  createdAt: '2026-12-11T00:00:00.000Z',
  ...extra,
});

describe('describeTrigger', () => {
  it('describes each kind of rule in one sentence', () => {
    expect(describeTrigger(rule({}))).toBe('Saat membuka halaman bertag deploy');
    expect(describeTrigger(rule({ type: 'space', valueLabel: 'Kerja' }))).toBe('Saat membuka halaman di space Kerja');
    expect(describeTrigger(rule({ type: 'entity', valueLabel: 'Deploy ke production' }))).toBe(
      'Saat membuka halaman Deploy ke production',
    );
    expect(describeTrigger(rule({ type: 'keyword', value: 'naik ke prod', valueLabel: null }))).toBe(
      'Saat teks halaman atau Inbox memuat “naik ke prod”',
    );
  });

  it('says when the tag, space or page of a rule is gone', () => {
    expect(describeTrigger(rule({ valueLabel: null }))).toBe('Saat membuka tag yang sudah dihapus');
    expect(describeTrigger(rule({ type: 'space', valueLabel: null }))).toBe('Saat membuka space yang sudah dihapus');
    expect(describeTrigger(rule({ type: 'entity', valueLabel: null }))).toBe('Saat membuka halaman yang sudah dihapus');
  });

  it('quotes a keyword without changing it', () => {
    expect(describeTrigger(rule({ type: 'keyword', value: 'c++ (lama)', valueLabel: null }))).toContain('“c++ (lama)”');
  });

  it('names an untitled page rather than printing nothing', () => {
    expect(describeTrigger(rule({ type: 'entity', valueLabel: '' }))).toBe('Saat membuka halaman Tanpa judul');
  });
});

describe('triggerIconName', () => {
  it('gives each kind its own icon', () => {
    expect([triggerIconName('tag'), triggerIconName('space'), triggerIconName('entity'), triggerIconName('keyword')]).toEqual([
      'tag',
      'folder',
      'file',
      'text',
    ]);
  });
});
