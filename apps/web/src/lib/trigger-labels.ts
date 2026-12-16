import type { ContextTriggerView, TriggerType } from '@archlin/platform/contracts';
import { messages } from '../i18n/id';

const copy = messages.triggers;

export function describeTrigger(view: ContextTriggerView): string {
  if (view.type === 'keyword') return copy.keywordRule(view.value);
  if (view.valueLabel === null) return copy.goneRule[view.type];
  // Only a page can be untitled; a tag or a space always has a name.
  const name = view.valueLabel === '' ? messages.page.untitled : view.valueLabel;
  return copy.rule[view.type](name);
}

const ICONS = { tag: 'tag', space: 'folder', entity: 'file', keyword: 'text' } as const;

export function triggerIconName(type: TriggerType): 'tag' | 'folder' | 'file' | 'text' {
  return ICONS[type];
}
