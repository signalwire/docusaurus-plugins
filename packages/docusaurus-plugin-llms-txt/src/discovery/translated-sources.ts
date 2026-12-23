/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import path from 'path';

import { getPluginI18nPath } from '@docusaurus/utils';

import {
  DOCUSAURUS_BLOG_PLUGIN,
  DOCUSAURUS_DOCS_PLUGIN,
  DOCUSAURUS_PAGES_PLUGIN,
} from '../constants';

import type { CachedRouteInfo } from '../types';
import type { LoadedPlugin } from '@docusaurus/types';

/** A content directory and the directory of its translations. */
type ContentDirs = readonly [original: string, translated: string];

function contentDirsOf(
  plugin: LoadedPlugin,
  siteDir: string,
  localizationDir: string
): ContentDirs[] {
  if (plugin.name === DOCUSAURUS_DOCS_PLUGIN) {
    const { loadedVersions = [] } = (plugin.content ?? {}) as {
      loadedVersions?: ReadonlyArray<{
        contentPath?: string;
        contentPathLocalized?: string;
      }>;
    };
    return loadedVersions.flatMap(({ contentPath, contentPathLocalized }) =>
      contentPath && contentPathLocalized
        ? [[contentPath, contentPathLocalized] as const]
        : []
    );
  }
  const { path: contentPath, id } = (plugin.options ?? {}) as {
    path?: unknown;
    id?: string;
  };
  const isKnown =
    plugin.name === DOCUSAURUS_BLOG_PLUGIN ||
    plugin.name === DOCUSAURUS_PAGES_PLUGIN;
  return isKnown && typeof contentPath === 'string'
    ? [
        [
          path.resolve(siteDir, contentPath),
          getPluginI18nPath({
            localizationDir,
            pluginName: plugin.name,
            pluginId: id,
          }),
        ],
      ]
    : [];
}

/**
 * On a translated site a page is built from either the original or the
 * translated file, and links may name it by its place in the other tree. Add
 * that second path to the routes, so that such links resolve as they do in
 * Docusaurus.
 * @internal
 */
export function addTranslatedSources(
  routes: readonly CachedRouteInfo[],
  plugins: readonly LoadedPlugin[],
  siteDir: string,
  localizationDir: string
): CachedRouteInfo[] {
  const dirs = plugins
    .flatMap((plugin) => contentDirsOf(plugin, siteDir, localizationDir))
    .flatMap(([original, translated]) => [
      [original, translated] as const,
      [translated, original] as const,
    ])
    // Content directories can be nested: the innermost one counts.
    .sort(([left], [right]) => right.length - left.length);
  return routes.map((route) => {
    if (!route.sourceFilePath) {
      return route;
    }
    const source = path.resolve(siteDir, route.sourceFilePath);
    const match = dirs.find(([from]) => source.startsWith(from + path.sep));
    return match
      ? {
          ...route,
          alternateSourcePath: path
            .relative(siteDir, match[1] + source.slice(match[0].length))
            .split(path.sep)
            .join('/'),
        }
      : route;
  });
}
