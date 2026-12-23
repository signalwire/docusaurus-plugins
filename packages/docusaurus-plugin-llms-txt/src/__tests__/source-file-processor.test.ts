/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */
import { cachedRoute, createTestSite } from './source-test-site';

import type { TestSite } from './source-test-site';

describe('source-file processor', () => {
  let site: TestSite;

  beforeEach(async () => {
    site = await createTestSite();
  });
  afterEach(() => site.remove());

  const subPath = {
    siteConfig: { baseUrl: '/base/' },
    siteUrl: 'https://example.com/base/',
  };

  describe('links', () => {
    it.each(['/search', '/files/spec.pdf', '/api/openapi.html'])(
      'adds only baseUrl to an unknown absolute target: %s',
      async (target) => {
        const markdown = await site.render(`[Target](${target})`);
        expect(markdown).toContain(`(${target})`);
        await expect(
          site.render(`[Target](${target})`, subPath)
        ).resolves.toContain(`(/base${target})`);
      }
    );

    it.each(['/search', '/files/spec.pdf', '/api/openapi.html'])(
      'adds the site URL but no Markdown extension for unknown absolute targets: %s',
      async (target) => {
        const markdown = await site.render(`[Target](${target})`, {
          ...subPath,
          markdown: { relativePaths: false },
        });
        expect(markdown).toContain('https://example.com/base/');
        expect(markdown).not.toMatch(
          /search\.md|spec\.pdf\.md|openapi(?:\.html)?\.md/
        );
      }
    );

    it('does not rewrite a definition used by an image reference as a document link', async () => {
      const markdown = await site.render(
        '![Alt][asset]\n\n[asset]: /docs/target',
        { routes: [cachedRoute('/docs/target')] }
      );
      expect(markdown).toContain('[asset]: /docs/target\n');
    });

    it('resolves a relative Markdown source link through the route map', async () => {
      const markdown = await site.render(
        '[Target](./target.mdx?q=1#part) and [ref]\n\n[ref]: ./target.mdx',
        {
          ...subPath,
          routes: [
            cachedRoute('/base/docs/renamed', {
              sourceFilePath: 'docs/target.mdx',
            }),
          ],
        }
      );
      expect(markdown).toContain('[Target](/base/docs/renamed.md?q=1#part)');
      expect(markdown).toContain('[ref]: /base/docs/renamed.md');
    });

    it('resolves routes, browser-relative URLs and pathname:// like the site does', async () => {
      const markdown = await site.render(
        [
          '[a](/docs/target#x)',
          '[b](./target)',
          '[c](pathname:///raw.txt)',
          '[d](https://example.org/docs/target)',
          '[e](#local)',
          '[f](mailto:a@b.co)',
        ].join(' '),
        {
          ...subPath,
          routePath: '/base/docs/source',
          routes: [cachedRoute('/base/docs/target')],
        }
      );
      expect(markdown).toContain(
        '[a](/base/docs/target.md#x) [b](/base/docs/target.md) [c](/raw.txt) [d](https://example.org/docs/target) [e](#local) [f](mailto:a@b.co)'
      );
    });

    it('finds routes with spaces and non-ASCII characters', async () => {
      const markdown = await site.render(
        '[a](./größe) [b](./gr%C3%B6%C3%9Fe#x) [c](/docs/two%20words) [d](./fehlt/ä)',
        {
          routes: [cachedRoute('/docs/größe'), cachedRoute('/docs/two words')],
        }
      );
      expect(markdown).toContain(
        '[a](/docs/größe.md) [b](/docs/größe.md#x) [c](</docs/two words.md>) [d](/docs/fehlt/%C3%A4)'
      );
    });

    it("keeps URLs as authored with links: 'preserve'", async () => {
      const markdown = await site.render(
        '[a](/docs/target#x) [b](./target) [c](./target.mdx#y) [d](pathname:///raw.txt)',
        {
          source: { links: 'preserve' },
          routes: [
            cachedRoute('/docs/target', { sourceFilePath: 'docs/target.mdx' }),
          ],
        }
      );
      expect(markdown).toContain(
        '[a](/docs/target#x) [b](./target) [c](/docs/target#y) [d](/raw.txt)'
      );
    });

    it('falls back for a link to an unknown source file', async () => {
      await expect(
        site.run('[x](./missing.mdx)', {
          source: { unknownComponents: 'fallback' },
        })
      ).resolves.toEqual({
        kind: 'fallback',
        reasons: ['unresolved file link "./missing.mdx"'],
      });
    });
  });

  describe('assets', () => {
    it('links local images to their built copy and records the dependency', async () => {
      await site.write('docs/logo one.png', 'first');
      await site.write(
        'build/assets/images/logo one-0123456789abcdef.png',
        'x'
      );
      await site.write(
        'build/assets/images/logo one-fedcba9876543210.png',
        'first'
      );
      const result = await site.run('![Logo](./logo%20one.png)', subPath);
      expect(result).toMatchObject({
        kind: 'source',
        dependencies: ['docs/logo one.png'],
      });
      await expect(
        site.render('![Logo](./logo%20one.png)', subPath)
      ).resolves.toContain(
        '![Logo](</base/assets/images/logo one-fedcba9876543210.png>)'
      );
    });

    it('resolves files in a static directory', async () => {
      await site.write('static/img/a.png', 'a');
      const markdown = await site.render(
        '![A](/img/a.png) ![A](@site/static/img/a.png) ![B](/img/unknown.png)',
        subPath
      );
      expect(markdown).toContain(
        '![A](/base/img/a.png) ![A](/base/img/a.png) ![B](/img/unknown.png)'
      );
    });

    it('keeps the description of a small image that the build inlined', async () => {
      await site.write('docs/icon.png', 'small');
      await expect(
        site.render('A ![star](./icon.png) icon.')
      ).resolves.toContain('A star icon.');
    });

    it('falls back for a local image that has no built copy', async () => {
      await site.write('docs/logo.png', 'x'.repeat(20_000));
      await expect(
        site.run('![A](./logo.png) ![B](./nope.png)', {
          source: { unknownComponents: 'fallback' },
        })
      ).resolves.toEqual({
        kind: 'fallback',
        reasons: [
          'local asset "./logo.png"',
          'missing local asset "./nope.png"',
        ],
      });
    });
  });

  describe('title and description', () => {
    it('starts every document with one H1 taken from the front matter', async () => {
      await expect(site.render('Text.')).resolves.toBe(
        '# Source title\n\nText.\n'
      );
      await expect(
        site.render('> # Quoted H1\n> Nested text.\n\nTop level.')
      ).resolves.toMatch(/^# Source title\n/);
    });

    it('keeps the heading of the page body', async () => {
      const result = await site.run('# Heading `code` {#id}\n\nText.');
      expect(result).toMatchObject({ doc: { title: 'Heading code' } });
      await expect(
        site.render('# Heading `code` {#id}\n\nText.')
      ).resolves.toBe('# Heading `code`\n\nText.\n');
    });

    it('moves the title above content that precedes it', async () => {
      await expect(
        site.render('<div>Banner</div>\n\n# Title\n\nText.', {
          frontMatter: {},
        })
      ).resolves.toBe('# Title\n\nBanner\n\nText.\n');
    });

    it('falls back to the file name', async () => {
      await expect(site.render('Text.', { frontMatter: {} })).resolves.toBe(
        '# source\n\nText.\n'
      );
    });

    it('can leave the title out', async () => {
      const options = { source: { titleHeading: false } };
      await expect(site.render('Text.', options)).resolves.toBe('Text.\n');
      await expect(site.run('Text.', options)).resolves.toMatchObject({
        doc: { title: 'Source title' },
      });
    });

    it.each([
      ['omit', '# T\n\nText.\n'],
      ['paragraph', '# T\n\nUse `x`.\n\nText.\n'],
      ['blockquote', '# T\n\n> Use `x`.\n\nText.\n'],
    ] as const)('description: %s', async (description, expected) => {
      const options = {
        frontMatter: { title: 'T', description: 'Use `x`.' },
        source: { description },
      };
      await expect(site.render('Text.', options)).resolves.toBe(expected);
      await expect(site.run('Text.', options)).resolves.toMatchObject({
        doc: { description: 'Use `x`.' },
      });
    });

    it('derives a description from a top-level paragraph only', async () => {
      await expect(
        site.run('> Nested paragraph.\n\nTop-level paragraph.')
      ).resolves.toMatchObject({
        doc: { description: 'Top-level paragraph.' },
      });
    });
  });

  it('keeps content in memory for llms-full.txt when files are disabled', async () => {
    await expect(
      site.run('Text.', { markdown: { enableFiles: false } })
    ).resolves.toEqual({
      kind: 'source',
      dependencies: [],
      doc: {
        routePath: '/docs/source',
        htmlPath: 'docs/source/index.html',
        title: 'Source title',
        description: 'Text.',
        processingBackend: 'source',
      },
    });
  });
});
