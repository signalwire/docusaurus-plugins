/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */
import os from 'node:os';
import path from 'node:path';

import { DEFAULT_PARSE_FRONT_MATTER } from '@docusaurus/utils';
import fs from 'fs-extra';

import { getConfig } from '../config';
import { createPageExporter } from '../transformation/page-exporter';

import type {
  CachedRouteInfo,
  DocInfo,
  Logger,
  MarkdownOptions,
  SiteBuild,
  SiteConfig,
} from '../types';
import type {
  LoadedPlugin,
  MarkdownConfig,
  PluginRouteConfig,
} from '@docusaurus/types';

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

/** What Docusaurus passes when a site sets nothing. */
export function siteConfig(
  overrides: Partial<Omit<SiteConfig, 'markdown'>> & {
    readonly markdown?: Partial<MarkdownConfig>;
  } = {}
): SiteConfig {
  return {
    title: 'Site',
    url: 'https://example.com',
    baseUrl: '/',
    trailingSlash: undefined,
    staticDirectories: ['static'],
    ...overrides,
    markdown: {
      format: 'mdx',
      mermaid: false,
      emoji: true,
      mdx1Compat: { comments: true, admonitions: true, headingIds: true },
      anchors: { maintainCase: false },
      hooks: {
        onBrokenMarkdownLinks: 'warn',
        onBrokenMarkdownImages: 'throw',
      },
      parseFrontMatter: DEFAULT_PARSE_FRONT_MATTER,
      remarkRehypeOptions: undefined,
      ...overrides.markdown,
    },
  };
}

/** A route and a content plugin as they are after Docusaurus's build. */
export const pluginRoute = (
  route: Pick<CachedRouteInfo, 'path' | 'sourceFilePath'>,
  name = 'docusaurus-plugin-content-docs'
): PluginRouteConfig => ({
  path: route.path,
  component: 'x',
  exact: true,
  plugin: { name, id: 'default' },
  ...(route.sourceFilePath && {
    metadata: { sourceFilePath: route.sourceFilePath },
  }),
});

export const contentPlugin = (
  name: string,
  contentPath: string,
  options: Record<string, unknown> = {},
  content: unknown = undefined
): LoadedPlugin =>
  ({
    name,
    content,
    options: { id: 'default', path: contentPath, ...options },
  }) as unknown as LoadedPlugin;

export interface PageOptions {
  /** `SITE/<file>` contents by relative path */
  readonly files?: Readonly<Record<string, string>>;
  /** Path of the page itself, default `docs/source.mdx` */
  readonly sourceFilePath?: string;
  readonly routePath?: string;
  readonly frontMatter?: Readonly<Record<string, unknown>>;
  readonly markdown?: MarkdownOptions;
  readonly routes?: readonly CachedRouteInfo[];
  readonly siteConfig?: Parameters<typeof siteConfig>[0];
  /** Options of the site's docs plugin */
  readonly docs?: Readonly<Record<string, unknown>>;
}

export interface TestSite {
  readonly siteDir: string;
  readonly outDir: string;
  readonly logger: jest.Mocked<Logger>;
  write: (_file: string, _content: string) => Promise<void>;
  /** Export a page. */
  run: (_body: string, _options?: PageOptions) => Promise<DocInfo>;
  /** Export a page and return its Markdown. */
  render: (_body: string, _options?: PageOptions) => Promise<string>;
  /** Export a route without a Markdown source. */
  exportRoute: (
    _route: CachedRouteInfo,
    _markdown?: MarkdownOptions
  ) => Promise<DocInfo>;
  remove: () => Promise<void>;
}

/** A temporary site directory with one page that is exported. */
export async function createTestSite(): Promise<TestSite> {
  const siteDir = await fs.mkdtemp(path.join(os.tmpdir(), 'llms-source-'));
  const outDir = path.join(siteDir, 'build');
  await fs.ensureDir(outDir);
  const logger = createLogger();
  logger.report.mockImplementation((severity, message) => {
    if (severity === 'throw') {
      throw new Error(message);
    }
  });

  const write = async (file: string, content: string): Promise<void> => {
    await fs.outputFile(path.join(siteDir, file), content);
  };

  const exportWith = async (
    route: CachedRouteInfo,
    routes: readonly CachedRouteInfo[],
    options: PageOptions,
    build: SiteBuild | undefined
  ): Promise<DocInfo> => {
    const exporter = await createPageExporter({
      config: getConfig({ markdown: options.markdown ?? {} }),
      siteConfig: siteConfig(options.siteConfig),
      build,
      siteDir,
      outDir,
      logger,
      routeLookup: new Map(routes.map((item) => [item.path, item])),
    });
    const doc = await exporter.exportPage(route);
    exporter.reportUnhandled();
    return doc;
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
    return exportWith(route, routes, options, {
      plugins: [
        contentPlugin('docusaurus-plugin-content-docs', 'docs', options.docs),
      ],
      routes: routes.map((item) => pluginRoute(item)),
      localizationDir: path.join(siteDir, 'i18n/en'),
    });
  };

  return {
    siteDir,
    outDir,
    logger,
    write,
    run,
    render: async (body, options) => {
      const { markdownFile = '' } = await run(body, options);
      return fs.readFile(path.join(outDir, markdownFile), 'utf8');
    },
    exportRoute: (route, markdown) =>
      exportWith(route, [route], { markdown }, undefined),
    remove: () => fs.remove(siteDir),
  };
}
