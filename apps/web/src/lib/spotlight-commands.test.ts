import { describe, expect, it } from 'vitest';
import { COMMANDS, matchCommands } from './spotlight-commands';

const ids = (query: string) => matchCommands(query, COMMANDS).map((c) => c.id);

describe('matchCommands', () => {
  it('matches commands by keyword prefix and ignores an empty query', () => {
    expect(ids('sam')).toEqual(['open-trash']);
    expect(ids('work')).toEqual(['open-system-status']);
    expect(ids('backup')).toEqual(['open-system-status']);
    expect(matchCommands('', COMMANDS)).toEqual([]);
  });

  it('treats a blank query as empty', () => {
    expect(ids('   ')).toEqual([]);
  });

  it('matches the start of any word in the label', () => {
    expect(ids('buka')).toEqual(['open-trash', 'open-system-status']);
    expect(ids('tra')).toEqual(['open-trash']);
    expect(ids('stat')).toEqual(['open-system-status']);
    expect(ids('sis')).toEqual(['open-system-status']);
  });

  it('ignores case and surrounding spaces', () => {
    expect(ids('  SAMP ')).toEqual(['open-trash']);
    expect(ids('  SISTEM ')).toEqual(['open-system-status']);
  });

  it('does not match the middle of a word', () => {
    expect(ids('rash')).toEqual([]);
    expect(ids('tatus')).toEqual([]);
  });

  it('matches a query of several words when every word starts a word of the command', () => {
    expect(ids('status sistem')).toEqual(['open-system-status']);
    expect(ids('buka   tr')).toEqual(['open-trash']);
    expect(ids('buka zzz')).toEqual([]);
  });

  it('returns nothing when no command matches', () => {
    expect(ids('zzz')).toEqual([]);
  });
});
