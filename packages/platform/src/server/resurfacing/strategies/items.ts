import { ValidationError } from '@archlin/kernel';
import type { SurfaceAction, SurfaceItem } from '@archlin/kernel';
import { ACTION_LABELS } from '../copy';

export const actionsFor = (...ids: (keyof typeof ACTION_LABELS)[]): SurfaceAction[] =>
  ids.map((id) => ({ id, label: ACTION_LABELS[id] }));

// Schedule keys are "<mode>:<scheduleId>:<day>".
export function scheduleIdOf(item: SurfaceItem): string {
  const id = item.key.split(':')[1];
  if (!id) throw new Error(`Not a schedule item key: ${item.key}`);
  return id;
}

export const unknownAction = (): ValidationError => new ValidationError('unknown_action', 'Aksi tidak dikenali');
