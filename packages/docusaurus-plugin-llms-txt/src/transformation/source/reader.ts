/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { DEFAULT_PARSE_FRONT_MATTER } from '@docusaurus/utils';
import fs from 'fs-extra';
import { unified } from 'unified';

import { authoredTree } from './authored-tree.js';
import { cloneNode } from './phrasing.js';
import { markdownForAgents } from '../../llms-tags.js';
import { defaultPluginRegistry } from '../plugins/plugin-registry.js';

import type { ToMarkdownData } from './jsx.js';
import type { MdxCompiler } from './mdx-compiler.js';
import type { SiteCompilers } from './site-compilers.js';
import type { Logger, MdastRoot, PluginInput } from '../../types/index.js';
import type { MarkdownConfig } from '@docusaurus/types';

export interface ParsedMdx {
  /** The page as it was written, after the site's and the user's plugins. */
  readonly tree: MdastRoot;
  /** The text that the positions of the tree refer to. */
  readonly text: string;
  readonly contentTitle: string | undefined;
}

export interface SourceFile extends ParsedMdx {
  readonly frontMatter: Record<string, unknown>;
  /** The file without its front matter. */
  readonly content: string;
}

export interface SourceReader {
  readonly readFile: (
    _filePath: string,
    _compiler: MdxCompiler
  ) => Promise<SourceFile>;
  /** Read a file that several pages import. */
  readonly readPartial: (_filePath: string) => Promise<SourceFile>;
  /** Parse text that a hook wrote for the given file. */
  readonly parse: (
    _markdown: string,
    _format: 'md' | 'mdx',
    _filePath: string,
    _compiler: MdxCompiler
  ) => Promise<ParsedMdx>;
  /** How to write the syntax of all plugins. */
  readonly toMarkdownExtensions: readonly unknown[];
}

/** Reads Markdown for the exports: the site's pipeline, then the user's. */
export function createSourceReader(options: {
  readonly compilers: SiteCompilers;
  readonly markdownConfig: MarkdownConfig;
  readonly mdxRemarkPlugins: readonly PluginInput[];
  readonly logger: Logger;
}): SourceReader {
  const { compilers } = options;
  const { parseFrontMatter } = markdownForAgents(options.markdownConfig);
  const processor = unified();
  defaultPluginRegistry.applyPluginArray(
    processor,
    options.logger,
    options.mdxRemarkPlugins
  );
  processor.freeze();
  const toMarkdownExtensions = [
    ...compilers.toMarkdownExtensions,
    ...((processor.data() as ToMarkdownData).toMarkdownExtensions ?? []),
  ];

  const compile = async (
    file: Parameters<MdxCompiler['compile']>[0],
    compiler: MdxCompiler
  ): Promise<ParsedMdx> => {
    const compiled = await compiler.compile(file);
    const tree = await processor.run(
      authoredTree(compiled, toMarkdownExtensions) as never,
      { path: file.filePath, value: compiled.text }
    );
    return { ...compiled, tree: tree as unknown as MdastRoot };
  };

  const readFile: SourceReader['readFile'] = async (filePath, compiler) => {
    const fileContent = await fs.readFile(filePath, 'utf8');
    const { frontMatter, content } = await parseFrontMatter({
      filePath,
      fileContent,
      defaultParseFrontMatter: DEFAULT_PARSE_FRONT_MATTER,
    });
    const parsed = await compile(
      { filePath, content: fileContent, frontMatter },
      compiler
    );
    return { ...parsed, frontMatter, content };
  };
  const partials = new Map<string, Promise<SourceFile>>();

  return {
    toMarkdownExtensions,
    readFile,
    readPartial: async (filePath) => {
      const reading =
        partials.get(filePath) ??
        readFile(filePath, compilers.forFile(filePath));
      partials.set(filePath, reading);
      const file = await reading;
      return { ...file, tree: cloneNode(file.tree) };
    },
    parse: (markdown, format, filePath, compiler) =>
      compile(
        {
          filePath,
          // A line `---` at the start would open front matter.
          content: markdown.replace(/^(?=---)/, '\n'),
          frontMatter: { mdx: { format } },
          isSnippet: true,
        },
        compiler
      ),
  };
}
