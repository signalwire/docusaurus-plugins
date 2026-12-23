/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import type { SiteMarkdownConfig } from '../types';

/** Replace the characters `start` to `end` of a text. */
export interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** A text made from another one that still knows where its parts came from. */
export interface MappedText {
  readonly text: string;
  /** Offset in the original of the character at this offset. */
  toOriginal: (_offset: number) => number;
}

/** Apply edits that are sorted and do not overlap. */
export function applyEdits(
  original: string,
  edits: readonly TextEdit[]
): MappedText {
  let text = '';
  let at = 0;
  const parts: { start: number; end: number; originalEnd: number }[] = [];
  for (const edit of edits) {
    text += original.slice(at, edit.start);
    const start = text.length;
    text += edit.text;
    parts.push({ start, end: text.length, originalEnd: edit.end });
    at = edit.end;
  }
  text += original.slice(at);
  return {
    text,
    toOriginal: (offset) => {
      const part = parts.filter(({ start }) => start <= offset).at(-1);
      return part ? part.originalEnd + Math.max(0, offset - part.end) : offset;
    },
  };
}

function editMatches(
  source: MappedText,
  pattern: RegExp,
  editsFor: (_match: RegExpMatchArray, _index: number) => TextEdit[]
): MappedText {
  const edits = [...source.text.matchAll(pattern)].flatMap((match) =>
    editsFor(match, match.index)
  );
  if (edits.length === 0) {
    return source;
  }
  const edited = applyEdits(source.text, edits);
  return {
    text: edited.text,
    toOriginal: (offset) => source.toOriginal(edited.toOriginal(offset)),
  };
}

/** Same pattern as `unwrapMdxCodeBlocks` in `@docusaurus/utils`. */
const mdxCodeBlock = (fence: string): RegExp =>
  new RegExp(
    `(?<open>(?:^|\\r?\\n)\\x20*${fence}\\x20*mdx-code-block\\r?\\n).*?(?<close>\\r?\\n\\x20*${fence})(?<rest>\\r?\\n|$)`,
    'gs'
  );

/**
 * The string transforms Docusaurus applies before MDX sees a file, with
 * offsets that lead back to the file. `markdown.preprocessor` is a function of
 * the site, so it cannot be followed and is left out.
 */
export function preprocessMapped(
  original: string,
  config: SiteMarkdownConfig | undefined,
  admonitionKeywords: readonly string[]
): MappedText {
  let result: MappedText = {
    text: original,
    toOriginal: (offset) => offset,
  };
  for (const fence of ['```', '````']) {
    result = editMatches(result, mdxCodeBlock(fence), (match, index) => {
      const { open = '', close = '', rest = '' } = match.groups ?? {};
      const newline = /^\r?\n/.exec(open)?.[0].length ?? 0;
      const end = index + match[0].length - rest.length;
      return [
        { start: index + newline, end: index + open.length, text: '' },
        { start: end - close.length, end, text: '' },
      ];
    });
  }
  if (config?.mdx1Compat?.headingIds !== false) {
    result = editMatches(result, /(?:^|\n)#{1,6}(?!#).*/g, ([line], index) => {
      const at = line.indexOf('{#');
      return at < 0 || line.charAt(at - 1) === '\\'
        ? []
        : [{ start: index + at, end: index + at, text: '\\' }];
    });
  }
  if (
    config?.mdx1Compat?.admonitions !== false &&
    admonitionKeywords.length > 0
  ) {
    const pattern = new RegExp(
      `^(?<head>(?:> ?)*(?: +|\\t+)?:{3,}(?:${admonitionKeywords.join('|')})) +.*$`,
      'gm'
    );
    result = editMatches(result, pattern, (match, index) => {
      const start = index + (match.groups?.head?.length ?? 0);
      const end = index + match[0].length;
      const spaces = /^ +/.exec(match[0].slice(start - index))?.[0].length ?? 0;
      return [
        { start, end: start + spaces, text: '[' },
        { start: end, end, text: ']' },
      ];
    });
  }
  return result;
}
