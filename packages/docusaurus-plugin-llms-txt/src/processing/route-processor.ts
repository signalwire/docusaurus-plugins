/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import path from 'path';

import fs from 'fs-extra';
import pMap from 'p-map';

import { analyzeProcessingContext } from './processing-context.js';
import { validateRoutesForProcessing } from './route-validator.js';
import { validateCliContext } from '../cache/cache-strategy.js';
import { hashFile } from '../cache/cache-validation.js';
import { CacheManager } from '../cache/cache.js';
import { getMarkdownConfig } from '../config/index.js';
import { ERROR_MESSAGES } from '../constants.js';
import { getErrorMessage } from '../errors/index.js';
import { UnhandledTagError } from '../llms-tags.js';
import { createPageExporter } from '../transformation/page-exporter.js';

import type { PageExporter } from '../transformation/page-exporter.js';
import type {
  DocInfo,
  PluginOptions,
  Logger,
  CachedRouteInfo,
  CacheSchema,
  SiteBuild,
  SiteConfig,
} from '../types/index.js';
import type { RouteConfig } from '@docusaurus/types';

/**
 * Type guard to check if a route is a complete RouteConfig
 */
function isCompleteRouteConfig(
  route: RouteConfig | Partial<RouteConfig>
): route is RouteConfig {
  return 'component' in route && typeof route.component === 'string';
}

/**
 * Process a single route with error handling
 */
async function processSingleRoute(
  cachedRoute: CachedRouteInfo,
  config: PluginOptions,
  docsDir: string,
  logger: Logger,
  exporter: PageExporter,
  cacheManager: CacheManager
): Promise<{ doc?: DocInfo; updatedCachedRoute?: CachedRouteInfo }> {
  if (!cachedRoute.htmlPath) {
    logger.debug(`No HTML path for route: ${cachedRoute.path}`);
    return {};
  }

  try {
    const doc = await exporter.exportPage(cachedRoute);
    const updatedCachedRoute = cacheManager.updateCachedRouteWithDoc(
      cachedRoute,
      doc,
      doc.processingBackend === 'html'
        ? await hashFile(path.join(docsDir, cachedRoute.htmlPath))
        : '',
      getMarkdownConfig(config).enableFiles
    );
    logger.debug(`Processed route: ${cachedRoute.path}`);
    return { doc, updatedCachedRoute };
  } catch (error) {
    if (error instanceof UnhandledTagError) {
      throw error;
    }
    logger.reportRouteError(
      ERROR_MESSAGES.ROUTE_PROCESSING_FAILED(
        cachedRoute.path,
        getErrorMessage(error)
      )
    );
    return {};
  }
}

/**
 * Simplified route processing using focused modules
 */
async function processRoutesStream(
  routes: RouteConfig[],
  generatedFilesDir: string,
  outDir: string,
  siteDir: string,
  options: PluginOptions,
  logger: Logger,
  siteConfig: SiteConfig,
  build: SiteBuild | undefined,
  existingCachedRoutes?: CachedRouteInfo[],
  useCache = true
): Promise<{ docs: DocInfo[]; cachedRoutes: CachedRouteInfo[] }> {
  // Setup cache and directories
  const cacheManager = new CacheManager(
    siteDir,
    generatedFilesDir,
    options,
    logger,
    outDir,
    siteConfig
  );
  // Check if existing cached routes have contentSelectors field
  // If not, we need to regenerate them to include the new field
  const needsRegeneration =
    existingCachedRoutes &&
    existingCachedRoutes.some((route) => !route.contentSelectors);
  const unlistedRoutePaths = new Set(
    existingCachedRoutes
      ?.filter((route) => route.isUnlisted)
      .map((route) => route.path)
  );

  const cachedRoutes =
    existingCachedRoutes && !needsRegeneration
      ? existingCachedRoutes
      : cacheManager.createCachedRouteInfo(routes, unlistedRoutePaths);

  // Create route lookup table for link resolution
  const routeLookup = new Map<string, CachedRouteInfo>();
  for (const route of cachedRoutes) {
    routeLookup.set(route.path, route);
  }

  // Validate routes for processing
  const validatedRoutes = validateRoutesForProcessing(
    routes,
    cachedRoutes,
    options,
    logger
  );
  const exporter = await createPageExporter({
    config: options,
    siteConfig,
    build,
    siteDir,
    outDir,
    logger,
    routeLookup,
  });
  let staleRoutes = 0;
  // Process routes concurrently with p-map
  const results = await pMap(
    validatedRoutes,
    async (routeData, index) => {
      if (!routeData) {
        return { originalIndex: index };
      }

      const { route, cachedRoute, isValid } = routeData;
      if (!isValid) {
        return { originalIndex: index };
      }

      // Only process routes that have a complete RouteConfig (not
      // Partial<RouteConfig>)
      if (!isCompleteRouteConfig(route)) {
        logger.debug(`Skipping incomplete route: ${route.path}`);
        return { originalIndex: index };
      }

      if (!build && cachedRoute.processingBackend === 'source') {
        // The site's remark plugins are only there during a build.
        const doc = cacheManager.cachedRouteToDocInfo(cachedRoute);
        const markdownPath = path.join(outDir, doc?.markdownFile ?? '');
        const isWritten =
          doc?.markdownFile !== undefined &&
          (await fs.pathExists(markdownPath));
        if (!useCache || !isWritten) {
          staleRoutes += 1;
        }
        return { doc: doc ?? undefined, originalIndex: index };
      }

      // Check if we can use cached data
      let canUseCache = false;
      try {
        canUseCache =
          useCache &&
          (await cacheManager.isCachedRouteValid(cachedRoute, options));
      } catch (error) {
        const errorMessage = getErrorMessage(error);
        logger.debug(
          `Cache validation failed for route ${route.path}, falling back to processing: ${errorMessage}`
        );
        canUseCache = false;
      }

      if (canUseCache) {
        const doc = cacheManager.cachedRouteToDocInfo(cachedRoute);
        if (doc) {
          logger.debug(`Using cached data for route: ${route.path}`);
          return { doc, originalIndex: index };
        }
      }

      // Process the route - TypeScript now knows route is a complete
      // RouteConfig
      const result = await processSingleRoute(
        cachedRoute,
        options,
        outDir,
        logger,
        exporter,
        cacheManager
      );

      return {
        doc: result.doc,
        updatedCachedRoute: result.updatedCachedRoute,
        originalIndex: index,
      };
    },
    { concurrency: 10 }
  );

  exporter.reportUnhandled();
  if (staleRoutes > 0) {
    logger.warn(
      `${staleRoutes} pages have a Markdown source, which only "docusaurus build" exports. Their Markdown is that of the last build. Run "docusaurus build" to update it.`
    );
  }

  // Collect results safely
  const docs: DocInfo[] = results
    .map((r) => r.doc)
    .filter((doc): doc is DocInfo => doc !== undefined);
  const updatedCachedRoutes: CachedRouteInfo[] = [...cachedRoutes];

  results.forEach((result) => {
    if (result.updatedCachedRoute) {
      updatedCachedRoutes[result.originalIndex] = result.updatedCachedRoute;
    }
  });

  return { docs, cachedRoutes: updatedCachedRoutes };
}

/**
 * Unified document processing using focused context management
 */
export async function processDocuments(
  routes: RouteConfig[],
  cache: CacheSchema,
  outDir: string,
  siteDir: string,
  config: PluginOptions,
  logger: Logger,
  generatedFilesDir: string,
  siteConfig: SiteConfig,
  build: SiteBuild | undefined,
  useCache = true
): Promise<{ docs: DocInfo[]; cachedRoutes?: CachedRouteInfo[] }> {
  logger.debug(`Processing: useCache=${useCache}, routes=${routes.length}`);

  // Analyze processing context
  const context = analyzeProcessingContext(routes, cache, logger);
  logger.debug(context.description);

  // Validate CLI context if needed
  if (context.mode === 'cli') {
    const cacheHasRoutes = cache.routes.length > 0;
    const configMatches = true; // This will be validated by the cache strategy
    validateCliContext(cacheHasRoutes, configMatches, logger);
  }

  // Preserve current route metadata even when document hashes are invalidated.
  // The useCache flag below still controls whether cached document data is
  // reused or every route is processed again.
  const routesWithMetadata =
    cache.routes.length > 0 ? [...cache.routes] : undefined;

  // Process using unified pipeline
  const result = await processRoutesStream(
    context.routesToProcess,
    generatedFilesDir,
    outDir,
    siteDir,
    config,
    logger,
    siteConfig,
    build,
    routesWithMetadata,
    useCache
  );

  logger.debug(`Processed ${result.docs.length} documents`);
  return result;
}
