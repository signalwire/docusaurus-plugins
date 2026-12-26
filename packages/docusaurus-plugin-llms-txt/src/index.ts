/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */
import path from 'path';

import {
  aliasedSitePathToRelativePath,
  flattenRoutes,
  normalizeUrl,
} from '@docusaurus/utils';
import * as fs from 'fs-extra';

import { registerLlmsTxt, registerLlmsTxtClean } from './cli/command.js';
import {
  getConfig,
  getMarkdownConfig,
  getUiConfig,
  validateUserInputs,
  collectAllAttachments,
} from './config/index.js';
import { ERROR_MESSAGES, PLUGIN_NAME } from './constants.js';
import { generateCopyContentJson } from './copy-button/json-generator.js';
import {
  collectSourceFiles,
  collectUnlistedRoutePaths,
} from './discovery/content-visibility.js';
import {
  getErrorMessage,
  createConfigError,
  isPluginError,
} from './errors/index.js';
import { PathManager } from './filesystem/paths.js';
import { assertNoTags, usesLlmsTags } from './llms-tags.js';
import { createPluginLogger } from './logging/index.js';
import { orchestrateProcessing } from './orchestrator.js';
import { AttachmentProcessor } from './processing/attachment-processor.js';
import { pluginOptionsSchema } from './types/index.js';

import type { ProcessedAttachment } from './processing/attachment-processor.js';
import type { PluginOptions } from './types/index.js';
import type {
  LoadContext,
  Plugin,
  PluginRouteConfig,
  RouteConfig,
} from '@docusaurus/types';

export { withLlmsTags } from './llms-tags.js';

/** Public plugin configuration type exposed from the package root. */
export type Options = PluginOptions;

/**
 * Create a mapping of route paths to their plugin and version information by
 * traversing the nested route structure
 */
function createPluginInfoMapping(
  routes: RouteConfig[]
): Map<
  string,
  { name: string; id: string; version?: string; isVersioned?: boolean }
> {
  const pluginInfoMap = new Map<
    string,
    { name: string; id: string; version?: string; isVersioned?: boolean }
  >();

  function traverseRoutes(
    routeList: RouteConfig[],
    parentPluginInfo?: {
      name: string;
      id: string;
      version?: string;
      isVersioned?: boolean;
    }
  ): void {
    for (const route of routeList) {
      // Check if this route has valid plugin info
      let currentPluginInfo:
        | { name: string; id: string; version?: string; isVersioned?: boolean }
        | undefined;

      if (
        route.plugin &&
        typeof route.plugin === 'object' &&
        'name' in route.plugin &&
        'id' in route.plugin &&
        typeof route.plugin.name === 'string' &&
        typeof route.plugin.id === 'string'
      ) {
        currentPluginInfo = {
          name: route.plugin.name,
          id: route.plugin.id,
        };
      } else {
        currentPluginInfo = parentPluginInfo;
      }

      // Check for version information in route props
      if (
        route.props &&
        typeof route.props === 'object' &&
        'version' in route.props &&
        route.props.version &&
        typeof route.props.version === 'object' &&
        'isLast' in route.props.version &&
        typeof route.props.version.isLast === 'boolean'
      ) {
        // Docusaurus versioning: isLast=true for latest released version
        // Note: "current" version might be unreleased/future state
        // Only isLast=false routes should be filtered when
        // includeVersionedDocs=false
        const isLast = route.props.version.isLast;
        const isVersioned = !isLast; // Only non-latest versions are "versioned"

        if (currentPluginInfo) {
          currentPluginInfo = {
            ...currentPluginInfo,
            isVersioned,
          };
        }
      }

      if (currentPluginInfo) {
        pluginInfoMap.set(route.path, currentPluginInfo);
      }

      // Recursively traverse nested routes
      if (route.routes) {
        traverseRoutes(route.routes, currentPluginInfo);
      }
    }
  }

  traverseRoutes(routes);
  return pluginInfoMap;
}

/**
 * Enhance flattened routes with plugin and version information from the mapping
 */
function enhanceRoutesWithPluginInfo(
  flattenedRoutes: RouteConfig[],
  pluginInfoMap: Map<
    string,
    { name: string; id: string; isVersioned?: boolean }
  >
): PluginRouteConfig[] {
  return flattenedRoutes.map((route) => {
    const pluginInfo = pluginInfoMap.get(route.path);

    if (pluginInfo) {
      const enhancedRoute = {
        ...route,
        plugin: {
          name: pluginInfo.name,
          id: pluginInfo.id,
        },
      } satisfies PluginRouteConfig;

      // Add version metadata if available
      if (pluginInfo.isVersioned !== undefined) {
        (
          enhancedRoute as PluginRouteConfig & {
            __docusaurus_isVersioned?: boolean;
          }
        ).__docusaurus_isVersioned = pluginInfo.isVersioned;
      }

      return enhancedRoute;
    }

    // Return original route with plugin info (if it exists) or fallback
    return route.plugin
      ? (route as PluginRouteConfig)
      : {
          ...route,
          plugin: { name: 'unknown', id: 'unknown' },
        };
  });
}

/**
 * Docusaurus plugin to export pages as Markdown, with an llms.txt index.
 *
 * It runs after the build and:
 * 1. Compiles pages with a Markdown file through Docusaurus's MDX pipeline
 *    and writes the result as plain Markdown
 * 2. Converts all other pages from their built HTML
 * 3. Creates an llms.txt index file with links to all documents
 */
export default function llmsTxtPlugin(
  context: LoadContext,
  options: Partial<PluginOptions> = {}
): Plugin<void> {
  const name = PLUGIN_NAME;
  const config = getConfig(options);

  // Validate user inputs for security
  try {
    validateUserInputs(options);
  } catch (error) {
    if (isPluginError(error)) {
      throw error;
    }
    throw createConfigError('Failed to validate plugin options', {
      options,
      error: getErrorMessage(error),
    });
  }

  // Generate timestamp for JSON filename at plugin initialization
  const buildTimestamp = Date.now();

  return {
    name,

    // Provide JSON URL and config to components via global data
    contentLoaded({ actions }): void {
      const { setGlobalData } = actions;

      const uiConfig = getUiConfig(config);
      const globalData: {
        copyContentConfig: typeof uiConfig.copyPageContent;
        siteConfig: {
          baseUrl: string;
          url: string;
          trailingSlash?: boolean;
        };
        copyContentDataUrl?: string;
      } = {
        copyContentConfig: uiConfig.copyPageContent,
        siteConfig: {
          baseUrl: context.siteConfig.baseUrl,
          url: context.siteConfig.url,
          trailingSlash: context.siteConfig.trailingSlash,
        },
      };

      // Only add URL if copy content is enabled
      if (uiConfig.copyPageContent !== false) {
        // Construct data URL with baseUrl for proper routing
        const dataPath = `/assets/llms-txt/copy-content-data.${buildTimestamp}.json`;
        const dataUrl = normalizeUrl([context.siteConfig.baseUrl, dataPath]);
        globalData.copyContentDataUrl = `${dataUrl}?v=${Date.now()}`;
      }

      setGlobalData(globalData);
    },

    // Note: Theme components are now provided by
    // @signalwire/docusaurus-theme-llms-txt
    // The plugin only provides data via global data, the theme package
    // handles UI

    // Before the bundler starts, so that no tag gets into the site
    async allContentLoaded({ allContent }): Promise<void> {
      const { siteDir, siteConfig } = context;
      if (usesLlmsTags(siteConfig.markdown)) {
        return;
      }
      for (const source of collectSourceFiles(allContent)) {
        const filePath = path.join(
          siteDir,
          aliasedSitePathToRelativePath(source)
        );
        assertNoTags(
          { filePath, fileContent: await fs.readFile(filePath, 'utf8') },
          siteConfig.markdown
        );
      }
    },

    async postBuild(props): Promise<void> {
      const {
        outDir,
        siteDir,
        generatedFilesDir,
        siteConfig,
        routes,
        plugins,
        localizationDir,
      } = props;
      const log = createPluginLogger(config);

      log.debug(`outDir: ${outDir}`);
      log.debug(`siteDir: ${siteDir}`);
      log.debug(`generatedFilesDir: ${generatedFilesDir}`);

      if (config.runOnPostBuild === false) {
        log.info('Skipping postBuild processing (runOnPostBuild=false)');
        return;
      }

      try {
        // Create plugin info mapping before flattening
        const pluginInfoMap = createPluginInfoMapping(routes);

        const finalRoutes = flattenRoutes(routes);

        // Restore plugin information to flattened routes
        const enhancedRoutes = enhanceRoutesWithPluginInfo(
          finalRoutes,
          pluginInfoMap
        );

        log.info(`Processing ${enhancedRoutes.length} routes`);

        const unlistedRoutePaths = collectUnlistedRoutePaths(plugins);
        if (unlistedRoutePaths.size > 0) {
          log.debug(
            `Found ${unlistedRoutePaths.size} unlisted Docusaurus content routes`
          );
        }

        // Create cache manager to capture enhanced metadata immediately
        const cacheManager = new (
          await import('./cache/cache.js')
        ).CacheManager(
          siteDir,
          generatedFilesDir,
          config,
          log,
          outDir,
          siteConfig
        );

        // Create cached routes with enhanced metadata before processing
        const enhancedCachedRoutes = cacheManager.createCachedRouteInfo(
          enhancedRoutes,
          unlistedRoutePaths
        );
        log.debug(
          `Created cached routes with enhanced metadata: ${enhancedCachedRoutes.length} routes`
        );

        // Get configuration groups
        const markdownConfig = getMarkdownConfig(config);

        // Process attachments if configured before orchestrating processing.
        // Collect all attachments (global + section-specific) with sectionIds
        let processedAttachments: ProcessedAttachment[] | undefined;
        const allAttachments = collectAllAttachments(config);
        if (allAttachments.length > 0) {
          const attachmentProcessor = new AttachmentProcessor(log);
          processedAttachments = await attachmentProcessor.processAttachments(
            allAttachments,
            siteDir,
            outDir
          );
          log.info(`Processed ${processedAttachments.length} attachment files`);
        }

        // Use unified processing orchestrator with attachments integrated
        const result = await orchestrateProcessing(
          enhancedRoutes,
          {
            siteDir,
            generatedFilesDir,
            config,
            siteConfig,
            build: { plugins, routes: enhancedRoutes, localizationDir },
            outDir,
            logger: log,
            contentSelectors: markdownConfig.contentSelectors,
            relativePaths: markdownConfig.relativePaths,
          },
          enhancedCachedRoutes,
          processedAttachments // Pass attachments for integration
        );

        // Generate JSON file for copy content data if enabled
        const uiConfig = getUiConfig(config);
        if (uiConfig.copyPageContent !== false) {
          // Ensure assets directory exists
          const assetsDir = PathManager.getAssetsDir(outDir);
          await fs.ensureDir(assetsDir);

          // Reload the cache to get the updated routes with markdownFile
          // populated after processing
          const updatedCache = await cacheManager.loadCache();
          const copyDataPath = PathManager.getCopyContentDataPath(
            outDir,
            buildTimestamp
          );
          await generateCopyContentJson(
            [...updatedCache.routes],
            copyDataPath,
            log,
            config
          );
        }

        await config.afterExport?.({
          ...props,
          pages: result.docs.map(
            ({ routePath, title, description, markdownFile }) => ({
              routePath,
              title,
              description,
              markdownPath: markdownFile && path.join(outDir, markdownFile),
            })
          ),
        });

        log.success(
          `Plugin completed successfully - processed ${result.processedCount} documents`
        );
      } catch (error) {
        const errorMessage = getErrorMessage(error);

        // Enhanced error reporting with better context
        if (isPluginError(error)) {
          log.error(
            `${ERROR_MESSAGES.PLUGIN_BUILD_FAILED(errorMessage)} [${error.code}]`
          );
          if (error.context) {
            log.debug(
              `Error context: ${JSON.stringify(error.context, null, 2)}`
            );
          }
        } else {
          log.error(ERROR_MESSAGES.PLUGIN_BUILD_FAILED(errorMessage));
        }

        throw error;
      }
    },

    extendCli(cli): void {
      registerLlmsTxt(cli, name, options, context);
      registerLlmsTxtClean(cli, name, options, context);
    },
  };
}

/**
 * Type-safe validation function with enhanced error handling
 * @internal
 * This function is called by Docusaurus framework - users should not call
 * directly
 */
export function validateOptions({
  options: _options,
  validate: _validate,
}: {
  options: unknown;
  validate: (_schema: unknown, _options: unknown) => PluginOptions;
}): PluginOptions {
  try {
    // Validate user inputs first
    validateUserInputs(_options);

    // Then use Joi validation
    return _validate(pluginOptionsSchema, _options);
  } catch (error) {
    if (isPluginError(error)) {
      throw error;
    }

    throw createConfigError(
      `Plugin option validation failed: ${getErrorMessage(error)}`,
      { options: _options }
    );
  }
}
