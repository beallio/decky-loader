import { Focusable, Navigation } from '@decky/ui';
import { FunctionComponent, ReactNode, createElement, useMemo } from 'react';
import ReactMarkdown, { Options as ReactMarkdownOptions } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { UI_COLORS } from '../utils/uiStyles';

interface MarkdownProps extends ReactMarkdownOptions {
  onDismiss?: () => void;
  /** Fork: modal patch notes need a focus target on each block to scroll without links. */
  focusBlocks?: boolean;
}

interface NodeProps {
  node?: unknown;
  href?: unknown;
  children?: ReactNode;
}

const BLOCK_TAGS = ['p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'table'];

function containsLink(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  if ('tagName' in node && node.tagName === 'a') return true;
  const children = 'children' in node ? node.children : undefined;
  return Array.isArray(children) && children.some(containsLink);
}

function nodeHref(node: unknown): string | undefined {
  if (!node || typeof node !== 'object' || !('properties' in node)) return undefined;
  const properties = node.properties;
  if (!properties || typeof properties !== 'object' || !('href' in properties)) return undefined;
  return typeof properties.href === 'string' ? properties.href : undefined;
}

const Markdown: FunctionComponent<MarkdownProps> = ({ onDismiss, focusBlocks, ...options }) => {
  // New component types on each render would remount the notes and lose the controller focus.
  const components = useMemo(() => {
    const openLink = (href: string) => {
      onDismiss?.();
      Navigation.NavigateToExternalWeb(href);
    };

    const focusBlock = (tag: string) => (nodeProps: NodeProps) => {
      const content = createElement(tag, null, nodeProps.children);
      // A block with a link already has a focus target; nesting one would hide the link behind it.
      return containsLink(nodeProps.node) ? (
        content
      ) : (
        <Focusable onActivate={() => {}} onCancelButton={onDismiss}>
          {content}
        </Focusable>
      );
    };

    return {
      ...(focusBlocks ? Object.fromEntries(BLOCK_TAGS.map((tag) => [tag, focusBlock(tag)])) : {}),
      a: (nodeProps: NodeProps) => {
        const href = typeof nodeProps.href === 'string' ? nodeProps.href : nodeHref(nodeProps.node);
        return (
          <Focusable onActivate={() => href && openLink(href)} onCancelButton={onDismiss} style={{ display: 'inline' }}>
            <a
              href={href}
              onClick={(e) => e.preventDefault()}
              style={{ color: UI_COLORS.accentBlueHi, textDecoration: 'underline' }}
            >
              {nodeProps.children}
            </a>
          </Focusable>
        );
      },
    };
  }, [onDismiss, focusBlocks]);

  return <ReactMarkdown remarkPlugins={[remarkGfm]} components={components} {...options} />;
};

export default Markdown;
