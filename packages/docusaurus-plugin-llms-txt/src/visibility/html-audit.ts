/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import path from 'path';

import fs from 'fs-extra';
import { select } from 'hast-util-select';
import pMap from 'p-map';
import rehypeParse from 'rehype-parse';
import { unified } from 'unified';

import { LLMS_IGNORE_TAG, LLMS_ONLY_TAG } from '../constants';
import { isLlmsOnly, visitTree } from './ast';
import { createTextFinder } from './find-texts';

import type { LoadedTaggedFile } from './site-files';
import type { TagRegion } from './tags';
import type { Element, Root } from 'hast';

/** Shorter texts are likely to be on a page for another reason. */
const MIN_TEXT_LENGTH = 24;

const BUILT_FILE = /\.(?:html?|[cm]?js)$/i;

/** A tag no loader has seen, as a compiled JSX call. */
const TAG_CALL = /["'](?<tag>llms-(?:only|ignore))["']\s*,\s*\{/;

/** The first tag of a page that is an element, not text in code. */
function findTagElement(html: string): string | undefined {
  if (!/<llms-(?:only|ignore)[\s/>]/i.test(html)) {
    return undefined;
  }
  const tree = unified().use(rehypeParse).parse(html) as Root;
  return (select(`${LLMS_ONLY_TAG}, ${LLMS_IGNORE_TAG}`, tree) as Element)
    ?.tagName;
}

async function listFiles(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        return listFiles(fullPath);
      }
      return entry.isFile() && BUILT_FILE.test(entry.name) ? [fullPath] : [];
    })
  );
  return nested.flat();
}

/** Parts of a text that look the same in Markdown, HTML and JavaScript. */
function comparableTexts(value: string): string[] {
  return (value.match(/\w[\w ,.:;()/-]*\w/g) ?? []).filter(
    (text) => text.length >= MIN_TEXT_LENGTH
  );
}

function hiddenTexts(region: TagRegion): string[] {
  const texts: string[] = [];
  visitTree(region.node, (node) => {
    if (typeof node.value === 'string' && !node.type.startsWith('mdx')) {
      texts.push(...comparableTexts(node.value));
    }
  });
  return texts;
}

/** Titles and descriptions of a page, which hold excerpts of its text. */
function metadataOf(html: string): string {
  return (html.match(/<title[^>]*>[^<]*|<meta\s[^>]*>/gi) ?? []).join('\n');
}

/** Every `<llms-only>`, also the ones inside `<llms-ignore>`. */
function onlyRegions(regions: readonly TagRegion[]): TagRegion[] {
  return regions.flatMap((region) =>
    isLlmsOnly(region.node) ? [region] : onlyRegions(region.regions)
  );
}

/**
 * Check all built pages and scripts, whether or not they get Markdown: a tag
 * that was not applied, or `<llms-only>` content that got in another way, must
 * never be published.
 */
export async function auditBuiltVisibility(options: {
  readonly outDir: string;
  readonly siteDir: string;
  readonly tagged: readonly LoadedTaggedFile[];
  /** Every Markdown file of the site. */
  readonly files: Iterable<string>;
}): Promise<void> {
  const { outDir, siteDir, tagged } = options;
  const blocks = tagged.flatMap(({ path: file, file: { regions } }) =>
    onlyRegions(regions).map((region) => ({ file, texts: hiddenTexts(region) }))
  );
  const allTexts = blocks.flatMap(({ texts }) => texts);

  // Text that is also visible somewhere is no sign of a leak.
  const visible = new Set<string>();
  if (allTexts.length > 0) {
    const find = createTextFinder(allTexts);
    const add = (text: string): void =>
      find(Buffer.from(text)).forEach((found) => visible.add(found));
    const hidden = new Map(tagged.map((item) => [item.path, item.file]));
    await pMap(
      options.files,
      async (file) => {
        const taggedFile = hidden.get(file);
        if (taggedFile) {
          add(taggedFile.hide('blank'));
        } else if (await fs.pathExists(file)) {
          add(await fs.readFile(file, 'utf8'));
        }
      },
      { concurrency: 20 }
    );
  }
  const secret = blocks
    .map(({ file, texts }) => ({
      file,
      texts: texts.filter((text) => !visible.has(text)),
    }))
    .filter(({ texts }) => texts.length > 0);
  const findSecret = createTextFinder(secret.flatMap(({ texts }) => texts));

  await pMap(
    await listFiles(outDir),
    async (builtFile) => {
      const data = await fs.readFile(builtFile);
      const name = path.relative(outDir, builtFile);
      const isHtml = /\.html?$/i.test(name);
      if (data.includes('llms-')) {
        const text = data.toString('utf8');
        const tag = isHtml
          ? findTagElement(text)
          : TAG_CALL.exec(text)?.groups?.tag;
        if (tag) {
          throw new Error(
            `${name} contains the tag <${tag}>, which only works in the Markdown files of the site.`
          );
        }
      }
      const found = findSecret(data);
      if (found.size === 0) {
        return;
      }
      const metadata = isHtml ? metadataOf(data.toString('utf8')) : '';
      const leak = secret.find(
        ({ texts }) =>
          texts.every((text) => found.has(text)) ||
          texts.some((text) => found.has(text) && metadata.includes(text))
      );
      if (leak) {
        throw new Error(
          `${name} contains <llms-only> content of ${path.relative(siteDir, leak.file)}: "${leak.texts[0] ?? ''}". A plugin or component may read the file by itself.`
        );
      }
    },
    { concurrency: 20 }
  );
}
