/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { calcConfigHash } from '../cache/cache-validation';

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
      markdown: { enableFiles: true },
      llmsTxt: { siteTitle: 'First' },
    });
    const second = calcConfigHash({
      markdown: { enableFiles: false },
      llmsTxt: { siteTitle: 'Second' },
    });

    expect(first).not.toBe(second);
  });

  it('changes with the code of a component rule', () => {
    expect(
      calcConfigHash({ markdown: { components: { X: () => 'a' } } })
    ).not.toBe(calcConfigHash({ markdown: { components: { X: () => 'b' } } }));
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
