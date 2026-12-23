/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */
import os from 'node:os';
import path from 'node:path';

import fs from 'fs-extra';

import { getConfig } from '../config';
import { createSourceProcessor } from '../transformation/source-file-processor';

import type { SourceProcessingResult } from '../transformation/source-file-processor';
import type {
  CachedRouteInfo,
  Logger,
  MarkdownOptions,
  SiteConfig,
  SourceOptions,
} from '../types';

export function createLogger(): jest.Mocked<Logger> {
  return {
    reportRouteError: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
    success: jest.fn(),
    report: jest.fn(),
  };
}

export function cachedRoute(
  routePath: string,
  overrides: Partial<CachedRouteInfo> = {}
): CachedRouteInfo {
  return {
    path: routePath,
    htmlPath:
      routePath === '/'
        ? 'index.html'
        : `${routePath.replace(/^\//, '')}/index.html`,
    contentType: 'docs',
    isUnlisted: false,
    contentSelectors: [],
    ...overrides,
  };
}

export interface PageOptions {
  /** `SITE/<file>` contents by relative path */
  readonly files?: Readonly<Record<string, string>>;
  /** Path of the page itself, default `docs/source.mdx` */
  readonly sourceFilePath?: string;
  readonly routePath?: string;
  readonly frontMatter?: Readonly<Record<string, unknown>>;
  readonly source?: SourceOptions;
  readonly markdown?: MarkdownOptions;
  readonly routes?: readonly CachedRouteInfo[];
  readonly siteConfig?: Partial<SiteConfig>;
  readonly siteUrl?: string;
}

export interface TestSite {
  readonly siteDir: string;
  readonly outDir: string;
  readonly logger: jest.Mocked<Logger>;
  write: (_file: string, _content: string) => Promise<void>;
  /** Process a page and return the raw result. */
  run: (
    _body: string,
    _options?: PageOptions
  ) => Promise<SourceProcessingResult>;
  /** Process a page that must succeed and return its Markdown. */
  render: (_body: string, _options?: PageOptions) => Promise<string>;
  remove: () => Promise<void>;
}

/** A temporary site directory with one page that is processed from source. */
export async function createTestSite(): Promise<TestSite> {
  const siteDir = await fs.mkdtemp(path.join(os.tmpdir(), 'llms-source-'));
  const outDir = path.join(siteDir, 'build');
  await fs.ensureDir(outDir);
  const logger = createLogger();

  const write = async (file: string, content: string): Promise<void> => {
    await fs.outputFile(path.join(siteDir, file), content);
  };

  const run: TestSite['run'] = async (body, options = {}) => {
    const sourceFilePath = options.sourceFilePath ?? 'docs/source.mdx';
    const frontMatter = options.frontMatter ?? { title: 'Source title' };
    await write(
      sourceFilePath,
      Object.keys(frontMatter).length > 0
        ? `---\n${JSON.stringify(frontMatter)}\n---\n\n${body}`
        : body
    );
    for (const [file, content] of Object.entries(options.files ?? {})) {
      await write(file, content);
    }

    const route = cachedRoute(options.routePath ?? '/docs/source', {
      sourceFilePath,
    });
    const routes = [route, ...(options.routes ?? [])];
    return createSourceProcessor({
      config: getConfig({
        markdown: {
          contentSource: 'source',
          source: options.source,
          ...options.markdown,
        },
      }),
      siteConfig: { baseUrl: '/', ...options.siteConfig },
      siteDir,
      outDir,
      siteUrl: options.siteUrl ?? 'https://example.com/',
      logger,
      routeLookup: new Map(routes.map((item) => [item.path, item])),
      sourceLookup: new Map(
        routes.flatMap((item) =>
          item.sourceFilePath
            ? [[path.join(siteDir, item.sourceFilePath), item]]
            : []
        )
      ),
    }).process(route);
  };

  return {
    siteDir,
    outDir,
    logger,
    write,
    run,
    render: async (body, options) => {
      const result = await run(body, options);
      if (result.kind !== 'source') {
        throw new Error(
          `Expected source output, got ${JSON.stringify(result)}`
        );
      }
      return fs.readFile(
        path.join(outDir, result.doc.markdownFile ?? ''),
        'utf8'
      );
    },
    remove: () => fs.remove(siteDir),
  };
}
