/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import path from 'path';

import {
  DEFAULT_PARSE_FRONT_MATTER,
  normalizeUrl,
  parseMarkdownContentTitle,
} from '@docusaurus/utils';
import fs from 'fs-extra';

import { getLlmsTxtConfig, getMarkdownConfig } from '../config';
import { getErrorMessage } from '../errors';
import { extractHtmlMetadata } from './html-parser';
import { SourceDocument } from './source/document';
import { createFileUrlResolver, resolvePageLinks } from './source/links';
import {
  createSourceParser,
  DEFAULT_ADMONITION_KEYWORDS,
  getSourceFormat,
  preprocessSource,
} from './source/parser';
import { createSourceSerializer } from './source/serializer';
import {
  htmlPathToMdPath,
  normalizeCrossPlatformPath,
  PathManager,
} from '../filesystem/paths';
import { saveMarkdownFile } from '../generation/markdown-writer';
import { markdownNodeText, projectLlmsChildren } from '../visibility/ast';
import { originalParseFrontMatter } from '../visibility/front-matter';
import { mayHaveTags, withTagElements } from '../visibility/tags';

import type {
  CachedRouteInfo,
  DocInfo,
  Logger,
  MdastNode,
  MdastRoot,
  PluginOptions,
  SiteConfig,
} from '../types';
import type { LlmsOnlyNodes, SourcePage } from './source/document';

export type SourceProcessingResult =
  | {
      readonly kind: 'source';
      readonly doc: DocInfo;
      /** Partials and assets used, relative to the site directory. */
      readonly dependencies: readonly string[];
    }
  /** The page cannot be generated from source. */
  | { readonly kind: 'fallback'; readonly reasons: readonly string[] }
  /** There is nothing to generate from: built HTML is the only source. */
  | { readonly kind: 'no-source' };

/** Finished content of the `<llms-only>` tags of one file. */
export interface LlmsOnlyMarkdown {
  /** In document order. */
  readonly content: readonly LlmsOnlyNodes[];
  readonly footnotes: readonly MdastNode[];
  /** Partials and assets used, relative to the site directory. */
  readonly dependencies: readonly string[];
}

export interface SourceProcessor {
  process: (_route: CachedRouteInfo) => Promise<SourceProcessingResult>;
  /**
   * Generate only what the `<llms-only>` tags of a file hold, for a page
   * whose other content comes from built HTML.
   */
  processLlmsOnly: (
    _route: CachedRouteInfo,
    _filePath: string,
    _footnoteLabels: Set<string>
  ) => Promise<LlmsOnlyMarkdown>;
}

export interface SourceProcessorOptions {
  readonly config: PluginOptions;
  readonly siteConfig: Pick<
    SiteConfig,
    'baseUrl' | 'markdown' | 'staticDirectories'
  >;
  readonly siteDir: string;
  readonly outDir: string;
  readonly siteUrl: string;
  readonly logger: Logger;
  /** Routes by path */
  readonly routeLookup: Map<string, CachedRouteInfo>;
  /** Routes by absolute path of their source file */
  readonly sourceLookup: Map<string, CachedRouteInfo>;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value === 'number') {
    return String(value);
  }
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function isTitle(node: MdastNode | undefined): node is MdastNode {
  return node?.type === 'heading' && node.depth === 1;
}

/** How often to say that a page is still being generated. */
const SLOW_PAGE_INTERVAL_MS = 30_000;

/** Run a hook, naming it in the reason when it fails. */
async function runHook<T>(
  name: string,
  hook: () => T | Promise<T>,
  isExpected: (_value: unknown) => boolean,
  expected: string
): Promise<T> {
  let value: T;
  try {
    value = await hook();
  } catch (error) {
    throw new Error(`${name}: ${getErrorMessage(error)}`);
  }
  if (!isExpected(value)) {
    throw new Error(`${name}: must return ${expected}`);
  }
  return value;
}

/** Nodes of a hook can be shared by pages, and later steps edit the tree. */
function cloneNode(node: MdastNode): MdastNode {
  return node.children
    ? { ...node, children: node.children.map(cloneNode) }
    : { ...node };
}

/** Labels of references whose definition is not in the document. */
function unresolvedReferences(root: MdastRoot): string[] {
  const kinds: Record<string, string> = {
    definition: 'link',
    linkReference: 'link',
    imageReference: 'link',
    footnoteDefinition: 'footnote',
    footnoteReference: 'footnote',
  };
  const defined = new Set<string>();
  const referenced = new Map<string, string>();
  const collect = (node: MdastNode): void => {
    const kind = kinds[node.type];
    if (kind) {
      const key = `${kind}:${String(node.identifier).toLowerCase()}`;
      if (node.type.endsWith('Definition') || node.type === 'definition') {
        defined.add(key);
      } else {
        referenced.set(key, String(node.label ?? node.identifier));
      }
    }
    node.children?.forEach(collect);
  };
  collect(root);
  return [...referenced]
    .filter(([key]) => !defined.has(key))
    .map(([, label]) => label);
}

/**
 * Make the document start with one H1. Returns the title it ends up with.
 */
function applyTitle(root: MdastRoot, title: string): string {
  const [first] = root.children;
  if (isTitle(first)) {
    return markdownNodeText(first) || title;
  }
  // `<Banner />` above `# Title` leaves the title further down.
  const index = root.children.findIndex(
    (node) => isTitle(node) && markdownNodeText(node) === title
  );
  const heading =
    index >= 0
      ? root.children.splice(index, 1)
      : [
          {
            type: 'heading',
            depth: 1,
            children: [{ type: 'text', value: title }],
          },
        ];
  root.children.unshift(...heading);
  return title;
}

/**
 * Create the processor that generates Markdown from page source. It holds the
 * parsers and serializers of one build, so that pages do not each pay for
 * them.
 */
export function createSourceProcessor(
  options: SourceProcessorOptions
): SourceProcessor {
  const { config, siteConfig, siteDir, outDir, siteUrl, logger } = options;
  const markdown = getMarkdownConfig(config);
  const { enableLlmsFullTxt } = getLlmsTxtConfig(config);
  const { source } = markdown;
  const siteMarkdown = siteConfig.markdown;
  const links = source.links ?? 'resolve';
  const admonitionKeywords = [
    ...DEFAULT_ADMONITION_KEYWORDS,
    ...(source.admonitionKeywords ?? []),
  ];

  const parser = createSourceParser({
    remarkPlugins: source.remarkPlugins ?? [],
    htmlComments: siteMarkdown?.mdx1Compat?.comments !== false,
    logger,
  });
  const serializer = createSourceSerializer(
    config,
    logger,
    parser.toMarkdownExtensions
  );
  const pathManager = new PathManager(siteDir, config, outDir);
  const baseUrl = normalizeUrl([siteConfig.baseUrl, '/']);
  const documentOptions = {
    source,
    parser,
    serializer,
    markdownConfig: siteMarkdown,
    admonitionKeywords,
    logger,
    visibilityTags: markdown.visibilityTags,
    resolveFileUrl: createFileUrlResolver({
      siteDir,
      outDir,
      baseUrl,
      staticDirectories: siteConfig.staticDirectories ?? ['static'],
      sourceLookup: options.sourceLookup,
      links,
    }),
  };

  async function readPage(
    route: CachedRouteInfo,
    sourcePath: string | undefined,
    htmlPath: string
  ): Promise<SourcePage> {
    const shared = { sourcePath, routePath: route.path, siteDir, logger };
    if (!sourcePath || !/\.mdx?$/i.test(sourcePath)) {
      const { title, description } = extractHtmlMetadata(
        await fs.readFile(path.join(outDir, htmlPath), 'utf8')
      );
      return {
        ...shared,
        frontMatter: {},
        content: '',
        title,
        description: description || undefined,
      };
    }
    const { frontMatter, content: body } = await originalParseFrontMatter(
      siteMarkdown
    )({
      filePath: sourcePath,
      fileContent: await fs.readFile(sourcePath, 'utf8'),
      defaultParseFrontMatter: DEFAULT_PARSE_FRONT_MATTER,
    });
    const content = preprocessSource(
      body,
      sourcePath,
      siteMarkdown,
      admonitionKeywords
    );
    const hasTags = markdown.visibilityTags && mayHaveTags(body);
    // Only without a front matter title is the body parsed for one.
    const findHeading = (): string | undefined => {
      const format = getSourceFormat(
        sourcePath,
        frontMatter,
        siteMarkdown?.format
      );
      const parsed = parser.parse(content, format);
      const { children } =
        hasTags && format === 'md'
          ? withTagElements(parsed, content, (text) => parser.parse(text, 'md'))
          : parsed;
      const heading = (hasTags ? projectLlmsChildren(children) : children).find(
        isTitle
      );
      return heading && nonEmptyString(markdownNodeText(heading));
    };
    return {
      ...shared,
      frontMatter,
      content,
      title:
        nonEmptyString(frontMatter.title) ??
        (hasTags ? undefined : parseMarkdownContentTitle(body).contentTitle) ??
        findHeading() ??
        path.basename(sourcePath, path.extname(sourcePath)),
      description: nonEmptyString(frontMatter.description),
    };
  }

  const resolveLinks = (root: MdastRoot, route: CachedRouteInfo): void =>
    resolvePageLinks(root, {
      routePath: route.path,
      siteUrl,
      baseUrl,
      relativePaths: markdown.relativePaths,
      enableFiles: markdown.enableFiles,
      excludeRoutes: markdown.excludeRoutes,
      routeLookup: options.routeLookup,
    });

  /** What keeps a processed document from being published. */
  const problemsOf = (document: SourceDocument, root: MdastRoot): string[] =>
    (source.unknownComponents ?? 'fallback') === 'fallback'
      ? [
          ...document.problems,
          ...unresolvedReferences(root).map(
            (label) => `unresolved reference "${label}"`
          ),
        ]
      : [];

  const dependenciesOf = (document: SourceDocument): string[] =>
    [...document.dependencies]
      .map((file) => normalizeCrossPlatformPath(path.relative(siteDir, file)))
      .sort();

  async function processLlmsOnly(
    route: CachedRouteInfo,
    filePath: string,
    footnoteLabels: Set<string>
  ): Promise<LlmsOnlyMarkdown> {
    const page = await readPage(route, filePath, route.htmlPath ?? '');
    const document = new SourceDocument(page, documentOptions, footnoteLabels);
    const { content, footnotes } = await document.processLlmsOnly(
      getSourceFormat(filePath, page.frontMatter, siteMarkdown?.format)
    );
    // Later steps edit the tree, and hooks can return shared nodes.
    const result = {
      content: content.map(({ inline, nodes }) => ({
        inline,
        nodes: nodes.map(cloneNode),
      })),
      footnotes: footnotes.map(cloneNode),
    };
    const root: MdastRoot = {
      type: 'root',
      children: [
        ...result.content.map(({ nodes }) => ({
          type: 'root',
          children: nodes,
        })),
        ...result.footnotes,
      ],
    };
    resolveLinks(root, route);
    const problems = problemsOf(document, root);
    if (problems.length > 0) {
      throw new Error(
        `<llms-only> in ${path.relative(siteDir, filePath)}: ${problems.join('; ')}`
      );
    }
    return { ...result, dependencies: dependenciesOf(document) };
  }

  async function generate(
    route: CachedRouteInfo,
    htmlPath: string
  ): Promise<SourceProcessingResult> {
    const sourcePath = route.sourceFilePath
      ? path.resolve(siteDir, route.sourceFilePath)
      : undefined;
    const isMarkdownSource = /\.mdx?$/i.test(sourcePath ?? '');
    if (!isMarkdownSource && !source.renderPage) {
      return { kind: 'no-source' };
    }

    const page = await readPage(route, sourcePath, htmlPath);
    const document = new SourceDocument(page, documentOptions);
    const { context } = document;

    const { renderPage, transformOutput } = source;
    const rendered =
      renderPage &&
      (await runHook(
        'renderPage',
        () => renderPage(context),
        (value) =>
          value === undefined ||
          typeof value === 'string' ||
          Array.isArray((value as MdastRoot | null)?.children),
        'a string, an mdast root or undefined'
      ));
    let children: MdastNode[];
    if (rendered !== undefined) {
      children = await document.processRendered(rendered);
    } else if (isMarkdownSource && sourcePath) {
      children = await document.processPage(
        getSourceFormat(sourcePath, page.frontMatter, siteMarkdown?.format)
      );
    } else {
      return { kind: 'no-source' };
    }

    let root: MdastRoot = { type: 'root', children: children.map(cloneNode) };
    const firstParagraph = children.find((node) => node.type === 'paragraph');
    const description =
      page.description ??
      (firstParagraph ? markdownNodeText(firstParagraph) : '');

    let title = page.title;
    if (source.titleHeading !== false) {
      title = applyTitle(root, title);
    } else if (isTitle(children[0])) {
      title = markdownNodeText(children[0]) || title;
    }
    if (page.description && (source.description ?? 'omit') !== 'omit') {
      const nodes = await context.parse(page.description, { format: 'md' });
      root.children.splice(
        isTitle(root.children[0]) ? 1 : 0,
        0,
        ...(source.description === 'blockquote'
          ? [{ type: 'blockquote', children: nodes }]
          : nodes)
      );
    }

    root = await serializer.runPlugins(root, sourcePath);
    if (links === 'resolve') {
      resolveLinks(root, route);
    }

    const problems = problemsOf(document, root);
    if (problems.length > 0) {
      return { kind: 'fallback', reasons: problems };
    }

    let output = serializer.stringify(root);
    if (transformOutput) {
      const markdownText = output;
      output = await runHook(
        'transformOutput',
        () => transformOutput(markdownText, context),
        (value) => typeof value === 'string',
        'a string'
      );
    }

    const doc: DocInfo = {
      routePath: route.path,
      htmlPath,
      title,
      description,
      processingBackend: 'source',
    };
    const dependencies = dependenciesOf(document);

    if (markdown.enableFiles) {
      const mdPath = htmlPathToMdPath(htmlPath, outDir);
      await saveMarkdownFile(mdPath, output);
      return {
        kind: 'source',
        dependencies,
        doc: {
          ...doc,
          markdownFile: pathManager.getRelativeMarkdownPath(mdPath),
        },
      };
    }
    return {
      kind: 'source',
      dependencies,
      doc: enableLlmsFullTxt ? { ...doc, markdownContent: output } : doc,
    };
  }

  return {
    processLlmsOnly,
    process: async (route) => {
      if (!route.htmlPath) {
        return { kind: 'no-source' };
      }
      // A hook that never settles would otherwise let Node.js run out of work
      // and exit successfully, without any output or message.
      const slowPageTimer = setInterval(() => {
        logger.warn(
          `Still generating Markdown for ${route.path}. Does a hook in markdown.source wait for something that never happens?`
        );
      }, SLOW_PAGE_INTERVAL_MS);
      try {
        return await generate(route, route.htmlPath);
      } catch (error) {
        return { kind: 'fallback', reasons: [getErrorMessage(error)] };
      } finally {
        clearInterval(slowPageTimer);
      }
    },
  };
}
