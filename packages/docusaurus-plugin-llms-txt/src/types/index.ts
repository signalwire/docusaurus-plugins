/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

// ============================================================================
// PUBLIC API TYPES (user-facing)
// ============================================================================

export type {
  PluginOptions,
  MarkdownOptions,
  LlmsTxtOptions,
  UiOptions,
  RouteRule,
  SectionRoute,
  OptionalLink,
  SectionDefinition,
  AttachmentFile,
  Logger,
  PluginError,
  PluginConfigError,
  PluginValidationError,
  PluginInput,
} from './public';

export type {
  ComponentHandler,
  ComponentHandlerResult,
  ComponentRule,
  ContentSource,
  MdastNode,
  MdastRoot,
  MdxJsxElement,
  OnSourceFallback,
  RenderPage,
  RenderPageResult,
  SourceContext,
  SourceOptions,
  SourceParseOptions,
  TransformOutput,
  UnknownComponentsPolicy,
} from './source';

export { isPluginError, pluginOptionsSchema } from './public';

// ============================================================================
// CONSOLIDATED CORE TYPES
// ============================================================================

export type {
  // Cache and file system
  CachedRouteInfo,
  CacheSchema,
  DirectoryConfig,

  // Document processing
  DocInfo,
  TreeNode,
  EffectiveConfig,

  // Processing configuration
  ProcessingConfig,
  SiteConfig,
  SiteMarkdownConfig,
  ProcessingResult,

  // Transformation
  RehypeLinksOptions,
  MarkdownConversionOptions,
  ConversionResult,
  TitleExtractor,
  ValidationResult,
} from './core';

// ============================================================================
// ERROR TYPES
// ============================================================================

export {
  createConfigError,
  createProcessingError,
  createCacheError,
  createFileError,
  createValidationError,
} from '../errors';
