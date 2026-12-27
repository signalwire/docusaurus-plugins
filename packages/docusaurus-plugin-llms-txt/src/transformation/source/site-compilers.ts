/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import path from 'path';

import {
  aliasedSitePath,
  getContentPathList,
  getPluginI18nPath,
  resolveMarkdownLinkPathname,
} from '@docusaurus/utils';

import { createMdxCompiler } from './mdx-compiler.js';
import { markdownForAgents } from '../../llms-tags.js';

import type { MdxCompiler, MdxCompilerOptions } from './mdx-compiler.js';
import type { SiteBuild, SiteConfig } from '../../types/index.js';
import type { LoadedPlugin } from '@docusaurus/types';

type ContentPaths = Parameters<
  typeof resolveMarkdownLinkPathname
>[1]['contentPaths'];

export interface SiteCompilers {
  /** The compiler of the plugin whose content directory has the file. */
  readonly forFile: (_filePath: string) => MdxCompiler;
  /** The compiler of the plugin that made a route. */
  readonly forRoute: (_routePath: string) => MdxCompiler;
  /** How to write the syntax that the site's remark plugins add. */
  readonly toMarkdownExtensions: readonly unknown[];
}

const instanceKey = (name: string, id: unknown): string =>
  `${name} ${String(id ?? 'default')}`;

function contentPathsOf(
  plugin: LoadedPlugin,
  siteDir: string,
  localizationDir: string
): ContentPaths[] {
  const { loadedVersions } = (plugin.content ?? {}) as {
    loadedVersions?: ContentPaths[];
  };
  if (loadedVersions) {
    return loadedVersions;
  }
  const { path: contentPath, id } = plugin.options;
  return typeof contentPath === 'string'
    ? [
        {
          contentPath: path.resolve(siteDir, contentPath),
          contentPathLocalized: getPluginI18nPath({
            localizationDir,
            pluginName: plugin.name,
            pluginId: id,
          }),
        },
      ]
    : [];
}

/**
 * One compiler per content plugin instance, with the options that instance
 * was configured with, and one for files outside all content directories.
 */
export async function createSiteCompilers(
  siteDir: string,
  siteConfig: SiteConfig,
  build: SiteBuild = { plugins: [], routes: [], localizationDir: '' }
): Promise<SiteCompilers> {
  const shared = {
    siteDir,
    staticDirs: siteConfig.staticDirectories.map((dir) =>
      path.resolve(siteDir, dir)
    ),
    markdownConfig: markdownForAgents(siteConfig.markdown),
  };
  const permalinks = new Map<string, Map<string, string>>();
  const instanceOfRoute = new Map<string, string>();
  for (const { path: routePath, plugin, metadata } of build.routes) {
    const key = instanceKey(plugin.name, plugin.id);
    instanceOfRoute.set(routePath, key);
    const sources = permalinks.get(key) ?? new Map<string, string>();
    permalinks.set(key, sources);
    if (metadata?.sourceFilePath) {
      const file = path.resolve(siteDir, metadata.sourceFilePath);
      sources.set(aliasedSitePath(file, siteDir), routePath);
    }
  }

  const instances = await Promise.all(
    build.plugins
      .filter(({ name, options }) =>
        permalinks.has(instanceKey(name, options.id))
      )
      .map(async (plugin) => {
        const key = instanceKey(plugin.name, plugin.options.id);
        const contents = contentPathsOf(plugin, siteDir, build.localizationDir);
        const options = plugin.options as Partial<MdxCompilerOptions>;
        const isIn = (paths: ContentPaths, file: string): boolean =>
          getContentPathList(paths).some((dir) =>
            file.startsWith(dir + path.sep)
          );
        const compiler = await createMdxCompiler({
          ...shared,
          admonitions: options.admonitions ?? true,
          beforeDefaultRemarkPlugins: options.beforeDefaultRemarkPlugins,
          remarkPlugins: options.remarkPlugins,
          resolveMarkdownLink: ({ linkPathname, sourceFilePath }) =>
            resolveMarkdownLinkPathname(linkPathname, {
              sourceFilePath,
              siteDir,
              sourceToPermalink: permalinks.get(key) ?? new Map(),
              contentPaths: contents.find((paths) =>
                isIn(paths, sourceFilePath)
              ) ??
                contents[0] ?? {
                  contentPath: siteDir,
                  contentPathLocalized: undefined,
                },
            }),
        });
        return {
          key,
          compiler,
          has: (file: string): boolean =>
            contents.some((paths) => isIn(paths, file)),
        };
      })
  );
  // Docusaurus compiles Markdown from anywhere else with these options.
  const fallback = await createMdxCompiler({ ...shared, admonitions: true });

  return {
    forFile: (filePath) =>
      instances.find(({ has }) => has(filePath))?.compiler ?? fallback,
    forRoute: (routePath) =>
      instances.find(({ key }) => key === instanceOfRoute.get(routePath))
        ?.compiler ?? fallback,
    toMarkdownExtensions: [
      ...new Set(
        instances.flatMap(({ compiler }) => compiler.toMarkdownExtensions)
      ),
    ],
  };
}
