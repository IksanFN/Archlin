import { cn } from '@archlin/ui/lib/utils';
import type { TreeNode } from '@archlin/platform/contracts';
import { CaretRightIcon, FileTextIcon, FolderSimpleIcon } from '@phosphor-icons/react/ssr';
import { useEffect, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { messages } from '~/i18n/id';
import { treeChildrenFn } from '~/server/functions/tree';

const ROOT_ROW = 'root';

// Arrow keys walk the rendered rows; selecting and expanding reuse the click handlers so the keyboard cannot drift from the pointer.
function onPickerKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]'));
  // A clicked chevron keeps focus inside its row, so the row is found from the event, not from the focused element.
  const origin = event.target instanceof Element ? event.target.closest<HTMLElement>('[role="treeitem"]') : null;
  const index = origin === null ? -1 : rows.indexOf(origin);
  const row = rows[index];
  if (row === undefined) return;
  const level = Number(row.getAttribute('aria-level'));
  const expanded = row.getAttribute('aria-expanded');
  let next: HTMLElement | undefined;
  if (event.key === 'ArrowDown') next = rows[index + 1];
  else if (event.key === 'ArrowUp') next = rows[index - 1];
  else if (event.key === 'Home') next = rows[0];
  else if (event.key === 'End') next = rows.at(-1);
  else if (event.key === 'Enter' || event.key === ' ') row.click();
  else if (event.key === 'ArrowRight') {
    const child = rows[index + 1];
    if (expanded === 'false') row.querySelector('button')?.click();
    // Until the children have loaded, the next row is a sibling.
    else if (expanded === 'true' && Number(child?.getAttribute('aria-level')) === level + 1) next = child;
  } else if (event.key === 'ArrowLeft') {
    if (expanded === 'true') row.querySelector('button')?.click();
    else next = rows.slice(0, index).reverse().find((candidate) => Number(candidate.getAttribute('aria-level')) === level - 1);
  } else return;
  event.preventDefault();
  next?.focus();
}

function PickerBranch({
  spaceId,
  parentId,
  level,
  blocked,
  selectedId,
  onSelect,
  expanded,
  toggle,
  activeId,
  onActivate,
  ancestorBlocked = false,
}: {
  spaceId: string;
  parentId: string | null;
  level: number;
  blocked: ReadonlySet<string>;
  selectedId: string | null;
  onSelect: (id: string | null, listingParentId: string | null) => void;
  expanded: ReadonlySet<string>;
  toggle: (id: string) => void;
  activeId: string;
  onActivate: (id: string) => void;
  ancestorBlocked?: boolean;
}) {
  const [nodes, setNodes] = useState<TreeNode[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    void treeChildrenFn({ data: { spaceId, parentId } }).then(
      (rows) => {
        if (!cancelled) setNodes(rows);
      },
      () => {
        if (!cancelled) setNodes([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [spaceId, parentId]);

  if (nodes === null) return null;

  return (
    <>
      {nodes.map((node) => {
        const disabled = ancestorBlocked || blocked.has(node.id);
        const open = expanded.has(node.id);
        return (
          <div key={node.id}>
            <div
              role="treeitem"
              aria-level={level}
              aria-selected={selectedId === node.id}
              aria-disabled={disabled || undefined}
              aria-expanded={node.hasChildren ? open : undefined}
              tabIndex={activeId === node.id ? 0 : -1}
              onFocus={() => onActivate(node.id)}
              className={cn(
                // A finger's chevron column is 44px and already reads as the first step, so the row drops its base inset.
                'flex h-[30px] items-center gap-1 rounded-sm pr-2 pl-[calc(22px+var(--indent))] text-small [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:pl-[var(--indent)]',
                selectedId === node.id && !disabled ? 'bg-selected text-fg' : 'text-fg-secondary',
                disabled && 'text-fg-disabled',
              )}
              // Rows start at level 2, under the space root.
              style={{ '--indent': `${14 * (level - 2)}px` } as CSSProperties}
              onClick={() => {
                if (!disabled) onSelect(node.id, parentId);
              }}
            >
              {node.hasChildren ? (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-hidden="true"
                  className="flex size-4 items-center justify-center [@media(pointer:coarse)]:size-11"
                  onClick={(event) => {
                    event.stopPropagation();
                    toggle(node.id);
                  }}
                >
                  <CaretRightIcon
                    aria-hidden="true"
                    size={12}
                    className={cn('transition-transform duration-200 ease-out motion-reduce:transition-none', open && 'rotate-90')}
                  />
                </button>
              ) : (
                <span className="w-4 [@media(pointer:coarse)]:w-11" />
              )}
              <span className="flex size-4 items-center justify-center">
                {node.icon ?? <FileTextIcon aria-hidden="true" size={14} />}
              </span>
              <span className="min-w-0 flex-1 truncate">{node.title === '' ? messages.tree.untitled : node.title}</span>
            </div>
            {open && node.hasChildren ? (
              <PickerBranch
                spaceId={spaceId}
                parentId={node.id}
                level={level + 1}
                blocked={blocked}
                selectedId={selectedId}
                onSelect={onSelect}
                expanded={expanded}
                toggle={toggle}
                activeId={activeId}
                onActivate={onActivate}
                ancestorBlocked={disabled}
              />
            ) : null}
          </div>
        );
      })}
    </>
  );
}

export interface PageTreePickerProps {
  spaceId: string;
  selectedId: string | null;
  // The second argument is the parent whose children list the selected row came from.
  onSelect(id: string | null, listingParentId: string | null): void;
  // A page being moved, which cannot become its own parent or a child of its descendants.
  excludeId?: string;
  label: string;
  rootLabel: string;
}

// Remount with a new key per space, so expanded branches never carry over to another tree.
export function PageTreePicker({ spaceId, selectedId, onSelect, excludeId, label, rootLabel }: PageTreePickerProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [activeId, setActiveId] = useState(ROOT_ROW);
  const blocked: ReadonlySet<string> = new Set(excludeId === undefined ? [] : [excludeId]);

  function toggle(id: string): void {
    setActiveId(id);
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div role="tree" aria-label={label} className="max-h-56 overflow-y-auto rounded-md border border-line-subtle p-1" onKeyDown={onPickerKeyDown}>
      <div
        role="treeitem"
        aria-level={1}
        aria-selected={selectedId === null}
        tabIndex={activeId === ROOT_ROW ? 0 : -1}
        onFocus={() => setActiveId(ROOT_ROW)}
        className={cn(
          'flex h-[30px] items-center gap-1 rounded-sm px-2 text-small [@media(pointer:coarse)]:h-11',
          selectedId === null ? 'bg-selected text-fg' : 'text-fg-secondary',
        )}
        onClick={() => onSelect(null, null)}
      >
        <FolderSimpleIcon aria-hidden="true" size={14} />
        {rootLabel}
      </div>
      {spaceId === '' ? null : (
        <PickerBranch
          spaceId={spaceId}
          parentId={null}
          level={2}
          blocked={blocked}
          selectedId={selectedId}
          onSelect={onSelect}
          expanded={expanded}
          toggle={toggle}
          activeId={activeId}
          onActivate={setActiveId}
        />
      )}
    </div>
  );
}
