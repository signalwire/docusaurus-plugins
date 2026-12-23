/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import path from 'path';

import { DEFAULT_PARSE_FRONT_MATTER } from '@docusaurus/utils';
import fs from 'fs-extra';
import rehypeParse from 'rehype-parse';
import { unified } from 'unified';

import { LLMS_IGNORE_TAG, LLMS_ONLY_TAG } from '../constants';
import { getErrorMessage } from '../errors';
import { originalParseFrontMatter } from './front-matter';
import { findMarkers, mayHaveMarkers } from './html-markers';
import { loadMarkedFile } from './site-files';

import type { SourceProcessor } from '../transformation/source-file-processor';
import type { CachedRouteInfo, Logger, MdastNode } from '../types';
import type { Marker, VisibilitySettings } from './hide';
import type { LlmsOnlyContent, LlmsOnlyFill } from './html-markers';
import type { LoadedTaggedFile, TaggedSources } from './site-files';
import type { Root } from 'hast';

/** The Markdown of a page cannot be right without what its tags stand for. */
export class PageVisibilityError extends Error {}

/** The tags of a built page. */
export interface PageVisibility extends LlmsOnlyContent {
  /** Files that decide the content, relative to the site directory. */
  readonly dependencies: readonly string[];
}

/** Read what the markers of a built page stand for from the source files. */
export async function loadPageVisibility(
  ...args: Parameters<typeof readPageVisibility>
): Promise<PageVisibility | undefined> {
  try {
    return await readPageVisibility(...args);
  } catch (error) {
    throw new PageVisibilityError(getErrorMessage(error));
  }
}

async function readPageVisibility(
  html: string,
  route: CachedRouteInfo,
  options: {
    readonly sources: TaggedSources;
    readonly logger: Logger;
    readonly settings: VisibilitySettings;
    readonly sourceProcessor: () => SourceProcessor;
  }
): Promise<PageVisibility | undefined> {
  const { sources, settings } = options;
  const sourcePath = path.resolve(settings.siteDir, route.sourceFilePath ?? '');
  const [ownId] =
    [...sources.byId].find(([, filePath]) => filePath === sourcePath) ?? [];
  if (ownId && !html.includes(`-${ownId}-`)) {
    throw new Error(
      `the page renders none of the places that have visibility tags in ${route.sourceFilePath ?? ''}`
    );
  }
  if (!mayHaveMarkers(html)) {
    return undefined;
  }
  const markers = findMarkers(unified().use(rehypeParse).parse(html) as Root);
  if (markers.length === 0) {
    return undefined;
  }

  if (ownId) {
    warnAboutMissing(
      markers.filter(({ fileId }) => fileId === ownId),
      await loadMarkedFile(ownId, sources, settings),
      route,
      options
    );
  }

  const fills = new Map<string, LlmsOnlyFill[]>();
  const definitions: MdastNode[] = [];
  const dependencies = new Set<string>();
  const footnoteLabels = new Set<string>();
  const fileIds = new Set(
    markers.filter(({ kind }) => kind === 'only').map(({ fileId }) => fileId)
  );
  for (const id of fileIds) {
    const {
      path: filePath,
      text,
      file,
    } = await loadMarkedFile(id, sources, settings);
    const { content, ...rest } = await options
      .sourceProcessor()
      .processLlmsOnly(route, filePath, footnoteLabels);
    const regions = file.regions.filter(({ tag }) => tag === LLMS_ONLY_TAG);
    const relativePath = path.relative(settings.siteDir, filePath);
    if (content.length !== regions.length) {
      throw new Error(
        `${relativePath} has ${regions.length} <llms-only> tags, but ${content.length} after markdown.preprocessor changed it`
      );
    }
    // Line ends around a tag are in the HTML, unlike some of the spaces.
    const isSpace = (at: number): boolean => /^[\t ]$/.test(text.charAt(at));
    const isBlank = (at: number): boolean => /^\s$/.test(text.charAt(at));
    fills.set(
      id,
      regions.map((region, index) => ({
        inline: content[index]?.inline ?? false,
        nodes: content[index]?.nodes ?? [],
        spaceBefore: isSpace(region.start - 1) || isBlank(region.contentStart),
        spaceAfter: isSpace(region.end) || isBlank(region.contentEnd - 1),
      }))
    );
    definitions.push(...rest.footnotes);
    [relativePath, ...rest.dependencies].forEach((item) =>
      dependencies.add(item)
    );
  }
  return {
    fills,
    definitions,
    dependencies: [...dependencies].sort(),
    keepDescription: await hasOwnDescription(route, settings),
  };
}

/** Say which tags of a page's file have no effect on its Markdown. */
function warnAboutMissing(
  markers: readonly Marker[],
  { text, file }: LoadedTaggedFile,
  route: CachedRouteInfo,
  { logger }: { readonly logger: Logger }
): void {
  const present = new Set(
    markers.map(({ kind, index }) => `${kind === 'only'}-${index}`)
  );
  const counts = { [LLMS_ONLY_TAG]: 0, [LLMS_IGNORE_TAG]: 0 };
  for (const { tag, start } of file.regions) {
    const index = counts[tag];
    counts[tag] += 1;
    if (!present.has(`${tag === LLMS_ONLY_TAG}-${index}`)) {
      const line = text.slice(0, start).split('\n').length;
      logger.warn(
        `${route.path}: <${tag}> at ${route.sourceFilePath ?? ''}:${line} has no effect on the Markdown, because the page does not render the place it is in`
      );
    }
  }
}

async function hasOwnDescription(
  route: CachedRouteInfo,
  settings: VisibilitySettings
): Promise<boolean> {
  if (!/\.mdx?$/i.test(route.sourceFilePath ?? '')) {
    return true;
  }
  const filePath = path.resolve(settings.siteDir, route.sourceFilePath ?? '');
  const { frontMatter } = await originalParseFrontMatter(settings.markdown)({
    filePath,
    fileContent: await fs.readFile(filePath, 'utf8'),
    defaultParseFrontMatter: DEFAULT_PARSE_FRONT_MATTER,
  });
  return Boolean(frontMatter.description);
}
