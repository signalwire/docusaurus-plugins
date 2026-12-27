/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */
import { cachedRoute, createTestSite } from './source-test-site';

import type { TestSite } from './source-test-site';

/** An image that differs from others by its description. */
const image = (description: string): string =>
  `<svg width="9" height="9"><desc>${description}</desc></svg>`;

describe('exported page', () => {
  let site: TestSite;

  beforeEach(async () => {
    site = await createTestSite();
  });
  afterEach(() => site.remove());

  const subPath = { siteConfig: { baseUrl: '/base/' } };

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

    it('leaves a link to an unknown source file as the site has it', async () => {
      await expect(site.render('[x](./missing.mdx)')).resolves.toContain(
        '[x](/docs/missing.mdx)'
      );
    });

    it('prefers the file next to the page over one with the same name', async () => {
      const files = ['docs/a/setup.mdx', 'docs/b/setup.mdx', 'docs/setup.mdx'];
      const markdown = await site.render(
        '[near](./setup.mdx) [bare](setup.mdx) [up](../setup.mdx) [other](../b/setup.mdx) [root](/setup.mdx)',
        {
          sourceFilePath: 'docs/a/page.mdx',
          routePath: '/docs/a/page',
          routes: files.map((file) =>
            cachedRoute(`/${file.replace('.mdx', '')}`, {
              sourceFilePath: file,
            })
          ),
        }
      );
      expect(markdown).toContain(
        '[near](/docs/a/setup.md) [bare](/docs/a/setup.md) [up](/docs/setup.md) [other](/docs/b/setup.md) [root](/docs/setup.md)'
      );
    });
  });

  describe('assets', () => {
    it('links local images to their built copy', async () => {
      await site.write('docs/logo one.png', image('first'));
      await site.write(
        'build/assets/images/logo one-0123456789abcdef.png',
        image('x')
      );
      await site.write(
        'build/assets/images/logo one-fedcba9876543210.png',
        image('first')
      );
      await expect(
        site.render('![Logo](./logo%20one.png)', subPath)
      ).resolves.toContain(
        '![Logo](</base/assets/images/logo one-fedcba9876543210.png>)'
      );
    });

    it('resolves files in a static directory', async () => {
      await site.write('static/img/a.png', image('a'));
      const markdown = await site.render(
        '![A](/img/a.png) ![A](@site/static/img/a.png) ![B](/img/unknown.png)',
        subPath
      );
      expect(markdown).toContain(
        '![A](/base/img/a.png) ![A](/base/img/a.png) ![B](/img/unknown.png)'
      );
    });

    it('keeps the description of a small image that the build inlined', async () => {
      await site.write('docs/icon.png', image('small'));
      await expect(
        site.render('A ![star](./icon.png) icon.')
      ).resolves.toContain('A star icon.');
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
      expect(result).toMatchObject({ title: 'Heading code' });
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

    it('takes the description from the front matter', async () => {
      await expect(
        site.run('Text.', {
          frontMatter: { title: 'T', description: 'Use `x`.' },
        })
      ).resolves.toMatchObject({ description: 'Use `x`.' });
    });

    it('derives a description from a top-level paragraph only', async () => {
      await expect(
        site.run('> Nested paragraph.\n\nTop-level paragraph.')
      ).resolves.toMatchObject({
        description: 'Top-level paragraph.',
      });
    });
  });

  it('reads only title and description when nothing needs the Markdown', async () => {
    await expect(
      site.run('Text.', { markdown: { enableFiles: false } })
    ).resolves.toEqual({
      routePath: '/docs/source',
      htmlPath: 'docs/source/index.html',
      title: 'Source title',
      description: 'Text.',
      processingBackend: 'source',
    });
  });
});
