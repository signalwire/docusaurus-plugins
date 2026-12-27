/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import type { ContentType } from '../constants.js';
import type {
  PluginOptions,
  Logger,
  PluginInput,
  OptionalLink,
} from './public.js';
import type {
  DocusaurusConfig,
  LoadedPlugin,
  PluginRouteConfig,
} from '@docusaurus/types';
import type { Root } from 'hast';
import type { Options as RemarkGfmOptions } from 'remark-gfm';
import type { Options as RemarkStringifyOptions } from 'remark-stringify';

// ============================================================================
// CACHE AND FILE SYSTEM TYPES
// ============================================================================

/** A page's Markdown or MDX file, or its built HTML. */
export type ProcessingBackend = 'html' | 'source';

/**
 * Cached route information with metadata for filtering
 */
export interface CachedRouteInfo {
  readonly path: string;
  readonly title?: string;
  readonly description?: string;
  readonly htmlPath?: string;
  readonly hash?: string;
  readonly markdownFile?: string;
  readonly plugin?: string;
  /** Source path relative to the Docusaurus site directory, when available. */
  readonly sourceFilePath?: string;
  /** What the page's Markdown was made from. */
  readonly processingBackend?: ProcessingBackend;

  // NEW: Metadata for cache-based filtering
  readonly contentType: ContentType;
  readonly isVersioned?: boolean; // true for non-latest versions (isLast=false), false for latest (isLast=true)
  readonly isGeneratedIndex?: boolean;
  readonly isUnlisted: boolean;
  readonly contentSelectors: readonly string[]; // Content selectors for HTML extraction (always present)
}

/**
 * Cache schema structure
 */
export interface CacheSchema {
  readonly schemaVersion: number;
  readonly configHash: string;
  readonly routes: readonly CachedRouteInfo[];
}

/**
 * Directory configuration
 */
export interface DirectoryConfig {
  readonly siteDir: string;
  readonly outDir: string;
  readonly docsDir: string;
  readonly mdOutDir: string;
}

// ============================================================================
// DOCUMENT PROCESSING TYPES
// ============================================================================

/**
 * Document information for processing
 */
export interface DocInfo {
  readonly routePath: string;
  readonly title: string;
  readonly description: string;
  readonly htmlPath?: string;
  readonly markdownFile?: string;
  readonly markdownContent?: string;
  readonly processingBackend?: ProcessingBackend;
}

/**
 * Tree node structure for document hierarchy
 */
export interface TreeNode {
  readonly id: string;
  readonly name: string;
  readonly relPath: string;
  readonly docs: readonly DocInfo[];
  readonly subCategories: readonly TreeNode[];
  readonly title?: string;
  readonly description?: string;
  readonly position?: number;
  readonly indexDoc?: DocInfo;
  readonly optionalLinks?: readonly OptionalLink[];
}

/**
 * Effective configuration after applying route rules
 */
export interface EffectiveConfig extends PluginOptions {
  /** The matched path */
  readonly path: string;
  /** Section assignment for this route */
  readonly section: string;
  /** Content selectors override from route rule */
  readonly contentSelectors?: readonly string[];
}

// ============================================================================
// PROCESSING CONFIGURATION TYPES
// ============================================================================

/**
 * The parts of the Docusaurus site configuration the plugin reads
 */
export type SiteConfig = Pick<
  DocusaurusConfig,
  | 'title'
  | 'url'
  | 'baseUrl'
  | 'trailingSlash'
  | 'staticDirectories'
  | 'markdown'
>;

/** What of a Docusaurus build the exports depend on. */
export interface SiteBuild {
  readonly plugins: readonly LoadedPlugin[];
  /** Every page route, also those without an export. */
  readonly routes: readonly PluginRouteConfig[];
  readonly localizationDir: string;
}

/**
 * Configuration for the processing orchestrator
 */
export interface ProcessingConfig {
  readonly siteDir: string;
  readonly generatedFilesDir: string;
  readonly config: PluginOptions;
  readonly siteConfig: SiteConfig;
  /** Undefined for the CLI, which runs without the site's content. */
  readonly build?: SiteBuild;
  readonly outDir: string;
  readonly logger: Logger;
  readonly contentSelectors: readonly string[];
  readonly relativePaths: boolean;
}

/**
 * Result of document processing operations
 */
export interface ProcessingResult {
  readonly docs: readonly DocInfo[];
  readonly processedCount: number;
  readonly cacheUpdated: boolean;
  readonly llmsTxtPath: string;
  readonly errors: readonly string[];
}

// ============================================================================
// TRANSFORMATION TYPES
// ============================================================================

/**
 * Options for rehype link processing
 */
export interface RehypeLinksOptions {
  readonly baseUrl?: string;
  readonly relativePaths?: boolean;
  readonly enableFiles?: boolean;
  readonly excludeRoutes?: readonly string[];
  readonly fullConfig?: PluginOptions;
  readonly routeLookup?: Map<string, CachedRouteInfo>;
}

/**
 * Options for markdown conversion
 */
export interface MarkdownConversionOptions {
  readonly contentSelectors?: readonly string[];
  readonly relativePaths?: boolean;
  readonly baseUrl?: string;
  readonly enableFiles?: boolean;
  readonly excludeRoutes?: readonly string[];
  readonly fullConfig?: PluginOptions;
  readonly rehypeProcessTables?: boolean;
  readonly rehypeProcessLinks?: boolean;
  readonly remarkGfm?: boolean | Readonly<RemarkGfmOptions>;
  readonly remarkStringify?: Readonly<RemarkStringifyOptions>;
  readonly logger?: Logger;
  // Simplified plugin system
  readonly beforeDefaultRehypePlugins?: readonly PluginInput[];
  readonly rehypePlugins?: readonly PluginInput[];
  readonly beforeDefaultRemarkPlugins?: readonly PluginInput[];
  readonly remarkPlugins?: readonly PluginInput[];
  // Route lookup table for link resolution
  readonly routeLookup?: Map<string, CachedRouteInfo>;
}

/**
 * Function type for title extraction
 */
export type TitleExtractor = (_tree: Root) => string | null;

/**
 * Validation result for operations that can succeed or fail with a reason
 */
export interface ValidationResult {
  readonly isValid: boolean;
  readonly reason?: string;
}
