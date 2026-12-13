// A biography with its paragraphs, line breaks and simple marks (ADR 0097), rendered on the server
// from parseBio. Every piece is a plain string React escapes; no HTML from the biography is used.
// The biography sits under the page's "About" h2, so its ## and ### headings are h3 and h4.

import { Fragment } from 'react';
import { parseBio, type BioBlock, type BioInline } from '@/lib/bio-format';
import { cx } from '@/lib/cx';

function Inlines({ content }: { content: BioInline[] }) {
  return (
    <>
      {content.map((part, i) => {
        if (part.kind === 'strong') {
          return (
            <strong key={i} className="font-semibold text-fg">
              <Inlines content={part.content} />
            </strong>
          );
        }
        if (part.kind === 'em') {
          return (
            <em key={i}>
              <Inlines content={part.content} />
            </em>
          );
        }
        if (part.kind === 'link') {
          // Someone else's address: no referrer, and search engines are told not to follow it.
          return (
            <a key={i} href={part.href} className="link [overflow-wrap:anywhere]" rel="nofollow ugc noopener noreferrer">
              {part.text}
            </a>
          );
        }
        return <Fragment key={i}>{part.text}</Fragment>;
      })}
    </>
  );
}

function BlockView({ block }: { block: BioBlock }) {
  switch (block.kind) {
    case 'heading':
      return block.level === 2 ? (
        <h3 className="mt-2 font-display text-xl text-fg [overflow-wrap:anywhere]">
          <Inlines content={block.content} />
        </h3>
      ) : (
        <h4 className="mt-1 font-semibold text-fg [overflow-wrap:anywhere]">
          <Inlines content={block.content} />
        </h4>
      );
    case 'list': {
      const List = block.ordered ? 'ol' : 'ul';
      return (
        <List className={cx('grid gap-1 pl-6 marker:text-fg-subtle', block.ordered ? 'list-decimal' : 'list-disc')}>
          {block.items.map((item, i) => (
            <li key={i}>
              <Inlines content={item} />
            </li>
          ))}
        </List>
      );
    }
    default:
      return (
        <p>
          {block.lines.map((line, i) => (
            <Fragment key={i}>
              {i > 0 ? <br /> : null}
              <Inlines content={line} />
            </Fragment>
          ))}
        </p>
      );
  }
}

export function BioText({ bio, className }: { bio: string; className?: string }) {
  return (
    <div className={cx('grid max-w-[62ch] gap-3 text-base text-fg-muted [overflow-wrap:anywhere]', className)} data-testid="bio-text">
      {parseBio(bio).map((block, i) => (
        <BlockView key={i} block={block} />
      ))}
    </div>
  );
}
