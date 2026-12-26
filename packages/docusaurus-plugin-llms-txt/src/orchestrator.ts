/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import {
  analyzeCacheStrategy,
  validateCliContext,
} from './cache/cache-strategy.js';
import { CacheManager } from './cache/cache.js';
import { collectAllAttachments } from './config/index.js';
import { setupDirectories } from './filesystem/paths.js';
import { generateOutputFiles } from './generation/output-generator.js';
import { AttachmentProcessor } from './processing/attachment-processor.js';
import { coordinateProcessing } from './processing/processing-coordinator.js';

import type { ProcessedAttachment } from './processing/attachment-processor.js';
import type {
  ProcessingConfig,
  ProcessingResult,
  CachedRouteInfo,
} from './types/index.js';
import type { RouteConfig } from '@docusaurus/types';

/**
 * Unified processing orchestrator that handles both build-time and CLI
 * scenarios
 * @internal
 */
export async function orchestrateProcessing(
  routes: RouteConfig[],
  processingConfig: ProcessingConfig,
  enhancedCachedRoutes?: CachedRouteInfo[],
  processedAttachments?: readonly ProcessedAttachment[]
): Promise<ProcessingResult> {
  const { siteDir, generatedFilesDir, config, siteConfig, outDir, logger } =
    processingConfig;

  // Setup infrastructure
  const directories = setupDirectories(siteDir, config, outDir);
  const cacheManager = new CacheManager(
    siteDir,
    generatedFilesDir,
    config,
    logger,
    outDir,
    siteConfig
  );
  const cache = await cacheManager.loadCache();

  // Use enhanced cached routes if provided (build-time with metadata)
  let finalCache = cache;
  if (enhancedCachedRoutes) {
    finalCache = {
      ...cache,
      routes: enhancedCachedRoutes,
    };
    logger.debug(
      `Using enhanced cached routes with metadata: ${enhancedCachedRoutes.length} routes`
    );
  }

  // Determine processing context and cache strategy
  const isCliContext = routes.length === 0;
  const cacheStrategy = analyzeCacheStrategy(
    cacheManager,
    cache, // Use original cache for comparison, not the enhanced one
    config,
    isCliContext,
    logger,
    isCliContext ? undefined : routes.length // Only pass route count for build context
  );

  logger.info(
    `Cache strategy: ${cacheStrategy.useCache ? 'use cache' : 'rebuild'} (${cacheStrategy.reason})`
  );

  // Validate CLI context early if needed
  if (isCliContext) {
    validateCliContext(
      cacheStrategy.cacheHasRoutes,
      cacheStrategy.configMatches,
      logger
    );
  }

  // Process documents using shared coordination logic
  const processingResult = await coordinateProcessing(
    routes,
    finalCache,
    cacheManager,
    directories,
    config,
    cacheStrategy.useCache,
    generatedFilesDir,
    logger,
    siteConfig,
    processingConfig.build
  );

  if (config.llmsTxt === false) {
    return {
      docs: processingResult.docs,
      processedCount: processingResult.processedCount,
      cacheUpdated: processingResult.cacheUpdated,
      llmsTxtPath: '',
      errors: [],
    };
  }

  // Build-time callers may supply attachments they already processed. CLI
  // callers do not have that setup phase, so process configured attachments
  // here before regenerating the index files.
  let finalAttachments = processedAttachments;
  if (finalAttachments === undefined) {
    const configuredAttachments = collectAllAttachments(config);
    if (configuredAttachments.length > 0) {
      const attachmentProcessor = new AttachmentProcessor(logger);
      finalAttachments = await attachmentProcessor.processAttachments(
        configuredAttachments,
        siteDir,
        outDir
      );
      logger.info(`Processed ${finalAttachments.length} attachment files`);
    }
  }

  // Generate output files with integrated attachments
  const outputResult = await generateOutputFiles(
    processingResult.docs,
    config,
    siteConfig,
    directories,
    logger,
    finalAttachments,
    finalCache // Pass cache for indexing filtering
  );

  return {
    docs: processingResult.docs,
    processedCount: processingResult.processedCount,
    cacheUpdated: processingResult.cacheUpdated,
    llmsTxtPath: outputResult.llmsTxtPath,
    errors: [], // No errors in this implementation
  };
}
