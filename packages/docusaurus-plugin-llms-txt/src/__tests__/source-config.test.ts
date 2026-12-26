/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */
import { getConfig } from '../config';

describe('options for pages with a Markdown source', () => {
  it('keeps components without a rule by default', () => {
    expect(getConfig({ markdown: {} }).markdown).toMatchObject({
      unknownComponents: 'keep',
    });
  });

  it.each([
    { contentSource: 'source' },
    { source: {} },
    { components: { X: 'skip' } },
    { components: { X: 'throw' } },
    { unknownComponents: 'fallback' },
    { renderPage: 'x' },
    { routeRules: [{ route: '/a', contentSource: 'html' }] },
  ])('rejects %j', (markdown) => {
    expect(() => getConfig({ markdown } as never)).toThrow();
  });

  it('accepts every documented option', () => {
    const markdown = {
      components: { A: () => null, B: 'unwrap', C: 'remove', D: 'keep' },
      unknownComponents: 'throw',
      mdxRemarkPlugins: [() => undefined, [() => undefined, { a: 1 }]],
      aliases: { '@snippets': '../snippets' },
      renderPage: () => undefined,
      transformOutput: (text: string) => text,
    };
    const afterExport = (): void => undefined;
    expect(
      getConfig({ markdown, llmsTxt: false, afterExport } as never)
    ).toMatchObject({ markdown, llmsTxt: false, afterExport });
  });
});
