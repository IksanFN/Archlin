import { Link } from '@tanstack/react-router';
import type { Icon } from '@phosphor-icons/react';
import { use } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/tooltip';
import { cn } from '../lib/utils';
import { ShellContext } from './sidebar';

interface NavItemProps {
  to: string;
  icon: Icon;
  label: string;
  meta?: string;
  // Amber marks a count that is waiting for the owner.
  metaTone?: 'default' | 'attention';
  // Read aloud instead of the bare meta, which means nothing without its column.
  metaLabel?: string;
  selected: boolean;
}

interface NavActionProps {
  icon: Icon;
  label: string;
  meta?: string;
  onSelect: () => void;
  selected?: boolean;
}

function navRowClass(rail: boolean, selected: boolean): string {
  return cn(
    'group/nav flex h-11 w-full items-center rounded-md text-left text-ui transition-colors duration-[120ms] ease-out hover:bg-overlay',
    rail ? 'justify-center' : 'gap-3 pr-3 pl-[14px]',
    selected ? 'bg-selected font-medium text-fg' : 'text-fg-secondary',
  );
}

// Rows stay 44px tall (MOCKUPS rule 4) so they are comfortable touch targets in the mobile drawer too.
function NavItem({ to, icon: NavIcon, label, meta, metaTone = 'default', metaLabel, selected }: NavItemProps) {
  const { variant } = use(ShellContext);
  const rail = variant === 'rail';

  const link = (
    <Link to={to} aria-current={selected ? 'page' : undefined} className={navRowClass(rail, selected)}>
      <NavIcon aria-hidden="true" size={18} className={selected ? 'text-fg' : 'text-fg-muted'} />
      <span className={rail ? 'sr-only' : 'min-w-0 flex-1 truncate'}>{label}</span>
      {meta === undefined || rail ? null : (
        <span
          aria-hidden={metaLabel === undefined ? undefined : true}
          data-tone={metaTone}
          className={cn(
            'font-mono text-micro transition-colors duration-[120ms]',
            metaTone === 'attention'
              ? 'text-attention'
              : selected
                ? 'text-fg-secondary'
                : 'text-fg-muted group-hover/nav:text-fg-secondary',
          )}
        >
          {meta}
        </span>
      )}
      {metaLabel === undefined ? null : <span className="sr-only">{metaLabel}</span>}
    </Link>
  );

  if (!rail) return link;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

function NavAction({ icon: NavIcon, label, meta, onSelect, selected = false }: NavActionProps) {
  const { variant } = use(ShellContext);
  const rail = variant === 'rail';

  const button = (
    <button type="button" data-nav-action="" className={navRowClass(rail, selected)} onClick={onSelect}>
      <NavIcon aria-hidden="true" size={18} className={selected ? 'text-fg' : 'text-fg-muted'} />
      <span className={rail ? 'sr-only' : 'min-w-0 flex-1 truncate'}>{label}</span>
      {meta === undefined || rail ? null : (
        <span
          aria-hidden="true"
          className={cn(
            'font-mono text-micro transition-colors duration-[120ms]',
            selected ? 'text-fg-secondary' : 'text-fg-muted group-hover/nav:text-fg-secondary',
          )}
        >
          {meta}
        </span>
      )}
    </button>
  );

  if (!rail) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

export { NavAction, NavItem };
