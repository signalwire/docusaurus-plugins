/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * Public API exports
 * These are the types and functions that plugin users can import
 */

// === PLUGIN EXPORTS ===

// Main plugin function and validation utility
export { default, validateOptions, withLlmsTags } from '../index.js';

// === CONFIGURATION TYPES ===

// Export public types
export type {
  PluginOptions,
  MarkdownOptions,
  LlmsTxtOptions,
  UiOptions,
  SectionDefinition,
  RouteRule,
  OptionalLink,
  PluginInput,
  PluginError,
  PluginConfigError,
  PluginValidationError,
  Logger,
} from '../types/public.js';

// Types for hooks
export type {
  AfterExport,
  ComponentHandler,
  ComponentHandlerResult,
  ComponentRule,
  ExportedPage,
  MdastNode,
  MdastRoot,
  MdxJsxElement,
  RenderPage,
  RenderPageResult,
  SourceContext,
  SourceParseOptions,
  TransformOutput,
  UnknownComponentsPolicy,
} from '../types/source.js';

// === USER ERROR HANDLING ===

// Export error utilities
export { isPluginError } from '../errors/index.js';

// === UNIFIED PLUGIN DEVELOPMENT ===

// Logger factory for users creating unified plugins
export { createLogger } from '../logging/index.js';
