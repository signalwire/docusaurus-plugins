/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { calcConfigHash } from '../cache/cache-validation';

import type { SourceOptions } from '../types';

jest.mock('../config', () => ({
  getMarkdownConfig: jest.fn(),
}));

describe('calcConfigHash', () => {
  it('is stable across object key order', () => {
    expect(
      calcConfigHash({
        markdown: { enableFiles: true, relativePaths: false },
      })
    ).toBe(
      calcConfigHash({
        markdown: { relativePaths: false, enableFiles: true },
      })
    );
  });

  it('changes when nested output options change', () => {
    const first = calcConfigHash({
      markdown: { contentSource: 'html' },
      llmsTxt: { siteTitle: 'First' },
    });
    const second = calcConfigHash({
      markdown: { contentSource: 'source' },
      llmsTxt: { siteTitle: 'Second' },
    });

    expect(first).not.toBe(second);
  });

  it('changes with source.cacheKey and with the code of a handler', () => {
    const hash = (source: SourceOptions): string =>
      calcConfigHash({ markdown: { contentSource: 'source', source } });

    expect(hash({ cacheKey: 'a' })).not.toBe(hash({ cacheKey: 'b' }));
    expect(hash({ components: { X: () => 'a' } })).not.toBe(
      hash({ components: { X: () => 'b' } })
    );
  });

  it('handles circular plugin options without crashing', () => {
    const circular: Record<string, unknown> = { depth: 2 };
    circular.self = circular;

    expect(() =>
      calcConfigHash({
        markdown: {
          remarkPlugins: [[() => undefined, circular]],
        },
      })
    ).not.toThrow();
  });

  it('handles bigint values nested in plugin options', () => {
    expect(() =>
      calcConfigHash({
        markdown: {
          remarkPlugins: [
            [() => undefined, { value: BigInt('9007199254740993') }],
          ],
        },
      })
    ).not.toThrow();
  });
});
