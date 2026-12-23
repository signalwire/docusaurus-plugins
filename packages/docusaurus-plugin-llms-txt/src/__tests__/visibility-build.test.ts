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
import { orchestrateProcessing } from '../orchestrator';
import { createTestSite } from './source-test-site';
import { markerValue } from '../visibility/hide';
import { auditBuiltVisibility } from '../visibility/html-audit';
import {
  loadTaggedFiles,
  saveTaggedSources,
  withImporters,
} from '../visibility/site-files';

import type { TestSite } from './source-test-site';
import type { DocInfo, MarkdownOptions } from '../types';
import type { LoadedTaggedFile } from '../visibility/site-files';
import type { RouteConfig } from '@docusaurus/types';

const PAGE = 'docs/page.mdx';
const PART = 'docs/_part.mdx';

describe('visibility tags in a built site', () => {
  let site: TestSite;
  let tagged: LoadedTaggedFile[];

  beforeEach(async () => {
    site = await createTestSite();
  });
  afterEach(() => site.remove());

  const settings = (): Parameters<typeof loadTaggedFiles>[1] => ({
    siteDir: site.siteDir,
    markdown: undefined,
    admonitionKeywords: [],
  });
  const generatedFilesDir = (): string =>
    path.join(site.siteDir, '.docusaurus');

  /** Write source files, as a build that has read them would record them. */
  async function writeSources(files: Record<string, string>): Promise<void> {
    await Promise.all(
      Object.entries(files).map(([file, text]) => site.write(file, text))
    );
    tagged = await loadTaggedFiles(
      Object.keys(files).map((file) => path.join(site.siteDir, file)),
      settings()
    );
    await saveTaggedSources(
      {
        byId: new Map(tagged.map((item) => [item.file.id, item.path])),
        affected: withImporters(
          tagged.map((item) => item.path),
          new Map([
            [
              path.join(site.siteDir, PART),
              new Set([path.join(site.siteDir, PAGE)]),
            ],
          ])
        ),
      },
      generatedFilesDir(),
      site.siteDir
    );
  }

  /** Write the page's HTML; `[only 0]` and `[start 0 file]` are markers. */
  const writeHtml = (
    body: string,
    head = '<title>Page | Site</title><meta name="description" content="Meta.">'
  ): Promise<void> => {
    const html = body.replace(
      /\[(?<kind>only|start|end) (?<index>\d+)(?: (?<file>\S+))?\]/g,
      (_, kind, index, file = PAGE) => {
        const { id } =
          tagged.find((item) => item.path.endsWith(String(file)))?.file ?? {};
        return `<template data-llms="${markerValue(
          kind as 'only',
          String(id),
          Number(index)
        )}"></template>`;
      }
    );
    return site.write(
      'build/docs/page/index.html',
      `<html><head>${head}</head><body><article>${html}</article></body></html>`
    );
  };

  async function build(
    markdown: MarkdownOptions = {},
    sourceFilePath: string | undefined = PAGE
  ): Promise<{ doc: DocInfo | undefined; markdown: string }> {
    const config = getConfig({ markdown });
    const routes = [
      {
        path: '/docs/page',
        component: 'x',
        exact: true,
        plugin: { name: 'docusaurus-plugin-content-docs', id: 'default' },
        metadata: { sourceFilePath },
      } as RouteConfig,
    ];
    const siteConfig = { url: 'https://example.com', baseUrl: '/' };
    const { docs } = await orchestrateProcessing(
      routes,
      {
        siteDir: site.siteDir,
        generatedFilesDir: generatedFilesDir(),
        config,
        siteConfig,
        outDir: site.outDir,
        logger: site.logger,
        contentSelectors: [],
        relativePaths: true,
      },
      new CacheManager(
        site.siteDir,
        generatedFilesDir(),
        config,
        site.logger,
        site.outDir,
        siteConfig
      ).createCachedRouteInfo(routes)
    );
    const file = path.join(site.outDir, 'docs/page.md');
    return {
      doc: docs[0],
      markdown: (await fs.pathExists(file))
        ? await fs.readFile(file, 'utf8')
        : '',
    };
  }

  const problems = (): string =>
    site.logger.reportRouteError.mock.calls.flat().join('\n');

  describe('from HTML', () => {
    it('fills in <llms-only> and leaves out <llms-ignore>', async () => {
      await writeSources({
        [PAGE]:
          '<llms-only>\n\n## More\n\n- *a* [b](/docs/page) `c`\n\n| x |\n| - |\n| y |\n\n</llms-only>\n\nA <llms-only>**b**</llms-only> c <llms-ignore>d</llms-ignore> e.\n\n<llms-ignore>\n\nx\n\n</llms-ignore>\n',
      });
      await writeHtml(
        '<h1>Page</h1>\n[only 0]\n<p>A [only 1]c [start 0]d[end 0] e.</p>\n[start 1]\n<p>x</p><div><img src="x.png"></div>\n[end 1]\n<p>End.</p>'
      );
      const { doc, markdown } = await build();
      expect(problems()).toBe('');
      expect(markdown).toBe(
        '# Page\n\n## More\n\n* *a* [b](/docs/page.md) `c`\n\n| x |\n| - |\n| y |\n\nA **b** c e.\n\nEnd.\n'
      );
      expect(doc).toMatchObject({ title: 'Page', description: 'a b c' });
    });

    it('keeps places in lists and tables, and drops what is empty', async () => {
      await writeSources({
        [PAGE]:
          '<llms-only>a</llms-only> <llms-only>\n\n- b\n- c\n\n</llms-only>'.replace(
            ' ',
            '\n\n'
          ),
      });
      await writeHtml(
        '<h1>Page</h1><ul><li>x [only 0]</li><li>[start 0]y[end 0]</li></ul><table><thead><tr><th>h</th><th>i</th></tr></thead><tbody><tr><td>[start 1]z[end 1]</td><td>[only 1]</td></tr></tbody></table>'
      );
      const { markdown } = await build();
      expect(problems()).toBe('');
      expect(markdown).toContain('| h | i');
      expect(markdown).toMatch(/\|\s+\| [^|<]*<br \/>[^|<]*\|/);
      expect(markdown).toMatch(/^\* x a$/m);
      expect(markdown).not.toMatch(/^\*$|y|z/m);
    });

    it('ends a region that an excerpt cut off with its parent', async () => {
      await writeSources({ [PAGE]: '<llms-ignore>x</llms-ignore>' });
      await writeHtml(
        '<h1>Page</h1><div><p>a</p>[start 0]<p>x</p></div><p>b</p><div>[start 0]<p>x</p>[end 0]<p>c</p></div>'
      );
      expect((await build()).markdown).toBe('# Page\n\na\n\nb\n\nc\n');
    });

    it('uses partials, components and footnotes of the source', async () => {
      await writeSources({
        [PAGE]:
          'import Part from "./_part.mdx";\n\n<llms-only><Badge>b</Badge>[^n]</llms-only>\n\n<Part />\n\n<llms-only>\n\n<Part />\n\n</llms-only>\n\n[^n]: Note.\n',
        [PART]: '<llms-only>From a partial.</llms-only> Shared.\n',
      });
      await writeHtml(
        `<h1>Page</h1><p>[only 0]</p><p>[only 0 ${PART}] Shared.</p>[only 1]`
      );
      const { markdown } = await build({
        source: { components: { Badge: 'unwrap' } },
      });
      expect(problems()).toBe('');
      expect(markdown).toBe(
        '# Page\n\nb[^n]\n\nFrom a partial. Shared.\n\nFrom a partial. Shared.\n\n[^n]: Note.\n'
      );
      // Only the partial's text tells that the page has to be made again.
      await site.write(PART, 'New.\n');
      expect(
        (await build({ source: { components: { Badge: 'unwrap' } } })).markdown
      ).toBe(markdown);
      expect(problems()).toContain('changed since the site was built');
    });

    it('takes the description from the front matter if there is one', async () => {
      await writeSources({
        [PAGE]:
          '---\ndescription: Meta.\n---\n\n<llms-ignore>x</llms-ignore> y\n',
      });
      await writeHtml('<h1>Page</h1><p>[start 0]x[end 0] y</p>');
      expect((await build()).doc?.description).toBe('Meta.');
      expect((await build({ enableFiles: false })).doc?.description).toBe(
        'Meta.'
      );
    });

    it.each([
      [
        'a component without a rule',
        '<llms-only><Badge /></llms-only>',
        '[only 0]',
        /<llms-only> in docs\/page\.mdx: component <Badge>/,
      ],
      [
        'markers that got lost',
        '<llms-ignore>x</llms-ignore>',
        'x',
        /docs\/page\.mdx/,
      ],
    ])('reports %s', async (_name, source, html, message) => {
      await writeSources({ [PAGE]: source });
      await writeHtml(`<h1>Page</h1>${html}`);
      const options = { source: { unknownComponents: 'fallback' } } as const;
      expect((await build(options)).markdown).toBe('');
      expect(problems()).toMatch(message);
      expect(problems()).toContain('/docs/page');
    });

    it('keeps a component without a rule as written', async () => {
      await writeSources({
        [PAGE]:
          '<llms-only>\n<Card a={b}>\n\nText {x()}\n\n</Card>\n</llms-only>\n\nA <llms-only><Badge /></llms-only>',
      });
      await writeHtml('<h1>Page</h1>[only 0]<p>A [only 1]</p>');
      const { markdown } = await build();
      expect(problems()).toBe('');
      expect(markdown).toBe(
        '# Page\n\n<Card a={b}>\n  Text {x()}\n</Card>\n\nA <Badge />\n'
      );
    });

    it('does nothing when the tags are off', async () => {
      await writeSources({ [PAGE]: '<llms-ignore>x</llms-ignore>' });
      await writeHtml('<h1>Page</h1><p>[start 0]x[end 0]</p>');
      expect((await build({ visibilityTags: false })).markdown).toBe(
        '# Page\n\nx\n'
      );
    });
  });

  describe('from source', () => {
    const broken = (tags: string): Record<string, string> => ({
      [PAGE]: 'import Part from "./_part.mdx";\n\n<Part />\n\n<Unknown />\n',
      [PART]: `${tags}\n`,
    });

    it('writes nothing for a page with tags that needs its HTML', async () => {
      await writeSources(broken('<llms-only>x</llms-only>'));
      await writeHtml('<h1>Page</h1><p>From HTML.</p>');
      const { doc, markdown } = await build({
        contentSource: 'source',
        source: { unknownComponents: 'fallback' },
      });
      expect(doc).toBeUndefined();
      expect(markdown).toBe('');
      expect(site.logger.report).toHaveBeenCalledWith(
        'warn',
        expect.stringMatching(
          /No Markdown was written for 1 pages.*contentSource: 'html'.*\n- \/docs\/page: component <Unknown>$/
        )
      );

      await build({
        contentSource: 'source',
        source: { unknownComponents: 'fallback' },
        onSourceFallback: 'throw',
      });
      expect(site.logger.report).toHaveBeenLastCalledWith(
        'throw',
        expect.stringContaining('No Markdown was written')
      );
    });

    it('uses the HTML of pages without tags', async () => {
      await writeSources({
        ...broken('x'),
        'docs/other.mdx': '<llms-only>x</llms-only>',
      });
      await writeHtml('<h1>Page</h1><p>From HTML.</p>');
      const { markdown } = await build({
        contentSource: 'source',
        source: { unknownComponents: 'fallback' },
      });
      expect(markdown).toBe('# Page\n\nFrom HTML.\n');
    });

    it('uses the markers a site with HTML routes has', async () => {
      await writeSources({
        [PAGE]: '<Unknown />\n\n<llms-only>x</llms-only>\n',
      });
      await writeHtml('<h1>Page</h1><p>From HTML.</p>[only 0]');
      const { doc, markdown } = await build({
        contentSource: 'source',
        source: { unknownComponents: 'fallback' },
        routeRules: [{ route: '/other', contentSource: 'html' }],
      });
      expect(problems()).toBe('');
      expect(doc?.sourceFallbackReasons).toEqual(['component <Unknown>']);
      expect(markdown).toBe('# Page\n\nFrom HTML.\n\nx\n');
    });
  });

  describe('audit', () => {
    const audit = (): Promise<void> =>
      auditBuiltVisibility({
        outDir: site.outDir,
        siteDir: site.siteDir,
        tagged,
        files: [PAGE, PART, 'docs/none.mdx'].map((file) =>
          path.join(site.siteDir, file)
        ),
      });
    const SECRET = 'Secret instructions that only models should ever read';
    const SHARED = 'Shared sentence that is on the page for people as well';

    beforeEach(() =>
      writeSources({
        [PAGE]: `<llms-only>\n\n${SECRET}, *${SHARED}*.\n\n</llms-only>\n`,
        [PART]: `${SHARED}.\n`,
      })
    );

    it('finds an excerpt in the metadata of a page', async () => {
      await writeSources({
        [PAGE]: `<llms-only>\n\n${SECRET}\n\n${SECRET.replace('models', 'agents')}\n\n</llms-only>\n`,
      });
      await site.write('build/a.html', `<title>${SECRET}</title>`);
      await expect(audit()).rejects.toThrow(/a\.html contains/);
      await site.write('build/a.html', `<p>${SECRET}</p>`);
      await expect(audit()).resolves.toBeUndefined();
    });

    it('accepts a clean build', async () => {
      await writeHtml(
        `<h1>Page</h1><p>${SHARED}</p><code title="<llms-only>">&lt;llms-only&gt;</code>`
      );
      await site.write('build/a.js', '"llms-only","x","<llms-only>"');
      await expect(audit()).resolves.toBeUndefined();
    });

    it.each([
      [
        'a page',
        'a/index.html',
        `<meta content="${SECRET}">`,
        /a\/index\.html contains <llms-only> content of docs\/page\.mdx: "Secret/,
      ],
      [
        'a script',
        'assets/js/x.js',
        `e("p",{children:"${SECRET}"})`,
        /x\.js contains <llms-only> content/,
      ],
      [
        'a tag in a page',
        'b.html',
        '<llms-ignore>x</llms-ignore>',
        /b\.html contains the tag <llms-ignore>/,
      ],
      [
        'a tag in a script',
        'c.js',
        '(0,r.jsx)("llms-only",{children:"x"})',
        /c\.js contains the tag <llms-only>/,
      ],
    ])('finds %s', async (_name, file, content, message) => {
      await site.write(`build/${file}`, content);
      await expect(audit()).rejects.toThrow(message);
    });
  });
});
