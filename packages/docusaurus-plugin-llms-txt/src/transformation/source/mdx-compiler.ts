/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { AsyncLocalStorage } from 'async_hooks';

import docusaurusLoader, { createMDXLoaderItem } from '@docusaurus/mdx-loader';

import { defaultExport } from '../../utils/default-export.js';

import type { MdastRoot } from '../../types/index.js';
import type { MarkdownConfig } from '@docusaurus/types';
import type { Processor } from 'unified';

const mdxLoader =
  defaultExport<(typeof import('@docusaurus/mdx-loader'))['default']>(
    docusaurusLoader
  );

type LoaderOptions = Parameters<typeof createMDXLoaderItem>[0];

/** What a content plugin passes to the MDX loader for its pages. */
export type MdxCompilerOptions = Pick<
  LoaderOptions,
  | 'admonitions'
  | 'beforeDefaultRemarkPlugins'
  | 'remarkPlugins'
  | 'resolveMarkdownLink'
  | 'siteDir'
  | 'staticDirs'
> & { readonly markdownConfig: MarkdownConfig };

export interface MdxFile {
  /** Decides what relative links and the format mean. */
  readonly filePath: string;
  /** The whole file, with its front matter. */
  readonly content: string;
  readonly frontMatter: Record<string, unknown>;
  /** Text of a hook, which the site's `preprocessor` does not expect. */
  readonly isSnippet?: boolean;
}

export interface CompiledMdx {
  /** The Markdown tree after every remark plugin of the site. */
  readonly tree: MdastRoot;
  /** The text that the positions of the tree refer to. */
  readonly text: string;
  /** Text of the H1 that Docusaurus takes as the page's title. */
  readonly contentTitle: string | undefined;
}

export interface MdxCompiler {
  readonly compile: (_file: MdxFile) => Promise<CompiledMdx>;
  /** How to write the syntax that the site's remark plugins add. */
  readonly toMarkdownExtensions: readonly unknown[];
}

/**
 * Compile Markdown and MDX with the loader that builds the site's pages, and
 * keep the Markdown tree it makes on the way. This is the only module that
 * touches `@docusaurus/mdx-loader`, which exports the loader for content
 * plugins but does not document it.
 */
export async function createMdxCompiler(
  options: MdxCompilerOptions
): Promise<MdxCompiler> {
  const { markdownConfig } = options;
  const calls = new AsyncLocalStorage<{
    readonly file: MdxFile;
    compiled?: CompiledMdx;
  }>();

  const toMarkdownExtensions = new Set<unknown>();
  const extensionsOf = (processor: Processor): unknown[] =>
    (processor.data() as { toMarkdownExtensions?: unknown[] })
      .toMarkdownExtensions ?? [];
  /** Take note of the serializer extensions that the plugins register. */
  const noted = (
    plugins: LoaderOptions['remarkPlugins'] = []
  ): NonNullable<LoaderOptions['remarkPlugins']> => {
    let known = 0;
    return [
      function start(this: Processor): void {
        known = extensionsOf(this).length;
      },
      ...plugins,
      function end(this: Processor): void {
        extensionsOf(this)
          .slice(known)
          .forEach((extension) => toMarkdownExtensions.add(extension));
      },
    ];
  };

  type Transformer = (_tree: MdastRoot, _file: LoaderFile) => MdastRoot;
  interface LoaderFile {
    readonly value: unknown;
    readonly data: { contentTitle?: string };
  }
  const capture = (): Transformer => (tree, file) => {
    const call = calls.getStore();
    if (call) {
      call.compiled = {
        tree,
        text: String(file.value),
        contentTitle: file.data.contentTitle,
      };
    }
    // Nothing is left to turn into HTML and JavaScript.
    return { type: 'root', children: [] };
  };

  const { options: loaderOptions } = (await createMDXLoaderItem({
    ...options,
    beforeDefaultRemarkPlugins: noted(options.beforeDefaultRemarkPlugins),
    remarkPlugins: [...noted(options.remarkPlugins), capture as never],
    markdownConfig: {
      ...markdownConfig,
      preprocessor: (args) =>
        calls.getStore()?.file.isSnippet || !markdownConfig.preprocessor
          ? args.fileContent
          : markdownConfig.preprocessor(args),
      parseFrontMatter: ({ fileContent }) =>
        Promise.resolve({
          frontMatter: calls.getStore()?.file.frontMatter ?? {},
          content: fileContent,
        }),
      // The build of the site has reported these already.
      hooks: Object.fromEntries(
        Object.entries(markdownConfig.hooks).map(([name, hook]) => [
          name,
          typeof hook === 'string' ? 'ignore' : hook,
        ])
      ) as unknown as MarkdownConfig['hooks'],
    },
  })) as { options: unknown };

  const compile: MdxCompiler['compile'] = async (file) => {
    const call: { file: MdxFile; compiled?: CompiledMdx } = { file };
    await calls.run(
      call,
      () =>
        new Promise<void>((resolve, reject) => {
          void mdxLoader.call(
            {
              resource: file.filePath,
              resourcePath: file.filePath,
              getOptions: () => loaderOptions,
              async: () => (error: Error | null) =>
                error ? reject(error) : resolve(),
              _compiler: { name: 'client' },
            } as never,
            file.content
          );
        })
    );
    if (!call.compiled) {
      throw new Error(`the MDX loader gave no tree for ${file.filePath}`);
    }
    return call.compiled;
  };

  // The first use sets the plugins up. They may not expect an empty page, which
  // does not matter here.
  await compile({
    filePath: `${options.siteDir}/index.mdx`,
    content: '',
    frontMatter: {},
  }).catch(() => undefined);
  return { compile, toMarkdownExtensions: [...toMarkdownExtensions] };
}
