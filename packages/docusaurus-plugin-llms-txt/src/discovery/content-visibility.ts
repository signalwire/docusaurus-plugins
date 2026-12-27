/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import {
  DOCUSAURUS_BLOG_PLUGIN,
  DOCUSAURUS_DOCS_PLUGIN,
  DOCUSAURUS_PAGES_PLUGIN,
} from '../constants.js';

import type { LoadedPlugin } from '@docusaurus/types';

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null;
}

const recordsIn = (value: unknown): UnknownRecord[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

/** Metadata of every page that an official content plugin loaded. */
function pageMetadata(
  pluginName: string,
  content: unknown
): readonly UnknownRecord[] {
  switch (pluginName) {
    case DOCUSAURUS_DOCS_PLUGIN:
      return isRecord(content)
        ? recordsIn(content.loadedVersions).flatMap(({ docs }) =>
            recordsIn(docs)
          )
        : [];
    case DOCUSAURUS_BLOG_PLUGIN:
      return isRecord(content)
        ? recordsIn(recordsIn(content.blogPosts).map((post) => post.metadata))
        : [];
    case DOCUSAURUS_PAGES_PLUGIN:
      return recordsIn(content);
    default:
      return [];
  }
}

/**
 * Collect route paths for content Docusaurus marks as unlisted.
 *
 * Docusaurus stores this flag in each official content plugin's loaded
 * metadata, not in the route config exposed to postBuild.
 * @internal
 */
export function collectUnlistedRoutePaths(
  plugins: readonly LoadedPlugin[]
): Set<string> {
  return new Set(
    plugins
      .flatMap(({ name, content }) => pageMetadata(name, content))
      .filter(({ unlisted }) => unlisted === true)
      .map(({ permalink }) => permalink)
      .filter((permalink) => typeof permalink === 'string')
  );
}

/**
 * Collect the Markdown source of every page, as `@site/...` paths.
 * @internal
 */
export function collectSourceFiles(
  allContent: Readonly<Record<string, Readonly<Record<string, unknown>>>>
): string[] {
  return Object.entries(allContent)
    .flatMap(([name, instances]) =>
      Object.values(instances).flatMap((content) => pageMetadata(name, content))
    )
    .map(({ source }) => source)
    .filter(
      (source): source is string =>
        typeof source === 'string' && /\.mdx?$/i.test(source)
    );
}
