/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */
import path from 'node:path';

import fs from 'fs-extra';

import llmsTxtPlugin, { withLlmsTags } from '..';
import {
  contentPlugin,
  createTestSite,
  pluginRoute,
  siteConfig,
} from './source-test-site';

import type { TestSite } from './source-test-site';
import type {
  ExportedPage,
  MarkdownOptions,
  MdastRoot,
  PluginOptions,
} from '../types';
import type { LoadContext, LoadedPlugin } from '@docusaurus/types';

const DOCS = 'docusaurus-plugin-content-docs';
const BLOG = 'docusaurus-plugin-content-blog';
const PAGES = 'docusaurus-plugin-content-pages';

const html = (title: string, text: string): string =>
  `<html><head><title>${title}</title><meta name="description" content="${title} description"></head><body><article class="markdown"><h1>${title}</h1><p>${text}</p></article></body></html>`;

/** The routes of the site, with their source file and its content. */
const ROUTES: Readonly<
  Record<string, { plugin: string; source?: string; content?: string }>
> = {
  '/docs/intro': {
    plugin: DOCS,
    source: 'docs/intro.mdx',
    content:
      'import Part from "./_part.mdx";\n\nFrom source. [Other](./other.mdx)\n\n<Part />\n',
  },
  '/docs/other': {
    plugin: DOCS,
    source: 'docs/other.mdx',
    content: 'Other source.\n\n<Widget />\n',
  },
  '/docs/1.0/intro': {
    plugin: DOCS,
    source: 'versioned_docs/version-1.0/intro.mdx',
    content: 'Version one.\n',
  },
  '/docs/tags': { plugin: DOCS },
  '/blog/post': {
    plugin: BLOG,
    source: 'blog/2024-01-01-post.md',
    content: 'Post source.\n',
  },
  '/blog': { plugin: BLOG },
  '/about': {
    plugin: PAGES,
    source: 'src/pages/about.md',
    content: '# About\n\nAbout source.\n',
  },
  '/app': {
    plugin: PAGES,
    source: 'src/pages/app.tsx',
    content: 'export default () => null;\n',
  },
};

interface SiteOptions {
  readonly markdown?: Parameters<typeof siteConfig>[0];
  /** Options of the docs plugin */
  readonly docs?: Readonly<Record<string, unknown>>;
  /** Source files by route, instead of those in ROUTES */
  readonly sources?: Readonly<Record<string, string>>;
}

describe('plugin', () => {
  let site: TestSite;
  let warn: jest.SpyInstance;

  beforeEach(async () => {
    site = await createTestSite();
    warn = jest.spyOn(console, 'warn').mockImplementation();
    jest.spyOn(console, 'log').mockImplementation();
    jest.spyOn(console, 'error').mockImplementation();
    await site.write('docs/_part.mdx', 'Partial one.\n');
    await Promise.all(
      Object.entries(ROUTES).map(async ([route, page]) => {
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
  afterEach(async () => {
    jest.restoreAllMocks();
    await site.remove();
  });

  const createPlugin = (
    options: Partial<PluginOptions>,
    { markdown }: SiteOptions = {}
  ) =>
    llmsTxtPlugin(
      {
        siteDir: site.siteDir,
        generatedFilesDir: path.join(site.siteDir, '.docusaurus'),
        outDir: site.outDir,
        siteConfig: siteConfig(markdown),
      } as unknown as LoadContext,
      options
    );

  /** Run the plugin as Docusaurus does after it built the site. */
  async function build(
    options: Partial<PluginOptions> = {},
    siteOptions: SiteOptions = {}
  ): Promise<void> {
    const plugins: LoadedPlugin[] = [
      contentPlugin(DOCS, 'docs', siteOptions.docs, {
        loadedVersions: [
          ['docs', `${DOCS}/current`],
          ['versioned_docs/version-1.0', `${DOCS}/version-1.0`],
        ].map(([contentPath = '', localized = '']) => ({
          contentPath: path.join(site.siteDir, contentPath),
          contentPathLocalized: path.join(site.siteDir, 'i18n/fr', localized),
          docs: [],
        })),
      }),
      contentPlugin(BLOG, 'blog'),
      contentPlugin(PAGES, 'src/pages'),
    ];
    await createPlugin(options, siteOptions).postBuild?.({
      outDir: site.outDir,
      siteDir: site.siteDir,
      generatedFilesDir: path.join(site.siteDir, '.docusaurus'),
      localizationDir: path.join(site.siteDir, 'i18n/fr'),
      siteConfig: siteConfig(siteOptions.markdown),
      routes: Object.entries(ROUTES).map(([route, { plugin, source }]) =>
        pluginRoute(
          {
            path: route,
            sourceFilePath: siteOptions.sources?.[route] ?? source,
          },
          plugin
        )
      ),
      plugins,
    } as never);
  }
  const buildMarkdown = (
    markdown: MarkdownOptions,
    siteOptions?: SiteOptions
  ): Promise<void> =>
    build(
      { markdown: { includeBlog: true, includePages: true, ...markdown } },
      siteOptions
    );

  const read = (file: string): Promise<string> =>
    fs.readFile(path.join(site.outDir, file), 'utf8');
  const exists = (file: string): Promise<boolean> =>
    fs.pathExists(path.join(site.outDir, file));
  const warnings = (): string[] =>
    warn.mock.calls
      .map(([message]) => String(message))
      .filter((message) => !message.includes('routes by current config'));

  it('exports pages from their Markdown file and all others from HTML', async () => {
    await buildMarkdown({});
    await expect(read('docs/intro.md')).resolves.toBe(
      '# intro\n\nFrom source. [Other](/docs/other.md)\n\nPartial one.\n'
    );
    await expect(read('docs/1.0/intro.md')).resolves.toContain('Version one.');
    await expect(read('blog/post.md')).resolves.toContain('Post source.');
    await expect(read('about.md')).resolves.toBe('# About\n\nAbout source.\n');
    await expect(
      Promise.all(['docs/tags.md', 'blog.md', 'app.md'].map(read))
    ).resolves.toEqual(Array(3).fill(expect.stringContaining('From HTML.')));
  });

  it('links to pages that are not exported without an extension', async () => {
    await buildMarkdown({ excludeRoutes: ['/docs/other'] });
    await expect(read('docs/intro.md')).resolves.toContain(
      '[Other](/docs/other)'
    );
  });

  it('calls renderPage for every page', async () => {
    const seen: Record<string, string | undefined> = {};
    await buildMarkdown({
      renderPage: ({ routePath, sourcePath }) => {
        seen[routePath] = sourcePath && path.relative(site.siteDir, sourcePath);
        return routePath === '/docs/tags' ? 'All the tags.' : undefined;
      },
    });
    expect(seen).toMatchObject({
      '/docs/tags': undefined,
      '/blog': undefined,
      '/app': 'src/pages/app.tsx',
      '/docs/intro': 'docs/intro.mdx',
    });
    await expect(read('docs/tags.md')).resolves.toBe(
      '# docs/tags\n\nAll the tags.\n'
    );
    await expect(read('blog.md')).resolves.toContain('From HTML.');
  });

  describe('components without a rule', () => {
    it('are listed in one warning with their pages', async () => {
      await site.write('src/pages/about.md', '<Widget />\n\n<Chart />\n');
      await buildMarkdown({});
      expect(warnings()).toHaveLength(1);
      expect(warnings()[0]).toContain('- <Widget> on /about, /docs/other\n');
      expect(warnings()[0]).toContain('- <Chart> on /about\n');
      await expect(read('docs/other.md')).resolves.toBe(
        '# other\n\nOther source.\n\n<Widget />\n'
      );
    });

    it("fail the build with 'throw'", async () => {
      await expect(
        buildMarkdown({ unknownComponents: 'throw' })
      ).rejects.toThrow('- <Widget> on /docs/other');
    });
  });

  describe('a page that fails', () => {
    const failing: MarkdownOptions = {
      components: {
        Widget: () => {
          throw new Error('boom');
        },
      },
    };

    it('is reported, and not exported in another way', async () => {
      await build({ markdown: failing, ui: { copyPageContent: true } });
      expect(warnings()).toEqual([
        expect.stringMatching(/"\/docs\/other".*component <Widget>: boom/),
      ]);
      await expect(exists('docs/other.md')).resolves.toBe(false);
      await expect(exists('docs/intro.md')).resolves.toBe(true);
      const [data = ''] = await fs.readdir(
        path.join(site.outDir, 'assets/llms-txt')
      );
      expect(JSON.parse(await read(`assets/llms-txt/${data}`))).toMatchObject({
        '/docs/intro': { hasMarkdown: true },
        '/docs/other': { hasMarkdown: false },
      });
    });

    it('fails the build with onRouteError', async () => {
      await expect(
        build({ markdown: failing, onRouteError: 'throw' })
      ).rejects.toThrow(/"\/docs\/other".*component <Widget>: boom/);
    });
  });

  it('uses the options of the plugin instance that owns the page', async () => {
    const shout =
      () =>
      ({ children }: MdastRoot): void => {
        const [first] = children.filter(({ type }) => type === 'paragraph');
        first?.children?.push({ type: 'text', value: ' SHOUT' });
      };
    const text = 'Text.\n\n:::release\n\nNew.\n\n:::\n';
    await site.write('docs/intro.mdx', text);
    await site.write('src/pages/about.md', text);
    await buildMarkdown(
      {},
      {
        docs: {
          admonitions: { keywords: ['release'], extendDefaults: true },
          remarkPlugins: [shout],
        },
      }
    );
    await expect(read('docs/intro.md')).resolves.toBe(
      '# intro\n\nText. SHOUT\n\n> **Release:** New.\n'
    );
    await expect(read('about.md')).resolves.toBe(
      '# about\n\nText.\n\n:::release\n\nNew.\n\n:::\n'
    );
  });

  it('resolves links between translated and untranslated files', async () => {
    const guide = `i18n/fr/${DOCS}/current/guide.mdx`;
    await site.write('docs/intro.mdx', '[x](guide.mdx)\n');
    await site.write(guide, '[y](/intro.mdx)\n');
    await buildMarkdown({}, { sources: { '/docs/other': guide } });
    await expect(read('docs/intro.md')).resolves.toContain(
      '[x](/docs/other.md)'
    );
    await expect(read('docs/other.md')).resolves.toContain(
      '[y](/docs/intro.md)'
    );
  });

  it('copies pages into llms-full.txt without rewriting them', async () => {
    await site.write(
      'src/pages/about.md',
      '# About\n\nA snake_case and [optional].\n\n## Part\n\n| A |\n| - |\n| b_c |\n'
    );
    await build({
      markdown: { includePages: true, enableFiles: false },
      llmsTxt: { enableLlmsFullTxt: true, includePages: true },
    });
    const full = await read('llms-full.txt');
    expect(full).toContain(
      '# About\n\nA snake_case and [optional].\n\n#### Part\n\n| A   |\n| --- |\n| b_c |\n'
    );
    // One heading for the section, one for the page.
    expect(full.match(/^#+ About$/gm)).toEqual(['## About', '### About']);
    await expect(exists('about.md')).resolves.toBe(false);
  });

  it('can write no llms.txt, and runs afterExport when all files are there', async () => {
    let pages: readonly ExportedPage[] = [];
    await build({
      llmsTxt: false,
      afterExport: async (props) => {
        ({ pages } = props);
        await fs.writeFile(
          path.join(props.outDir, 'llms.txt'),
          await fs.readFile(props.pages[0]?.markdownPath ?? '', 'utf8')
        );
      },
    });
    expect(pages[0]).toEqual({
      routePath: '/docs/intro',
      title: 'intro',
      description: 'From source. Other',
      markdownPath: path.join(site.outDir, 'docs/intro.md'),
    });
    await expect(read('llms.txt')).resolves.toContain('From source.');
  });

  describe('llms-txt command', () => {
    const run = async (options: Partial<PluginOptions>): Promise<void> => {
      type Action = (_siteDir: string) => Promise<void>;
      let action: Action | undefined;
      const command = (name: string) => {
        const self = {
          description: () => self,
          option: () => self,
          action: (handler: Action) => {
            action = name.startsWith('llms-txt ') ? handler : action;
          },
        };
        return self;
      };
      createPlugin(options).extendCli?.({ command } as never);
      await action?.(site.siteDir);
    };

    it('updates llms.txt and keeps the Markdown of the last build', async () => {
      await build({ logLevel: 0 });
      const markdown = await read('docs/intro.md');
      await fs.remove(path.join(site.outDir, 'llms.txt'));
      await run({ logLevel: 0 });
      await expect(read('llms.txt')).resolves.toContain('/docs/intro.md');
      await expect(read('docs/intro.md')).resolves.toBe(markdown);
      await expect(read('docs/tags.md')).resolves.toContain('From HTML.');
    });

    it('says when only a build can apply a change', async () => {
      await build({ markdown: { components: { Widget: 'remove' } } });
      warn.mockClear();
      await run({ markdown: { components: { Widget: 'unwrap' } } });
      expect(warnings()).toContainEqual(
        expect.stringContaining('Run "docusaurus build" to update it')
      );
    });
  });

  it('fails when a tag got into the built site', async () => {
    await site.write(
      'build/app/index.html',
      html('App', 'Text. <llms-only>x</llms-only>')
    );
    await expect(buildMarkdown({})).rejects.toThrow(
      /^\/app uses <llms-only>[\s\S]*markdown: withLlmsTags\(/
    );
  });

  describe('before the site is compiled', () => {
    const check = (
      content: string,
      markdown: SiteOptions['markdown'] = {}
    ): Promise<unknown> =>
      site.write('docs/intro.mdx', content).then(() =>
        createPlugin({}, { markdown }).allContentLoaded?.({
          allContent: {
            [DOCS]: {
              default: {
                loadedVersions: [
                  { docs: [{ source: '@site/docs/intro.mdx' }] },
                ],
              },
            },
          },
        } as never)
      );

    it('fails for a tag that nothing handles, and says what to add', async () => {
      await expect(check('A <llms-only>b</llms-only>')).rejects.toThrow(
        /docs\/intro\.mdx[\s\S]*markdown: withLlmsTags\(/
      );
      await expect(check('`<llms-only>`')).resolves.toBeUndefined();
      await expect(
        check('A <llms-only>b</llms-only>', {
          markdown: withLlmsTags({}),
        })
      ).resolves.toBeUndefined();
    });
  });
});
