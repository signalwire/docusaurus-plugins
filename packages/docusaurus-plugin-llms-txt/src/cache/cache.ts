/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import path from 'path';

import { CACHE_FILENAME, CACHE_SCHEMA_VERSION } from '../constants.js';
import { CacheIO } from './cache-io.js';
import { isCachedRouteValid, calcConfigHash } from './cache-validation.js';
import { getMarkdownConfig } from '../config/index.js';
import { getEffectiveConfigForRoute } from '../config/route-rules.js';
import { classifyRoute } from '../discovery/content-classifier.js';
import { routePathToHtmlPath } from '../discovery/route-filter.js';
import { PathManager, htmlPathToMdPath } from '../filesystem/paths.js';

import type {
  DocInfo,
  PluginOptions,
  CachedRouteInfo,
  CacheSchema,
} from '../types/index.js';
import type { RouteConfig, PluginRouteConfig } from '@docusaurus/types';

/**
 * Simplified cache management service
 * @internal
 */
export class CacheManager {
  private pathManager: PathManager;
  private cacheIO: CacheIO;
  private siteConfig?: { baseUrl: string; trailingSlash?: boolean };
  private config: PluginOptions;

  constructor(
    siteDir: string,
    generatedFilesDir: string,
    config: PluginOptions,
    logger: { warn: (_msg: string) => void },
    outDir?: string,
    siteConfig?: { baseUrl: string; trailingSlash?: boolean }
  ) {
    this.pathManager = new PathManager(siteDir, config, outDir);
    this.siteConfig = siteConfig;
    this.config = config;
    const cacheDir = path.join(generatedFilesDir, 'docusaurus-plugin-llms-txt');
    const cachePath = path.join(cacheDir, CACHE_FILENAME);
    this.cacheIO = new CacheIO(cachePath, logger);
  }

  /** Load cache from disk */
  async loadCache(): Promise<CacheSchema> {
    return this.cacheIO.loadCache();
  }

  /** Save cache to disk */
  async saveCache(cache: CacheSchema): Promise<void> {
    return this.cacheIO.saveCache(cache);
  }

  /** Check if cached route is still valid using focused validation */
  async isCachedRouteValid(
    cachedRoute: CachedRouteInfo,
    currentConfig: PluginOptions
  ): Promise<boolean> {
    return isCachedRouteValid(
      cachedRoute,
      currentConfig,
      this.pathManager.directories
    );
  }

  /** Check if cached routes are available */
  hasCachedRoutes(cache: CacheSchema): boolean {
    return cache.routes?.length > 0;
  }

  /** Check if the cached configuration matches the current configuration */
  isCacheConfigValid(
    cache: CacheSchema,
    currentConfig: PluginOptions
  ): boolean {
    return cache.configHash === calcConfigHash(currentConfig);
  }

  /** Calculate configuration hash */
  calcConfigHash(options: Partial<PluginOptions>): string {
    return calcConfigHash(options);
  }

  /** Create cached route info from routes with metadata for filtering */
  createCachedRouteInfo(
    routes: RouteConfig[],
    unlistedRoutePaths: ReadonlySet<string> = new Set()
  ): CachedRouteInfo[] {
    const cachedRoutes = routes.map((route) => {
      // Safe access to route properties - cast to access plugin info
      const pluginName = (route as PluginRouteConfig).plugin?.name;
      const isGeneratedIndex =
        route.props &&
        typeof route.props === 'object' &&
        'categoryGeneratedIndex' in route.props;
      const isVersioned =
        '__docusaurus_isVersioned' in route
          ? (route as RouteConfig & { __docusaurus_isVersioned?: boolean })
              .__docusaurus_isVersioned
          : undefined;

      const baseInfo = {
        path: route.path,
        htmlPath: routePathToHtmlPath(
          route.path,
          this.siteConfig?.trailingSlash,
          this.siteConfig?.baseUrl ?? '/'
        ),
        sourceFilePath: route.metadata?.sourceFilePath,
      };

      const pluginInfo = pluginName ? { plugin: pluginName } : ({} as const);

      // Extract metadata for cache-based filtering
      const metadata = {
        contentType: classifyRoute(route as PluginRouteConfig),
        isVersioned,
        isGeneratedIndex,
        isUnlisted: unlistedRoutePaths.has(route.path),
      };

      // Resolve content selectors for this route
      const effectiveConfig = getEffectiveConfigForRoute(
        route.path,
        this.config
      );

      // Get content selectors from effective config (route-specific or
      // base config). If effectiveConfig has explicit contentSelectors,
      // use them. Otherwise, use markdown config contentSelectors.
      const markdownConfig = getMarkdownConfig(this.config);
      const contentSelectors =
        effectiveConfig.contentSelectors ?? markdownConfig.contentSelectors;

      return {
        ...baseInfo,
        ...pluginInfo,
        ...metadata,
        contentSelectors,
      } satisfies CachedRouteInfo;
    });

    return cachedRoutes;
  }

  /** Update cached route info with processing results */
  updateCachedRouteWithDoc(
    cachedRoute: CachedRouteInfo,
    doc: DocInfo,
    hash: string,
    enableFiles: boolean
  ): CachedRouteInfo {
    const baseUpdate = {
      ...cachedRoute,
      hash,
      title: doc.title,
      description: doc.description,
      processingBackend: doc.processingBackend,
    };

    if (enableFiles && doc.markdownFile) {
      return { ...baseUpdate, markdownFile: doc.markdownFile };
    } else if (enableFiles && cachedRoute.htmlPath) {
      const mdPath = htmlPathToMdPath(
        cachedRoute.htmlPath,
        this.pathManager.directories.mdOutDir
      );
      const relativeMdPath = this.pathManager.getRelativeMarkdownPath(mdPath);
      return { ...baseUpdate, markdownFile: relativeMdPath };
    }

    return baseUpdate;
  }

  /** Convert cached route info to DocInfo for processing */
  cachedRouteToDocInfo(cachedRoute: CachedRouteInfo): DocInfo | null {
    if (!cachedRoute.htmlPath || !cachedRoute.title) {
      return null;
    }

    const baseDocInfo = {
      routePath: cachedRoute.path,
      htmlPath: cachedRoute.htmlPath,
      title: cachedRoute.title,
      description: cachedRoute.description ?? '',
      processingBackend: cachedRoute.processingBackend,
    };

    const markdownInfo = cachedRoute.markdownFile
      ? { markdownFile: cachedRoute.markdownFile }
      : {};

    return { ...baseDocInfo, ...markdownInfo } satisfies DocInfo;
  }

  /** Update cache with processed routes and save to disk */
  async updateCacheWithRoutes(
    config: PluginOptions,
    cachedRoutes: CachedRouteInfo[]
  ): Promise<void> {
    const updatedCache = {
      schemaVersion: CACHE_SCHEMA_VERSION,
      configHash: calcConfigHash(config),
      routes: cachedRoutes,
    };

    await this.saveCache(updatedCache);
  }

  /** Get cache file information for debugging */
  getCacheInfo(): { dir: string; path: string } {
    return this.cacheIO.getCacheInfo();
  }
}

export default CacheManager;
