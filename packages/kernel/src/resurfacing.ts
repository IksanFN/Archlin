import type { OwnerId, ReadTx, WriteTx } from './uow';

export interface ResurfaceContext {
  readonly now: Date;
  // 'YYYY-MM-DD' in the owner's zone.
  readonly today: string;
  readonly timezone: string;
  readonly ownerId: OwnerId;
}

export interface SurfaceEntity {
  readonly id: string;
  readonly kind: string;
}

export interface SurfaceAction {
  readonly id: string;
  readonly label: string;
}

export type SurfaceNotify = 'digest' | 'immediate' | 'none';

export interface SurfaceItem {
  readonly key: string;
  readonly strategyId: string;
  readonly entity?: SurfaceEntity;
  readonly section: string;
  readonly reason: string;
  readonly priority: number;
  readonly actions: readonly SurfaceAction[];
  readonly notify: SurfaceNotify;
  // How many things the item stands for in the digest; an aggregate counts its members. Default 1.
  readonly count?: number;
}

export interface BriefingSectionDefinition {
  readonly id: string;
  readonly label: string;
  readonly icon: string;
  readonly order: number;
  // The digest says "review" where the section heading says "Waktunya diingat".
  readonly digestLabel?: string;
}

export interface ResurfacingStrategy {
  readonly id: string;
  // Declared up front so a failed collect still tells which sections could not load.
  readonly sections: readonly string[];
  collect(ctx: ResurfaceContext, tx: ReadTx): Promise<SurfaceItem[]>;
  act?(item: SurfaceItem, actionId: string, ctx: ResurfaceContext, tx: WriteTx): Promise<void>;
}

// A key names one occurrence of an item, so a repeated action or send can be recognised.
export const SURFACE_KEY_PATTERN = /^[a-z][a-zA-Z0-9]*:[A-Za-z0-9:_-]{1,150}$/;
export const SURFACE_ACTION_ID_PATTERN = /^[a-z][a-zA-Z0-9]{0,31}$/;

export function defineResurfacingStrategy(strategy: ResurfacingStrategy): ResurfacingStrategy {
  return strategy;
}
