/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import path from 'path';

import {
  admonitionTitleToDirectiveLabel,
  escapeMarkdownHeadingIds,
  unwrapMdxCodeBlocks,
} from '@docusaurus/utils';
import remarkComment from '@slorber/remark-comment';
import { directiveFromMarkdown } from 'mdast-util-directive';
import { directive } from 'micromark-extension-directive';
import remarkGfm from 'remark-gfm';
import remarkMdx from 'remark-mdx';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

import { defaultPluginRegistry } from '../plugins/plugin-registry';

import type {
  Logger,
  MdastRoot,
  PluginInput,
  SiteMarkdownConfig,
} from '../../types';
import type { Processor } from 'unified';

export type SourceFormat = 'mdx' | 'md';

/** Docusaurus's default admonition keywords. */
export const DEFAULT_ADMONITION_KEYWORDS = [
  'secondary',
  'info',
  'success',
  'danger',
  'note',
  'tip',
  'warning',
  'important',
  'caution',
] as const;

const MD_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.mdown',
  '.mkdn',
  '.mkd',
  '.mdwn',
  '.mkdown',
  '.ron',
]);

/** Pick a file's format with the precedence of Docusaurus's MDX loader. */
export function getSourceFormat(
  filePath: string,
  frontMatter: Readonly<Record<string, unknown>>,
  configFormat: 'mdx' | 'md' | 'detect' = 'mdx'
): SourceFormat {
  const mdx = frontMatter.mdx as { format?: unknown } | undefined;
  const format = mdx?.format ?? configFormat;
  if (format === 'md' || format === 'mdx') {
    return format;
  }
  return MD_EXTENSIONS.has(path.extname(filePath)) ? 'md' : 'mdx';
}

/** The string transforms Docusaurus applies before MDX sees a file. */
export function preprocessSource(
  content: string,
  filePath: string,
  config: SiteMarkdownConfig | undefined,
  admonitionKeywords: readonly string[]
): string {
  let result = config?.preprocessor
    ? config.preprocessor({ filePath, fileContent: content })
    : content;
  result = unwrapMdxCodeBlocks(result);
  if (config?.mdx1Compat?.headingIds !== false) {
    result = escapeMarkdownHeadingIds(result);
  }
  if (config?.mdx1Compat?.admonitions !== false) {
    result = admonitionTitleToDirectiveLabel(result, [...admonitionKeywords]);
  }
  return result;
}

type ExtensionData = Record<string, unknown[] | undefined>;

/**
 * Parse `:::name` containers only. Docusaurus also enables `:name` and
 * `::name` and then turns unused ones back into text, which loses labels and
 * attributes; leaving them unparsed keeps text such as `sip:user` verbatim.
 */
function remarkContainerDirective(this: Processor): void {
  const data = this.data() as ExtensionData;
  const constructs = directive().flow?.[58];
  const container = Array.isArray(constructs) ? constructs[0] : constructs;
  if (!container) {
    throw new Error('micromark-extension-directive has no container construct');
  }
  (data.micromarkExtensions ??= []).push({ flow: { 58: container } });
  (data.fromMarkdownExtensions ??= []).push(directiveFromMarkdown());
}

export interface SourceParser {
  parse: (_content: string, _format: SourceFormat) => MdastRoot;
  /** Run the user's source plugins on a parsed tree. */
  run: (
    _tree: MdastRoot,
    _format: SourceFormat,
    _filePath?: string
  ) => Promise<MdastRoot>;
  /** Serializer extensions registered by the user's source plugins. */
  toMarkdownExtensions: readonly unknown[];
}

/** Build the parsers for a site: one per format, shared by every page. */
export function createSourceParser(options: {
  readonly remarkPlugins: readonly PluginInput[];
  readonly htmlComments: boolean;
  readonly logger?: Logger;
}): SourceParser {
  const extensionsOf = (processor: Processor): unknown[] =>
    (processor.data() as ExtensionData).toMarkdownExtensions ?? [];
  const extensionsByFormat = new Map<SourceFormat, unknown[]>();

  const create = (format: SourceFormat): Processor => {
    const processor = unified().use(remarkParse) as unknown as Processor;
    if (format === 'mdx') {
      processor.use(remarkMdx);
      if (options.htmlComments) {
        processor.use(remarkComment);
      }
    }
    processor.use(remarkContainerDirective).use(remarkGfm);
    // Freezing a clone first tells built-in extensions from the user's.
    const builtin = extensionsOf(processor().freeze() as Processor).length;
    defaultPluginRegistry.applyPluginArray(
      processor,
      options.logger,
      options.remarkPlugins
    );
    processor.freeze();
    extensionsByFormat.set(format, extensionsOf(processor).slice(builtin));
    return processor;
  };

  const processors: Record<SourceFormat, Processor> = {
    mdx: create('mdx'),
    md: create('md'),
  };

  return {
    parse: (content, format) =>
      processors[format].parse(content) as unknown as MdastRoot,
    run: async (tree, format, filePath) =>
      options.remarkPlugins.length > 0
        ? ((await processors[format].run(tree as never, {
            path: filePath,
          })) as unknown as MdastRoot)
        : tree,
    toMarkdownExtensions: extensionsByFormat.get('mdx') ?? [],
  };
}
