/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import path from 'path';

import { md5Hash } from '@docusaurus/utils';
import { toMarkdown } from 'mdast-util-to-markdown';

import { LLMS_ONLY_TAG } from '../constants';
import { definedKey, isLlmsOnly, referencedKey, visitTree } from './ast';
import { applyEdits, preprocessMapped } from './mapped-text';
import {
  assertNoTagsInCode,
  estreesOf,
  findRegions,
  mayHaveTags,
  TagError,
  visitEstree,
  withTagElements,
} from './tags';
import {
  createSourceParser,
  DEFAULT_ADMONITION_KEYWORDS,
  getSourceFormat,
} from '../transformation/source/parser';

import type { TextEdit } from './mapped-text';
import type { TagRegion } from './tags';
import type {
  SourceFormat,
  SourceParser,
} from '../transformation/source/parser';
import type { MdastNode, MdastRoot, SiteMarkdownConfig } from '../types';

export interface VisibilitySettings {
  readonly siteDir: string;
  readonly markdown: SiteMarkdownConfig | undefined;
  readonly admonitionKeywords: readonly string[];
}

/** One Markdown file with tags. */
export interface TaggedFile {
  /** Names this content of this file without giving away its path. */
  readonly id: string;
  /** Outermost tags in document order. Offsets are in the file's text. */
  readonly regions: readonly TagRegion[];
  /** The file as it is built into the site. */
  hide: (_mode: HideMode) => string;
}

/**
 * What takes the place of a tag:
 * - `'marker'`: an empty `<template>` with an id, read back from built HTML
 * - `'comment'`: an empty MDX expression, which renders nothing at all but
 *   keeps the text around it apart exactly as the tag did
 * - `'blank'`: nothing, for text that is not compiled
 */
export type HideMode = 'marker' | 'comment' | 'blank';

/** Start of the text after the front matter, by the rules of gray-matter. */
export function bodyStart(text: string): number {
  if (!text.startsWith('---') || text.charAt(3) === '-') {
    return 0;
  }
  const close = text.indexOf('\n---', 3);
  if (close < 0) {
    return text.length;
  }
  const end = close + '\n---'.length;
  return end + (/^\r?\n/.exec(text.slice(end, end + 2))?.[0].length ?? 0);
}

const parsers = new Map<boolean, SourceParser>();

function parserFor(markdown: SiteMarkdownConfig | undefined): SourceParser {
  const htmlComments = markdown?.mdx1Compat?.comments !== false;
  let parser = parsers.get(htmlComments);
  if (!parser) {
    parser = createSourceParser({ remarkPlugins: [], htmlComments });
    parsers.set(htmlComments, parser);
  }
  return parser;
}

/** Offset a parser error points at, if it says so. */
function errorOffset(error: unknown): number | undefined {
  const { place } = error as {
    place?: { offset?: number; start?: { offset?: number } };
  };
  return place?.start?.offset ?? place?.offset;
}

function withoutBom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

/** Names of a file's own declarations and imports used by a node. */
function usedNames(node: MdastNode): string[] {
  const names: string[] = [];
  if (node.type.startsWith('mdxJsx') && typeof node.name === 'string') {
    names.push(node.name.split('.')[0] ?? '');
  }
  for (const estree of estreesOf(node)) {
    visitEstree(estree, (item) => {
      if (item.type === 'Identifier' || item.type === 'JSXIdentifier') {
        names.push(String(item.name));
      }
    });
  }
  return names;
}

/**
 * Imports that only `<llms-only>` content uses go with it: bundlers would
 * otherwise ship the partials and components it names.
 */
function importEdits(
  root: MdastRoot,
  source: { text: string; toOriginal: (_offset: number) => number }
): TextEdit[] {
  const shown = new Set<string>();
  const hidden = new Set<string>();
  visitTree(root, (node, parents) => {
    if (node.type === 'mdxjsEsm') {
      for (const statement of node.data?.estree?.body ?? []) {
        if (statement.type !== 'ImportDeclaration') {
          visitEstree(statement, (item) => {
            if (item.type === 'Identifier' || item.type === 'JSXIdentifier') {
              shown.add(String(item.name));
            }
          });
        }
      }
      return;
    }
    const isHidden = parents.some(isLlmsOnly) || isLlmsOnly(node);
    usedNames(node).forEach((name) => (isHidden ? hidden : shown).add(name));
  });

  return root.children.flatMap((node): TextEdit[] => {
    if (node.type !== 'mdxjsEsm') {
      return [];
    }
    const statements = (node.data?.estree?.body ?? []) as {
      type: string;
      start: number;
      end: number;
      specifiers?: { local: { name: string } }[];
    }[];
    const kept = statements.filter(({ type, specifiers = [] }) => {
      const names = specifiers.map(({ local }) => local.name);
      return !(
        type === 'ImportDeclaration' &&
        names.length > 0 &&
        names.every((name) => hidden.has(name) && !shown.has(name))
      );
    });
    if (kept.length === statements.length) {
      return [];
    }
    return [
      {
        start: source.toOriginal(Number(node.position?.start?.offset)),
        end: source.toOriginal(Number(node.position?.end?.offset) - 1) + 1,
        text: kept
          .map(({ start, end }) => source.text.slice(start, end))
          .join('\n'),
      },
    ];
  });
}

/** Link definitions inside `<llms-only>` that the rest of the page uses. */
function keptDefinitions(root: MdastRoot): MdastNode[] {
  const shown = new Set<string>();
  const hidden = new Map<string, MdastNode>();
  const needed = new Set<string>();
  visitTree(root, (node, parents) => {
    const isHidden = parents.some(isLlmsOnly);
    const key = definedKey(node);
    if (key && !isHidden) {
      shown.add(key);
    } else if (key && !hidden.has(key)) {
      hidden.set(key, node);
    }
    const reference = isHidden ? undefined : referencedKey(node);
    if (reference) {
      needed.add(reference);
    }
  });
  return [...hidden]
    .filter(([key]) => needed.has(key) && !shown.has(key))
    .map(([, node]) => {
      if (node.type === 'footnoteDefinition') {
        throw new TagError(
          `footnote [^${String(node.label)}] is defined inside <${LLMS_ONLY_TAG}> but used outside it`,
          Number(node.position?.start?.offset ?? 0)
        );
      }
      return node;
    });
}

/**
 * Read the tags of a Markdown file. Returns undefined for a file without any,
 * and throws an error that names the file, line and column for tags that
 * cannot work.
 */
export function readTaggedFile(
  file: {
    readonly filePath: string;
    readonly text: string;
    readonly frontMatter: Readonly<Record<string, unknown>>;
    /** Where the front matter ends; found when left out. */
    readonly bodyStart?: number;
  },
  settings: VisibilitySettings
): TaggedFile | undefined {
  if (!mayHaveTags(file.text)) {
    return undefined;
  }
  const text = withoutBom(file.text);
  const { markdown, siteDir } = settings;
  const relativePath = path
    .relative(siteDir, file.filePath)
    .split(path.sep)
    .join('/');
  const start = file.bodyStart ?? bodyStart(text);
  const source = preprocessMapped(text.slice(start), markdown, [
    ...DEFAULT_ADMONITION_KEYWORDS,
    ...settings.admonitionKeywords,
  ]);
  /** Position in the file of an offset in the preprocessed body. */
  const toFile = (offset: number): number => start + source.toOriginal(offset);

  const fail = (error: unknown): Error => {
    const reason = error instanceof Error ? error.message : String(error);
    const pointAt = (offset: number): string => {
      const lines = text.slice(0, offset).split('\n');
      return `${lines.length}:${(lines.at(-1)?.length ?? 0) + 1}`;
    };
    const lineStarts = source.text
      .split('\n')
      .reduce<number[]>(
        (starts, line) => [...starts, (starts.at(-1) ?? 0) + line.length + 1],
        [0]
      );
    // Positions inside a message count from the start of the body.
    const message = reason.replace(
      /\b(?<line>\d+):(?<column>\d+)\b/g,
      (match, line, column) => {
        const lineStart = lineStarts[Number(line) - 1];
        return lineStart === undefined
          ? match
          : pointAt(toFile(lineStart + Number(column) - 1));
      }
    );
    const offset =
      error instanceof TagError ? error.offset : errorOffset(error);
    const place =
      offset === undefined
        ? /\b\d+:\d+\b/.exec(message)?.[0]
        : pointAt(toFile(offset));
    const hint = markdown?.preprocessor
      ? ' The tags are read before markdown.preprocessor changes the file.'
      : '';
    return new Error(
      `Cannot apply <llms-only> and <llms-ignore> in ${[relativePath, place].filter(Boolean).join(':')}: ${message}.${hint}`
    );
  };

  const parser = parserFor(markdown);
  const format = getSourceFormat(
    file.filePath,
    file.frontMatter,
    markdown?.format
  );
  let root: MdastRoot;
  let regions: TagRegion[];
  let definitions: MdastNode[];
  try {
    root = parser.parse(source.text, format);
    if (format === 'md') {
      root = withTagElements(root, source.text, (value) =>
        parser.parse(value, 'md')
      );
    } else {
      assertNoTagsInCode(root);
    }
    const toFileOffsets = (region: TagRegion): TagRegion => ({
      ...region,
      start: toFile(region.start),
      contentStart: toFile(region.contentStart - 1) + 1,
      contentEnd:
        region.contentEnd === region.contentStart
          ? toFile(region.contentStart - 1) + 1
          : toFile(region.contentEnd),
      end: toFile(region.end - 1) + 1,
      regions: region.regions.map(toFileOffsets),
    });
    regions = findRegions(root, source.text).map(toFileOffsets);
    definitions = keptDefinitions(root);
  } catch (error) {
    throw fail(error);
  }
  if (regions.length === 0) {
    return undefined;
  }

  const id = md5Hash(`${relativePath}\0${text}`).slice(0, 12);
  return {
    id,
    regions,
    hide: (mode) => {
      const edits: (TextEdit & { readonly isTag?: boolean })[] = importEdits(
        root,
        source
      ).map((edit) => ({
        ...edit,
        start: edit.start + start,
        end: edit.end + start,
      }));
      const counts = { only: 0, ignore: 0 };
      const replace = (
        region: TagRegion,
        from: number,
        to: number,
        marker: string | undefined
      ): void => {
        const separator =
          mode === 'comment' && format === 'mdx' && !region.inLabel
            ? '{/* */}'
            : '';
        const replacement =
          marker === undefined || mode !== 'marker'
            ? separator
            : markerElement(marker, format, region.inline);
        // An empty line would end the paragraph the tag is in.
        const lineEnd =
          replacement === '' &&
          region.inline &&
          /(?:^|\n)[\t ]*$/.test(text.slice(0, from))
            ? (/^[\t ]*\r?\n/.exec(text.slice(to))?.[0].length ?? 0)
            : 0;
        // A space at the end would be a character of the heading's id.
        const spaceBefore =
          region.inLabel &&
          region.tag === LLMS_ONLY_TAG &&
          /^[\t ]*(?:\]|\r?\n|$)/.test(text.slice(to))
            ? (/[\t ]*$/.exec(text.slice(0, from))?.[0].length ?? 0)
            : 0;
        edits.push({
          start: from - spaceBefore,
          end: to + lineEnd,
          text: replacement,
          isTag: region.inLabel || mode === 'blank' || format === 'md',
        });
      };
      const visit = (region: TagRegion, isIgnored: boolean): void => {
        if (region.tag === LLMS_ONLY_TAG) {
          const marker = isIgnored
            ? undefined
            : markerValue('only', id, counts.only);
          counts.only += isIgnored ? 0 : 1;
          replace(region, region.start, region.end, marker);
          return;
        }
        const index = isIgnored ? undefined : counts.ignore;
        counts.ignore += isIgnored ? 0 : 1;
        const marker = (side: 'start' | 'end'): string | undefined =>
          index === undefined ? undefined : markerValue(side, id, index);
        replace(region, region.start, region.contentStart, marker('start'));
        region.regions.forEach((inner) => visit(inner, true));
        if (region.end > region.contentEnd) {
          replace(region, region.contentEnd, region.end, marker('end'));
        }
      };
      regions.forEach((region) => visit(region, false));

      // One space is enough where a tag stood between two: headings turn
      // each into a character of their id.
      const collapsed = edits
        .sort((left, right) => left.start - right.start)
        .map((edit) =>
          edit.isTag &&
          /[\t ]/.test(text.charAt(edit.end)) &&
          (edit.start === 0 || /\s/.test(text.charAt(edit.start - 1)))
            ? { ...edit, end: edit.end + 1 }
            : edit
        );
      const hidden = applyEdits(text, collapsed).text;
      if (definitions.length === 0) {
        return hidden;
      }
      const lines = definitions.map((node) =>
        toMarkdown({ type: 'root', children: [node] } as never).trim()
      );
      return `${hidden.trimEnd()}\n\n${lines.join('\n')}\n`;
    },
  };
}

export type MarkerKind = 'only' | 'start' | 'end';

function markerElement(
  marker: string,
  format: SourceFormat,
  inline: boolean
): string {
  if (format === 'mdx') {
    return `<template data-llms="${marker}"/>`;
  }
  // CommonMark takes a line that starts with a processing instruction as an
  // HTML block, and parsers drop it. The element alone would get a paragraph
  // around it, and Docusaurus parses HTML comments on its own.
  return `${inline ? '' : '<?llms?>'}<template data-llms="${marker}"></template>`;
}

/** `data-llms` value: an opaque id, nothing about the page or the content. */
export function markerValue(
  kind: MarkerKind,
  fileId: string,
  index: number
): string {
  return `${kind}-${fileId}-${index}`;
}

export interface Marker {
  readonly kind: MarkerKind;
  readonly fileId: string;
  readonly index: number;
}

export function parseMarker(value: unknown): Marker | undefined {
  const match =
    /^(?<kind>only|start|end)-(?<fileId>[\da-f]+)-(?<index>\d+)$/.exec(
      String(value)
    );
  return match?.groups
    ? {
        kind: match.groups.kind as MarkerKind,
        fileId: match.groups.fileId ?? '',
        index: Number(match.groups.index),
      }
    : undefined;
}
