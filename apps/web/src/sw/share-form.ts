import type { ShareDraft } from './capture-queue';

const stringField = (form: FormData, key: string): string => {
  const value = form.get(key);
  return typeof value === 'string' ? value : '';
};

export function readShareForm(form: FormData): ShareDraft {
  const files: File[] = [];
  for (const entry of form.getAll('files')) {
    if (entry instanceof File && entry.size > 0) files.push(entry);
  }
  return {
    title: stringField(form, 'title'),
    text: stringField(form, 'text'),
    url: stringField(form, 'url'),
    files,
  };
}
