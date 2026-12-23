/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { DEFAULT_PARSE_FRONT_MATTER } from '@docusaurus/utils';

import { readTaggedFile } from './hide';

import type { VisibilitySettings } from './hide';
import type { SiteMarkdownConfig } from '../types';

type ParseFrontMatter = NonNullable<SiteMarkdownConfig['parseFrontMatter']>;

/** The site's own hook, on the function that takes its place. */
const ORIGINAL = Symbol.for('docusaurus-plugin-llms-txt.parseFrontMatter');

/** The site's `parseFrontMatter`, which returns the file as it was written. */
export function originalParseFrontMatter(
  markdown: SiteMarkdownConfig | undefined
): ParseFrontMatter {
  const parse = markdown?.parseFrontMatter ?? DEFAULT_PARSE_FRONT_MATTER;
  return (parse as { [ORIGINAL]?: ParseFrontMatter })[ORIGINAL] ?? parse;
}

/**
 * Docusaurus reads titles, descriptions, blog excerpts and reading times from
 * the files themselves, long before a bundler sees them. Every content plugin
 * does that through `markdown.parseFrontMatter`, so that is where the tags
 * have to be applied for these texts.
 */
export function hideFromMetadata(
  markdown: SiteMarkdownConfig | undefined,
  settings: VisibilitySettings
): void {
  if (!markdown) {
    return;
  }
  const original = originalParseFrontMatter(markdown);
  const parseFrontMatter: ParseFrontMatter = async (params) => {
    const result = await original(params);
    try {
      const hidden = readTaggedFile(
        {
          filePath: params.filePath,
          text: result.content,
          frontMatter: result.frontMatter,
          bodyStart: 0,
        },
        settings
      )?.hide('blank');
      return hidden === undefined
        ? result
        : { ...result, content: hidden.trim() };
    } catch {
      // The bundler reports the same problem, with the right line numbers.
      return result;
    }
  };
  Object.assign(parseFrontMatter, { [ORIGINAL]: original });
  (markdown as { parseFrontMatter: ParseFrontMatter }).parseFrontMatter =
    parseFrontMatter;
}
