/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */
import path from 'node:path';

import fs from 'fs-extra';

import { CacheManager } from '../cache/cache';
import { getConfig } from '../config';
import { addTranslatedSources } from '../discovery/translated-sources';
import { orchestrateProcessing } from '../orchestrator';
import { createTestSite } from './source-test-site';

import type { TestSite } from './source-test-site';
import type { CacheSchema, PluginOptions, ProcessingResult } from '../types';
import type { LoadedPlugin, RouteConfig } from '@docusaurus/types';

const html = (title: string, text: string): string =>
  `<html><head><title>${title}</title><meta name="description" content="${title} description"></head><body><article class="markdown"><h1>${title}</h1><p>${text}</p></article></body></html>`;

interface Page {
  readonly plugin: string;
  readonly source?: string;
  readonly content?: string;
}

const PAGES: Readonly<Record<string, Page>> = {
  '/docs/intro': {
    plugin: 'docusaurus-plugin-content-docs',
    source: 'docs/intro.mdx',
    content:
      'import Part from "./_part.mdx";\n\nFrom source. [Other](./other.mdx)\n\n<Part />\n',
  },
  '/docs/other': {
    plugin: 'docusaurus-plugin-content-docs',
    source: 'docs/other.mdx',
    content: 'Other source.\n\n<Widget />\n',
  },
  '/docs/1.0/intro': {
    plugin: 'docusaurus-plugin-content-docs',
    source: 'versioned_docs/version-1.0/intro.mdx',
    content: 'Version one.\n',
  },
  '/docs/tags': { plugin: 'docusaurus-plugin-content-docs' },
  '/blog/post': {
    plugin: 'docusaurus-plugin-content-blog',
    source: 'blog/2024-01-01-post.md',
    content: 'Post source.\n',
  },
  '/blog': { plugin: 'docusaurus-plugin-content-blog' },
  '/about': {
    plugin: 'docusaurus-plugin-content-pages',
    source: 'src/pages/about.md',
    content: '# About\n\nAbout source.\n',
  },
  '/app': {
    plugin: 'docusaurus-plugin-content-pages',
    source: 'src/pages/app.tsx',
    content: 'export default () => null;\n',
  },
};

describe('source processing of a whole site', () => {
  let site: TestSite;

  beforeEach(async () => {
    site = await createTestSite();
    await site.write('docs/_part.mdx', 'Partial one.\n');
    await Promise.all(
      Object.entries(PAGES).map(async ([route, page]) => {
        await site.write(
          `build${route}/index.html`,
          html(route.slice(1), 'From HTML.')
        );
        if (page.source && page.content) {
          await site.write(page.source, page.content);
        }
      })
    );
  });
  afterEach(() => site.remove());

  async function build(
    markdown: PluginOptions['markdown'],
    options: {
      llmsTxt?: PluginOptions['llmsTxt'];
      without?: string;
      pages?: typeof PAGES;
      plugins?: readonly LoadedPlugin[];
    } = {}
  ): Promise<ProcessingResult> {
    const config = getConfig({
      markdown: { includeBlog: true, includePages: true, ...markdown },
      llmsTxt: options.llmsTxt ?? {},
    });
    const routes = Object.entries(options.pages ?? PAGES)
      .filter(([route]) => route !== options.without)
      .map(
        ([route, page]) =>
          ({
            path: route,
            component: 'x',
            exact: true,
            plugin: { name: page.plugin, id: 'default' },
            ...(page.source
              ? { metadata: { sourceFilePath: page.source } }
              : {}),
          }) as RouteConfig
      );
    const siteConfig = { url: 'https://example.com', baseUrl: '/' };
    const generatedFilesDir = path.join(site.siteDir, '.docusaurus');
    const cachedRoutes = addTranslatedSources(
      new CacheManager(
        site.siteDir,
        generatedFilesDir,
        config,
        site.logger,
        site.outDir,
        siteConfig
      ).createCachedRouteInfo(routes),
      options.plugins ?? [],
      site.siteDir,
      path.join(site.siteDir, 'i18n/fr')
    );
    return orchestrateProcessing(
      routes,
      {
        siteDir: site.siteDir,
        generatedFilesDir,
        config,
        siteConfig,
        outDir: site.outDir,
        logger: site.logger,
        contentSelectors: [],
        relativePaths: true,
      },
      cachedRoutes
    );
  }

  const output = (route: string): Promise<string> =>
    fs.readFile(path.join(site.outDir, `${route}.md`), 'utf8');
  const cache = (): Promise<CacheSchema> =>
    fs.readJson(
      path.join(
        site.siteDir,
        '.docusaurus/docusaurus-plugin-llms-txt/cache.json'
      )
    );
  /** Overwrite an output file to see whether a build regenerates it. */
  const mark = (route: string): Promise<void> =>
    site.write(`build${route}.md`, 'STALE');

  it("does not touch the source in 'html' mode", async () => {
    const { docs } = await build({});
    expect(docs.map((doc) => doc.processingBackend)).toEqual(
      Object.keys(PAGES).map(() => 'html')
    );
    await expect(output('/docs/intro')).resolves.toContain('From HTML.');
    expect(site.logger.report).not.toHaveBeenCalled();
  });

  it('maps docs, versioned docs, blog posts and pages to their source', async () => {
    const { docs } = await build({ contentSource: 'source' });
    expect(
      Object.fromEntries(
        docs.map((doc) => [doc.routePath, doc.processingBackend])
      )
    ).toEqual({
      '/docs/intro': 'source',
      '/docs/other': 'source',
      '/docs/1.0/intro': 'source',
      '/docs/tags': 'html',
      '/blog/post': 'source',
      '/blog': 'html',
      '/about': 'source',
      '/app': 'html',
    });
    await expect(output('/docs/intro')).resolves.toBe(
      '# intro\n\nFrom source. [Other](/docs/other.md)\n\nPartial one.\n'
    );
    await expect(output('/docs/other')).resolves.toBe(
      '# other\n\nOther source.\n\n<Widget />\n'
    );
    await expect(output('/docs/1.0/intro')).resolves.toContain('Version one.');
    await expect(output('/blog/post')).resolves.toContain('Post source.');
    await expect(output('/about')).resolves.toBe('# About\n\nAbout source.\n');
    await expect(output('/docs/tags')).resolves.toContain('From HTML.');
  });

  it('links to pages that are not processed without an extension', async () => {
    await build({
      contentSource: 'source',
      includeBlog: false,
      excludeRoutes: ['/docs/other'],
    });
    await expect(output('/docs/intro')).resolves.toContain(
      '[Other](/docs/other)'
    );
  });

  it('honors contentSource in route rules', async () => {
    await build({
      contentSource: 'source',
      routeRules: [{ route: '/docs/intro', contentSource: 'html' }],
    });
    await expect(output('/docs/intro')).resolves.toContain('From HTML.');
    await expect(output('/about')).resolves.toContain('About source.');
  });

  it('calls renderPage for routes without a Markdown source', async () => {
    const seen: [string, string | undefined][] = [];
    await build({
      contentSource: 'source',
      source: {
        renderPage: (ctx) => {
          seen.push([
            ctx.routePath,
            ctx.sourcePath && path.relative(site.siteDir, ctx.sourcePath),
          ]);
          return ctx.routePath === '/docs/tags' ? 'All the tags.' : undefined;
        },
      },
    });
    expect(Object.fromEntries(seen)).toMatchObject({
      '/docs/tags': undefined,
      '/blog': undefined,
      '/app': 'src/pages/app.tsx',
      '/docs/intro': 'docs/intro.mdx',
    });
    await expect(output('/docs/tags')).resolves.toBe(
      '# docs/tags\n\nAll the tags.\n'
    );
    await expect(output('/blog')).resolves.toContain('From HTML.');
  });

  const strict = {
    contentSource: 'source',
    source: { unknownComponents: 'fallback' },
  } as const;

  it('reports fallbacks by reason, also when they come from the cache', async () => {
    const expected = expect.stringMatching(
      /4 from source, 1 fell back to HTML, 3 without a Markdown source\. Reasons:\n- component <Widget>: 1 \(\/docs\/other\)$/
    );
    await build(strict);
    expect(site.logger.report).toHaveBeenCalledWith('log', expected);
    site.logger.report.mockClear();
    await build(strict);
    expect(site.logger.report).toHaveBeenCalledWith('log', expected);
  });

  it('honors onSourceFallback', async () => {
    await build({ ...strict, onSourceFallback: 'ignore' });
    expect(site.logger.report).not.toHaveBeenCalled();

    site.logger.report.mockImplementation((severity, message) => {
      if (severity === 'throw') {
        throw new Error(message);
      }
    });
    await expect(
      build({ ...strict, onSourceFallback: 'throw' })
    ).rejects.toThrow('component <Widget>');
    await expect(
      build({
        contentSource: 'source',
        onSourceFallback: 'throw',
      })
    ).resolves.toMatchObject({ processedCount: 8 });
  });

  describe('cache', () => {
    const options = { contentSource: 'source' } as const;

    it('reuses unchanged pages although their HTML changed', async () => {
      await build(options);
      await mark('/docs/intro');
      await site.write('build/docs/intro/index.html', html('x', 'New hash.'));
      await build(options);
      await expect(output('/docs/intro')).resolves.toBe('STALE');
    });

    it('regenerates a page when its source or a partial changes', async () => {
      await build(options);
      expect(
        (await cache()).routes.find((route) => route.path === '/docs/intro')
          ?.sourceDependencies
      ).toEqual(['docs/_part.mdx']);

      await Promise.all(['/docs/intro', '/about'].map(mark));
      await site.write('docs/_part.mdx', 'Partial two.\n');
      await build(options);
      await expect(output('/docs/intro')).resolves.toContain('Partial two.');
      await expect(output('/about')).resolves.toBe('STALE');

      await site.write('src/pages/about.md', '# About\n\nEdited.\n');
      await build(options);
      await expect(output('/about')).resolves.toContain('Edited.');
    });

    it('regenerates everything when cacheKey or the set of routes changes', async () => {
      await build({ ...options, source: { cacheKey: '1' } });
      await mark('/about');
      await build({ ...options, source: { cacheKey: '1' } });
      await expect(output('/about')).resolves.toBe('STALE');
      await build({ ...options, source: { cacheKey: '2' } });
      await expect(output('/about')).resolves.toContain('About source.');

      await mark('/about');
      await build(
        { ...options, source: { cacheKey: '2' } },
        { without: '/docs/tags' }
      );
      await expect(output('/about')).resolves.toContain('About source.');
    });

    it.each(['html', 'source'] as const)(
      'keeps llms-full.txt complete on a cached build without files (%s)',
      async (contentSource) => {
        const llmsTxt = { enableLlmsFullTxt: true, includePages: true };
        const read = (): Promise<string> =>
          fs.readFile(path.join(site.outDir, 'llms-full.txt'), 'utf8');
        await build({ contentSource, enableFiles: false }, { llmsTxt });
        const first = await read();
        await build({ contentSource, enableFiles: false }, { llmsTxt });
        await expect(read()).resolves.toBe(first);
        expect(first).toContain(
          contentSource === 'html' ? 'From HTML.' : 'About source.'
        );
      }
    );
  });

  it.each(['html', 'source'] as const)(
    'forgets output of an earlier build with other options (%s)',
    async (contentSource) => {
      const written = async (): Promise<number> =>
        (await cache()).routes.filter((route) => route.markdownFile).length;
      await build({ contentSource });
      await expect(written()).resolves.toBe(8);
      // The copy button offers Markdown for every route with a markdownFile.
      await build({ contentSource, enableFiles: false });
      await expect(written()).resolves.toBe(0);
    }
  );

  it('forgets output of a page that can no longer be processed', async () => {
    await build({});
    await fs.remove(path.join(site.outDir, 'about/index.html'));
    await build({});
    expect(
      (await cache()).routes.find((route) => route.path === '/about')
    ).not.toHaveProperty('markdownFile');
  });

  it('resolves links between translated and untranslated files', async () => {
    const translations = 'i18n/fr/docusaurus-plugin-content-docs/current';
    await site.write('docs/intro.mdx', '[x](./guide.mdx)\n');
    await site.write(`${translations}/guide.mdx`, '[y](./intro.mdx)\n');
    const guide = {
      plugin: 'docusaurus-plugin-content-docs',
      source: `${translations}/guide.mdx`,
    };
    await build(
      { contentSource: 'source' },
      {
        pages: { ...PAGES, '/docs/other': guide },
        plugins: [
          {
            name: 'docusaurus-plugin-content-docs',
            content: {
              loadedVersions: [
                {
                  contentPath: path.join(site.siteDir, 'docs'),
                  contentPathLocalized: path.join(site.siteDir, translations),
                },
              ],
            },
          } as unknown as LoadedPlugin,
        ],
      }
    );
    await expect(output('/docs/intro')).resolves.toContain(
      '[x](/docs/other.md)'
    );
    await expect(output('/docs/other')).resolves.toContain(
      '[y](/docs/intro.md)'
    );
  });

  it('copies source Markdown into llms-full.txt without rewriting it', async () => {
    await site.write(
      'src/pages/about.md',
      '# About\n\nA snake_case and [optional].\n\n## Part\n\n| A |\n| - |\n| b_c |\n'
    );
    await build(
      { contentSource: 'source' },
      { llmsTxt: { enableLlmsFullTxt: true, includePages: true } }
    );
    const full = await fs.readFile(
      path.join(site.outDir, 'llms-full.txt'),
      'utf8'
    );
    expect(full).toContain(
      '# About\n\nA snake_case and [optional].\n\n#### Part\n\n| A   |\n| --- |\n| b_c |\n'
    );
    // One heading for the section, one for the page.
    expect(full.match(/^#+ About$/gm)).toEqual(['## About', '### About']);
  });
});
