/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import path from 'path';

import { PLUGIN_NAME } from '../constants';
import { parseTaggedFile } from './site-files';

import type { HideMode, VisibilitySettings } from './hide';
import type { VisibilityLoaderOptions } from './loader';
import type { MarkdownImporters } from './site-files';

const MARKDOWN_FILE = /\.mdx?$/i;

/** Raise this when tagged files are built differently than before. */
const OUTPUT_VERSION = 1;

/** The parts of the webpack and Rspack compiler used here. */
interface Module {
  readonly resource?: string;
}
interface Compilation {
  readonly hooks: {
    readonly finishModules: {
      tap: (_name: string, _callback: (_: Iterable<Module>) => void) => void;
    };
  };
  readonly moduleGraph: {
    getIncomingConnections: (
      _module: Module
    ) => Iterable<{ readonly originModule: Module | null }>;
  };
}
interface Compiler {
  readonly hooks: {
    readonly thisCompilation: {
      tap: (_name: string, _callback: (_: Compilation) => void) => void;
    };
  };
}

/**
 * Fills the importers from the module graph, which is complete also when the
 * bundler took modules from its cache.
 */
class ImporterCollector {
  private readonly importers: MarkdownImporters;
  private readonly generatedFilesDir: string;

  constructor(importers: MarkdownImporters, generatedFilesDir: string) {
    this.importers = importers;
    this.generatedFilesDir = generatedFilesDir;
  }

  apply(compiler: Compiler): void {
    compiler.hooks.thisCompilation.tap(PLUGIN_NAME, (compilation) => {
      compilation.hooks.finishModules.tap(PLUGIN_NAME, (modules) => {
        for (const module of modules) {
          const file = this.fileOf(module);
          if (file && MARKDOWN_FILE.test(file)) {
            this.collect(module, file, compilation, new Set());
          }
        }
      });
    });
  }

  /** The source file of a module, without `?truncated=true` and the like. */
  private fileOf(module: Module | null): string | undefined {
    const file = module?.resource?.replace(/[?#].*$/s, '');
    return file &&
      !file.startsWith(this.generatedFilesDir + path.sep) &&
      !file.includes(`${path.sep}node_modules${path.sep}`)
      ? path.normalize(file)
      : undefined;
  }

  private collect(
    module: Module,
    file: string,
    compilation: Compilation,
    seen: Set<Module>
  ): void {
    if (seen.has(module)) {
      return;
    }
    seen.add(module);
    const importers = this.importers.get(file) ?? new Set();
    this.importers.set(file, importers);
    for (const {
      originModule,
    } of compilation.moduleGraph.getIncomingConnections(module)) {
      const importer = this.fileOf(originModule);
      if (originModule && importer && importer !== file) {
        importers.add(importer);
        this.collect(originModule, importer, compilation, seen);
      }
    }
  }
}

/**
 * Bundler configuration that applies the tags to every Markdown file, before
 * any other loader reads it.
 */
export function visibilityWebpackConfig(options: {
  /** Configuration this gets merged into. */
  readonly config: {
    readonly experiments?: { readonly cache?: unknown };
  };
  /** Path of the loader file. */
  readonly loader: string;
  readonly settings: VisibilitySettings;
  /** Whether Markdown can be generated from the HTML of Markdown pages. */
  readonly readsHtml: boolean;
  readonly generatedFilesDir: string;
  readonly importers: MarkdownImporters;
}): Record<string, unknown> {
  const applyTags = (mode: HideMode): Record<string, unknown> => {
    // Bundlers tell loaders with options apart by this. Rspack reads it from
    // the item, webpack from the options.
    const ident = `${PLUGIN_NAME}-visibility-${OUTPUT_VERSION}-${mode}`;
    return {
      enforce: 'pre',
      use: [
        {
          loader: options.loader,
          ident,
          options: {
            ident,
            apply: async (filePath, text) =>
              (await parseTaggedFile(filePath, text, options.settings))?.hide(
                mode
              ) ?? text,
          } satisfies VisibilityLoaderOptions & { ident: string },
        },
      ],
    };
  };
  // Rspack takes modules from its persistent cache whatever loaders they had,
  // so files built before this plugin was added would keep their tags.
  const cache = options.config.experiments?.cache as
    { readonly version?: unknown } | undefined;
  const cacheVersion = [
    cache?.version,
    PLUGIN_NAME,
    OUTPUT_VERSION,
    options.readsHtml,
  ].join('-');
  return {
    ...(cache?.version !== undefined && {
      experiments: { cache: { version: cacheVersion } },
    }),
    module: {
      rules: [
        {
          // Docusaurus takes a rule with a plain pattern for Markdown for one
          // of a content plugin, and asks for its directories. Not for a list.
          test: [MARKDOWN_FILE],
          oneOf: options.readsHtml
            ? [applyTags('marker')]
            : [
                // Lists of blog posts have no Markdown file of their own, so
                // their Markdown always comes from HTML.
                { resourceQuery: /[?&]truncated=/, ...applyTags('marker') },
                applyTags('comment'),
              ],
        },
      ],
    },
    plugins: [
      new ImporterCollector(options.importers, options.generatedFilesDir),
    ],
  };
}
