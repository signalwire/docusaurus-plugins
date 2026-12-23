/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import path from 'path';

import pMap from 'p-map';

import { CacheManager } from '../cache/cache';
import { validateCliContext } from '../cache/cache-strategy';
import { hashRouteInputs, hashRouteTable } from '../cache/cache-validation';
import { getEffectiveConfigForRoute, getMarkdownConfig } from '../config';
import { resolveContentSource, usesHtmlSource } from '../config/route-rules';
import { ERROR_MESSAGES } from '../constants';
import { getErrorMessage } from '../errors';
import { analyzeProcessingContext } from './processing-context';
import { validateRoutesForProcessing } from './route-validator';
import { processHtmlFileWithContext } from '../transformation/html-file-processor';
import { createSourceProcessor } from '../transformation/source-file-processor';
import { loadPageVisibility } from '../visibility/page';
import { loadTaggedSources } from '../visibility/site-files';

import type { SourceProcessor } from '../transformation/source-file-processor';
import type {
  DocInfo,
  PluginOptions,
  Logger,
  CachedRouteInfo,
  CacheSchema,
  SiteConfig,
} from '../types';
import type { VisibilitySettings } from '../visibility/hide';
import type { PageVisibility } from '../visibility/page';
import type { TaggedSources } from '../visibility/site-files';
import type { RouteConfig } from '@docusaurus/types';

/**
 * Type guard to check if a route is a complete RouteConfig
 */
function isCompleteRouteConfig(
  route: RouteConfig | Partial<RouteConfig>
): route is RouteConfig {
  return 'component' in route && typeof route.component === 'string';
}

interface RouteProcessingContext {
  readonly config: PluginOptions;
  readonly directories: { docsDir: string; mdOutDir: string; siteDir: string };
  readonly logger: Logger;
  readonly siteUrl: string;
  readonly outDir: string | undefined;
  readonly routeLookup: Map<string, CachedRouteInfo>;
  /** Created on first use: HTML-only builds never need it. */
  readonly getSourceProcessor: () => SourceProcessor;
  readonly routeTableHash: string;
  readonly visibility: {
    readonly settings: VisibilitySettings;
    readonly sources: TaggedSources;
  };
}

/** A page whose Markdown would be wrong if it came from its built HTML. */
interface UnmarkedPage {
  readonly routePath: string;
  readonly reasons: readonly string[];
}

/**
 * Whether built HTML misses markers that its Markdown would need. Sites that
 * generate all Markdown from source build pages without any.
 */
function lacksMarkers(
  { sourceFilePath }: CachedRouteInfo,
  { config, directories, visibility }: RouteProcessingContext
): boolean {
  return (
    sourceFilePath !== undefined &&
    !usesHtmlSource(config) &&
    visibility.sources.affected.has(
      path.resolve(directories.siteDir, sourceFilePath)
    )
  );
}

/**
 * Process a single route with error handling
 */
async function processSingleRoute(
  route: RouteConfig,
  cachedRoute: CachedRouteInfo,
  context: RouteProcessingContext
): Promise<{
  doc?: DocInfo;
  updatedCachedRoute?: CachedRouteInfo;
  unmarkedPage?: UnmarkedPage;
}> {
  const { config, directories, logger, outDir, visibility } = context;
  const withoutOutput = (): CachedRouteInfo => {
    // Whatever an earlier build wrote for this route is not current.
    const { markdownFile, hash, ...routeWithoutOutput } = cachedRoute;
    void markdownFile;
    void hash;
    return routeWithoutOutput;
  };
  if (!cachedRoute.htmlPath) {
    logger.debug(`No HTML path for route: ${route.path}`);
    return {};
  }

  try {
    const fullHtmlPath = path.join(directories.docsDir, cachedRoute.htmlPath);
    const effectiveConfig = getEffectiveConfigForRoute(route.path, config);

    let doc: DocInfo | undefined;
    let sourceDependencies: readonly string[] = [];
    let sourceFallbackReasons: readonly string[] = [];

    if (resolveContentSource(cachedRoute.path, config) === 'source') {
      const result = await context.getSourceProcessor().process(cachedRoute);
      if (result.kind === 'source') {
        ({ doc, dependencies: sourceDependencies } = result);
      } else if (result.kind === 'fallback') {
        sourceFallbackReasons = result.reasons;
        // Editing the source may make it work, or need another fallback.
        sourceDependencies = [cachedRoute.sourceFilePath ?? []].flat();
        logger.debug(
          `Source processing fallback for ${route.path}: ${result.reasons.join('; ')}`
        );
      }
      if (result.kind !== 'source' && lacksMarkers(cachedRoute, context)) {
        return {
          updatedCachedRoute: withoutOutput(),
          unmarkedPage: {
            routePath: route.path,
            reasons:
              result.kind === 'fallback'
                ? result.reasons
                : ['the page has no Markdown file of its own'],
          },
        };
      }
    }

    const loadVisibility = async (
      html: string
    ): Promise<PageVisibility | undefined> => {
      const page = await loadPageVisibility(html, cachedRoute, {
        ...visibility,
        logger,
        sourceProcessor: context.getSourceProcessor,
      });
      sourceDependencies = [
        ...sourceDependencies,
        ...(page?.dependencies ?? []),
      ];
      return page;
    };
    doc ??= await processHtmlFileWithContext(
      fullHtmlPath,
      route.path,
      effectiveConfig,
      directories.mdOutDir,
      logger,
      context.siteUrl,
      outDir,
      context.routeLookup,
      getMarkdownConfig(config).visibilityTags ? loadVisibility : undefined
    );
    if (sourceFallbackReasons.length > 0) {
      doc = { ...doc, sourceFallbackReasons };
    }

    const routeWithInputs = {
      ...cachedRoute,
      processingBackend: doc.processingBackend,
      sourceDependencies:
        sourceDependencies.length > 0 ? sourceDependencies : undefined,
    };
    const hash = await hashRouteInputs(
      routeWithInputs,
      directories,
      context.routeTableHash
    );
    const generateConfig = getMarkdownConfig(config);

    // Note: This is a temporary CacheManager just for the update method
    // We don't have siteConfig here, but it's not needed for
    // updateCachedRouteWithDoc
    const cacheManager = new CacheManager(
      directories.siteDir,
      '',
      config,
      logger,
      outDir
    );

    const updatedCachedRoute = cacheManager.updateCachedRouteWithDoc(
      routeWithInputs,
      doc,
      hash,
      generateConfig.enableFiles
    );

    logger.debug(`Processed route: ${route.path}`);
    return { doc, updatedCachedRoute };
  } catch (error) {
    const errorMessage = getErrorMessage(error);
    logger.reportRouteError(
      ERROR_MESSAGES.ROUTE_PROCESSING_FAILED(route.path, errorMessage)
    );
    return { updatedCachedRoute: withoutOutput() };
  }
}

/** Report pages that got no Markdown because it would have been wrong. */
function reportUnmarkedPages(
  pages: readonly UnmarkedPage[],
  config: PluginOptions,
  logger: Logger
): void {
  if (pages.length === 0) {
    return;
  }
  const lines = pages.map(
    ({ routePath, reasons }) => `- ${routePath}: ${reasons.join('; ')}`
  );
  logger.report(
    getMarkdownConfig(config).onSourceFallback === 'throw'
      ? 'throw'
      : (config.onRouteError ?? 'warn'),
    `No Markdown was written for ${pages.length} pages with <llms-only> or <llms-ignore> that cannot be generated from source. Fix the reasons, or give the pages a routeRules entry with contentSource: 'html':\n${lines.join('\n')}`
  );
}

/** How many reasons, and example routes per reason, a summary lists. */
const MAX_SUMMARY_REASONS = 20;
const MAX_SUMMARY_EXAMPLES = 3;

/**
 * Log how many pages were generated from source, and report the ones that
 * fell back to HTML, grouped by reason.
 */
function reportSourceProcessing(
  docs: readonly DocInfo[],
  config: PluginOptions,
  logger: Logger
): void {
  const sourceDocs = docs.filter(
    (doc) => resolveContentSource(doc.routePath, config) === 'source'
  );
  if (sourceDocs.length === 0) {
    return;
  }
  const generated = sourceDocs.filter(
    (doc) => doc.processingBackend === 'source'
  ).length;
  const fallbacks = sourceDocs.filter((doc) => doc.sourceFallbackReasons);
  const counts = `Markdown from source: ${generated} from source, ${fallbacks.length} fell back to HTML, ${sourceDocs.length - generated - fallbacks.length} without a Markdown source`;

  const { onSourceFallback } = getMarkdownConfig(config);
  if (fallbacks.length === 0 || onSourceFallback === 'ignore') {
    logger.info(counts);
    return;
  }
  const routesByReason = new Map<string, string[]>();
  for (const doc of fallbacks) {
    for (const reason of doc.sourceFallbackReasons ?? []) {
      const routes = routesByReason.get(reason) ?? [];
      routes.push(doc.routePath);
      routesByReason.set(reason, routes);
    }
  }
  const reasons = [...routesByReason].sort(
    ([, left], [, right]) => right.length - left.length
  );
  const lines = reasons
    .slice(0, MAX_SUMMARY_REASONS)
    .map(([reason, routes]) => {
      const more = routes.length > MAX_SUMMARY_EXAMPLES ? ', ...' : '';
      return `- ${reason}: ${routes.length} (${routes.slice(0, MAX_SUMMARY_EXAMPLES).join(', ')}${more})`;
    });
  if (reasons.length > MAX_SUMMARY_REASONS) {
    lines.push(`- ${reasons.length - MAX_SUMMARY_REASONS} more reasons`);
  }
  logger.report(onSourceFallback, `${counts}. Reasons:\n${lines.join('\n')}`);
}

/**
 * Simplified route processing using focused modules
 */
async function processRoutesStream(
  routes: RouteConfig[],
  generatedFilesDir: string,
  docsDir: string,
  mdOutDir: string,
  siteDir: string,
  options: PluginOptions,
  logger: Logger,
  siteUrl: string,
  existingCachedRoutes?: CachedRouteInfo[],
  outDir?: string,
  siteConfig?: SiteConfig,
  allRoutes?: readonly CachedRouteInfo[],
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
  const directories = { docsDir, mdOutDir, siteDir };

  // Create route lookup table for link resolution
  const routeLookup = new Map<string, CachedRouteInfo>();
  for (const route of cachedRoutes) {
    routeLookup.set(route.path, route);
  }
  // Links between source files also reach routes that are not processed.
  const linkTargets = allRoutes ?? cachedRoutes;
  const sourceLookup = new Map<string, CachedRouteInfo>();
  for (const route of linkTargets) {
    if (route.sourceFilePath) {
      sourceLookup.set(
        path.normalize(path.resolve(siteDir, route.sourceFilePath)),
        route
      );
    }
  }
  // Files that exist win over the place a translation would have.
  for (const route of linkTargets) {
    if (route.alternateSourcePath) {
      const file = path.normalize(
        path.resolve(siteDir, route.alternateSourcePath)
      );
      if (!sourceLookup.has(file)) {
        sourceLookup.set(file, route);
      }
    }
  }

  const routeTableHash = hashRouteTable(linkTargets);

  let sourceProcessor: SourceProcessor | undefined;
  const context: RouteProcessingContext = {
    config: options,
    directories,
    logger,
    siteUrl,
    outDir,
    routeLookup,
    routeTableHash,
    visibility: {
      settings: {
        siteDir,
        markdown: siteConfig?.markdown,
        admonitionKeywords:
          getMarkdownConfig(options).source.admonitionKeywords ?? [],
      },
      sources: await loadTaggedSources(generatedFilesDir, siteDir),
    },
    getSourceProcessor: () => {
      sourceProcessor ??= createSourceProcessor({
        config: options,
        siteConfig: siteConfig ?? { baseUrl: '/' },
        siteDir,
        outDir: outDir ?? docsDir,
        siteUrl,
        logger,
        routeLookup,
        sourceLookup,
      });
      return sourceProcessor;
    },
  };

  // Validate routes for processing
  const validatedRoutes = validateRoutesForProcessing(
    routes,
    cachedRoutes,
    options,
    logger
  );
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

      // Check if we can use cached data
      let canUseCache = false;
      try {
        canUseCache =
          useCache &&
          (await cacheManager.isCachedRouteValid(
            cachedRoute,
            options,
            routeTableHash
          ));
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
      const result = await processSingleRoute(route, cachedRoute, context);

      return {
        doc: result.doc,
        updatedCachedRoute: result.updatedCachedRoute,
        unmarkedPage: result.unmarkedPage,
        originalIndex: index,
      };
    },
    { concurrency: 10 }
  );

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

  reportUnmarkedPages(
    results.flatMap(({ unmarkedPage }) => unmarkedPage ?? []),
    options,
    logger
  );
  reportSourceProcessing(docs, options, logger);

  return { docs, cachedRoutes: updatedCachedRoutes };
}

/**
 * Unified document processing using focused context management
 */
export async function processDocuments(
  routes: RouteConfig[],
  cache: CacheSchema,
  docsDir: string,
  mdOutDir: string,
  siteDir: string,
  config: PluginOptions,
  logger: Logger,
  siteUrl: string,
  outDir?: string,
  generatedFilesDir?: string,
  siteConfig?: SiteConfig,
  allRoutes?: readonly CachedRouteInfo[],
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
    generatedFilesDir ?? '',
    docsDir,
    mdOutDir,
    siteDir,
    config,
    logger,
    siteUrl,
    routesWithMetadata,
    outDir,
    siteConfig,
    allRoutes,
    useCache
  );

  logger.debug(`Processed ${result.docs.length} documents`);
  return result;
}
