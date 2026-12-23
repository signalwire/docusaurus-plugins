/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import path from 'path';

import fs from 'fs-extra';

import {
  getMarkdownConfig,
  getMarkdownIncludeConfig,
  getLlmsTxtConfig,
} from '../config';
import { ERROR_MESSAGES } from '../constants';
import {
  getErrorMessage,
  getErrorCause,
  createProcessingError,
} from '../errors';
import { extractHtmlMetadata, convertHtmlToMarkdown } from './html-parser';
import { PathManager, htmlPathToMdPath } from '../filesystem/paths';
import { saveMarkdownFile } from '../generation/markdown-writer';
import { PageVisibilityError } from '../visibility/page';

import type {
  DocInfo,
  PluginOptions,
  Logger,
  MarkdownConversionOptions,
  CachedRouteInfo,
} from '../types';
import type { PageVisibility } from '../visibility/page';

/**
 * Process a single HTML file → Markdown + metadata
 * @internal
 */
export async function processHtmlFileWithContext(
  fullHtmlPath: string,
  routePath: string,
  config: PluginOptions & { path?: string },
  mdOutDir: string,
  logger: Logger,
  siteUrl: string,
  outDir?: string,
  routeLookup?: Map<string, CachedRouteInfo>,
  loadVisibility?: (_html: string) => Promise<PageVisibility | undefined>
): Promise<DocInfo> {
  // Use PathManager for all path operations
  const pathManager = new PathManager(path.dirname(mdOutDir), config, outDir);
  const relHtmlPath = pathManager.getRelativeHtmlPath(fullHtmlPath);

  logger.debug(`Processing: ${routePath}`);

  try {
    const html = await fs.readFile(fullHtmlPath, 'utf8');
    const markdownConfig = getMarkdownConfig(config);
    const llmsTxtConfig = getLlmsTxtConfig(config);
    const contentSelectors = markdownConfig.contentSelectors;

    const llmsOnly = await loadVisibility?.(html);

    let title: string;
    let description: string;
    let markdown = '';

    // Process content if markdown files are enabled OR if llms-full.txt is
    // enabled. Only the Markdown of a page with visibility tags tells what its
    // title and description are.
    if (
      markdownConfig.enableFiles ||
      llmsTxtConfig.enableLlmsFullTxt ||
      llmsOnly
    ) {
      // Full processing for individual markdown files
      const conversionOptions: MarkdownConversionOptions = {
        remarkStringify: markdownConfig.remarkStringify,
        remarkGfm: markdownConfig.remarkGfm,
        rehypeProcessTables: markdownConfig.rehypeProcessTables,
        rehypeProcessLinks: true,
        baseUrl: siteUrl,
        relativePaths: markdownConfig.relativePaths,
        enableFiles: markdownConfig.enableFiles,
        excludeRoutes: getMarkdownIncludeConfig(config).excludeRoutes,
        fullConfig: config,
        logger,
        routeLookup,
        llmsOnly,
        // Pass simplified plugin arrays to the conversion pipeline
        beforeDefaultRehypePlugins: markdownConfig.beforeDefaultRehypePlugins,
        rehypePlugins: markdownConfig.rehypePlugins,
        beforeDefaultRemarkPlugins: markdownConfig.beforeDefaultRemarkPlugins,
        remarkPlugins: markdownConfig.remarkPlugins,
      };

      const result = convertHtmlToMarkdown(
        html,
        conversionOptions,
        contentSelectors
      );
      title = result.title;
      description = result.description;
      markdown = result.content;

      if (!markdown) {
        throw createProcessingError(
          `HTML to Markdown conversion resulted in empty content for "${relHtmlPath}". This usually means your contentSelectors didn't match any elements in the HTML. Try using different CSS selectors or check if the HTML file contains the expected content structure.`,
          {
            filePath: relHtmlPath,
            contentSelectors,
          }
        );
      }

      // Save markdown files if enableFiles is true
      if (markdownConfig.enableFiles) {
        logger.debug(`Saving markdown: ${routePath}`);
        const mdPath = htmlPathToMdPath(relHtmlPath, mdOutDir);
        await saveMarkdownFile(mdPath, markdown);

        // Calculate relative markdown file path using PathManager
        const relativeMdPath = pathManager.getRelativeMarkdownPath(mdPath);

        return {
          routePath,
          htmlPath: relHtmlPath,
          title,
          description,
          markdownFile: relativeMdPath,
          processingBackend: 'html',
        };
      } else {
        // enableLlmsFullTxt is true but enableFiles is false
        // Return content in memory for llms-full.txt generation
        return {
          routePath,
          htmlPath: relHtmlPath,
          title,
          description,
          ...(llmsTxtConfig.enableLlmsFullTxt && { markdownContent: markdown }),
          processingBackend: 'html',
        };
      }
    } else {
      // Lightweight processing for llms.txt only - just extract metadata
      const result = extractHtmlMetadata(html);
      title = result.title;
      description = result.description;

      return {
        routePath,
        htmlPath: relHtmlPath,
        title,
        description,
        processingBackend: 'html',
      };
    }
  } catch (error) {
    if (error instanceof PageVisibilityError) {
      throw error;
    }
    const errorMsg = getErrorMessage(error);
    const errorCause = getErrorCause(error);

    logger.debug(`Error processing ${fullHtmlPath}: ${errorMsg}`);
    throw createProcessingError(
      ERROR_MESSAGES.HTML_PROCESSING_FAILED(errorMsg),
      { filePath: relHtmlPath, cause: errorCause }
    );
  }
}
