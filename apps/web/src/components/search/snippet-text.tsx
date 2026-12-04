import type { SnippetPart } from '@archlin/platform/contracts';
import { Fragment } from 'react';
import { leadToFirstMark } from '~/lib/snippet-lead';

interface SnippetTextProps {
  parts: readonly SnippetPart[];
  className?: string;
}

export function SnippetText({ parts, className }: SnippetTextProps) {
  return (
    <span className={className}>
      {leadToFirstMark(parts).map((part, index) =>
        part.mark ? (
          <mark key={index} className="rounded-xs bg-inverse px-0.5 text-inverse-fg">
            {part.text}
          </mark>
        ) : (
          <Fragment key={index}>{part.text}</Fragment>
        ),
      )}
    </span>
  );
}
