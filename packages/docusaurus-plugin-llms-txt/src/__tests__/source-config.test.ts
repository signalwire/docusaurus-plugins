/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */
import { getConfig } from '../config';
import { resolveContentSource } from '../config/route-rules';

import type { MarkdownOptions } from '../types';

describe('contentSource', () => {
  const configFor = (
    markdown: MarkdownOptions,
    sections?: { route: string }[]
  ) =>
    getConfig({
      markdown,
      llmsTxt: sections
        ? { sections: [{ id: 'docs', name: 'Docs', routes: sections }] }
        : {},
    });

  it("defaults to 'html' and logs fallbacks", () => {
    const { markdown } = getConfig({ markdown: {} });
    expect(markdown).toMatchObject({
      contentSource: 'html',
      source: {},
      onSourceFallback: 'log',
    });
    expect(resolveContentSource('/docs/a', getConfig({}))).toBe('html');
  });

  it('can be overridden per route by the most specific rule that sets it', () => {
    const config = configFor(
      {
        contentSource: 'source',
        routeRules: [
          { route: '/docs/**', contentSource: 'html' },
          { route: '/docs/api/**', contentSource: 'source' },
          { route: '/docs/api/old/**', contentSelectors: ['main'] },
        ],
      },
      [{ route: '/docs/**' }]
    );
    expect(resolveContentSource('/blog/a', config)).toBe('source');
    expect(resolveContentSource('/docs/a', config)).toBe('html');
    expect(resolveContentSource('/docs/api/a', config)).toBe('source');
    expect(resolveContentSource('/docs/api/old/a', config)).toBe('source');
  });

  it.each([
    { contentSource: 'mdx' },
    { experimentalSourceProcessing: true },
    { routeRules: [{ route: '/a', contentSource: 'x' }] },
    { onSourceFallback: 'error' },
    { source: { components: { X: 'skip' } } },
    { source: { unknownComponents: 'skip' } },
    { source: { unknown: 1 } },
  ])('rejects %j', (markdown) => {
    expect(() => getConfig({ markdown } as never)).toThrow();
  });

  it('accepts every documented source option', () => {
    const source = {
      components: { A: () => null, B: 'unwrap', C: 'remove' },
      unknownComponents: 'unwrap',
      renderPage: () => undefined,
      remarkPlugins: [() => undefined, [() => undefined, { a: 1 }]],
      transformOutput: (markdown: string) => markdown,
      titleHeading: false,
      description: 'paragraph',
      links: 'preserve',
      aliases: { '@snippets': '../snippets' },
      admonitionKeywords: ['release'],
      cacheKey: 'v1',
    };
    expect(
      getConfig({ markdown: { source } } as never).markdown?.source
    ).toEqual(source);
  });
});
