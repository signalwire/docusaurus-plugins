/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import path from 'path';

import { normalizeUrl } from '@docusaurus/utils';
import fs from 'fs-extra';

import { convertHtmlToMarkdown, extractHtmlMetadata } from './html-parser.js';
import { getLlmsTxtConfig, getMarkdownConfig } from '../config/index.js';
import { getErrorMessage } from '../errors/index.js';
import { SourceDocument } from './source/document.js';
import { resolvePageLinks } from './source/links.js';
import { cloneNode, nodeText } from './source/phrasing.js';
import { createSourceReader } from './source/reader.js';
import { createSourceSerializer } from './source/serializer.js';
import { createSiteCompilers } from './source/site-compilers.js';
import { createSiteFiles } from './source/site-files.js';
import {
  buildSiteUrl,
  htmlPathToMdPath,
  PathManager,
} from '../filesystem/paths.js';
import { saveMarkdownFile } from '../generation/markdown-writer.js';
import { hasLlmsTag, UnhandledTagError } from '../llms-tags.js';

import type {
  CachedRouteInfo,
  DocInfo,
  Logger,
  MdastNode,
  MdastRoot,
  PluginOptions,
  SiteBuild,
  SiteConfig,
} from '../types/index.js';
import type { SourcePage } from './source/document.js';

export interface PageExporter {
  /** Write the Markdown of one page. */
  readonly exportPage: (_route: CachedRouteInfo) => Promise<DocInfo>;
  /** Report the components and expressions that have no Markdown form. */
  readonly reportUnhandled: () => void;
}

/** How often to say that a page is still being exported. */
const SLOW_PAGE_INTERVAL_MS = 30_000;

/** How many pages to name for one component. */
const NAMED_PAGES = 5;

function nonEmptyString(value: unknown): string | undefined {
  const text = String(value ?? '').trim();
  return text === '' ? undefined : text;
}

const isTitle = (node: MdastNode | undefined): node is MdastNode =>
  node?.type === 'heading' && node.depth === 1;

/** Make the document start with one H1. Returns the title it ends up with. */
function applyTitle(root: MdastRoot, title: string): string {
  const [first] = root.children;
  if (isTitle(first)) {
    return nodeText(first) || title;
  }
  // `<Banner />` above `# Title` leaves the title further down.
  const index = root.children.findIndex(
    (node) => isTitle(node) && nodeText(node) === title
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

/** Run a hook, naming it when it fails. */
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

/**
 * Create the exporter of one build. Pages with a Markdown file are exported
 * from it, all others from their built HTML.
 */
export async function createPageExporter(options: {
  readonly config: PluginOptions;
  readonly siteConfig: SiteConfig;
  readonly build: SiteBuild | undefined;
  readonly siteDir: string;
  readonly outDir: string;
  readonly logger: Logger;
  readonly routeLookup: Map<string, CachedRouteInfo>;
}): Promise<PageExporter> {
  const { config, siteConfig, siteDir, outDir, logger, routeLookup } = options;
  const markdown = getMarkdownConfig(config);
  const { renderPage, transformOutput } = markdown;
  const { enableLlmsFullTxt } = getLlmsTxtConfig(config);
  const wantsMarkdown = markdown.enableFiles || enableLlmsFullTxt;
  const siteUrl = buildSiteUrl(siteConfig);
  const baseUrl = normalizeUrl([siteConfig.baseUrl, '/']);
  const pathManager = new PathManager(siteDir, config, outDir);

  const compilers = await createSiteCompilers(
    siteDir,
    siteConfig,
    options.build
  );
  const reader = createSourceReader({
    compilers,
    markdownConfig: siteConfig.markdown,
    mdxRemarkPlugins: markdown.mdxRemarkPlugins,
    logger,
  });
  const documentOptions = {
    components: markdown.components,
    unknownComponents: markdown.unknownComponents,
    reader,
    compilers,
    serializer: createSourceSerializer(
      config,
      logger,
      reader.toMarkdownExtensions
    ),
    files: createSiteFiles({
      siteDir,
      outDir,
      baseUrl,
      staticDirectories: siteConfig.staticDirectories,
      aliases: markdown.aliases,
    }),
  };
  const unhandled = new Map<string, string[]>();

  async function openPage(
    route: CachedRouteInfo,
    htmlPath: string
  ): Promise<{ page: SourcePage; document: SourceDocument; html?: string }> {
    const compiler = compilers.forRoute(route.path);
    const sourcePath = route.sourceFilePath
      ? path.resolve(siteDir, route.sourceFilePath)
      : undefined;
    const shared = { sourcePath, routePath: route.path, siteDir, logger };
    if (sourcePath && /\.mdx?$/i.test(sourcePath)) {
      const source = await reader.readFile(sourcePath, compiler);
      const { frontMatter, content, contentTitle } = source;
      const page = {
        ...shared,
        frontMatter,
        content,
        title:
          nonEmptyString(frontMatter.title) ??
          contentTitle ??
          path.basename(sourcePath, path.extname(sourcePath)),
        description: nonEmptyString(frontMatter.description),
      };
      return {
        page,
        document: new SourceDocument(page, documentOptions, compiler, source),
      };
    }
    const html = await fs.readFile(path.join(outDir, htmlPath), 'utf8');
    const { title, description } = extractHtmlMetadata(html);
    const page = {
      ...shared,
      frontMatter: {},
      content: '',
      title,
      description: nonEmptyString(description),
    };
    return {
      page,
      document: new SourceDocument(page, documentOptions, compiler),
      html,
    };
  }

  /** Turn processed nodes into the finished text of a page. */
  async function writeDocument(
    nodes: readonly MdastNode[],
    page: SourcePage
  ): Promise<{ title: string; output: string }> {
    const { serializer } = documentOptions;
    let root: MdastRoot = { type: 'root', children: nodes.map(cloneNode) };
    const title = applyTitle(root, page.title);
    root = await serializer.runPlugins(root, page.sourcePath);
    resolvePageLinks(root, {
      routePath: page.routePath,
      siteUrl,
      baseUrl,
      relativePaths: markdown.relativePaths,
      enableFiles: markdown.enableFiles,
      excludeRoutes: markdown.excludeRoutes,
      routeLookup,
    });
    return { title, output: serializer.stringify(root) };
  }

  const convertHtml = (html: string, route: CachedRouteInfo): string =>
    convertHtmlToMarkdown(
      html,
      {
        ...markdown,
        rehypeProcessLinks: true,
        baseUrl: siteUrl,
        fullConfig: config,
        logger,
        routeLookup,
      },
      route.contentSelectors
    );

  async function exportPage(
    route: CachedRouteInfo,
    htmlPath: string
  ): Promise<DocInfo> {
    const { page, document, html } = await openPage(route, htmlPath);
    const { context } = document;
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

    let doc: DocInfo = {
      routePath: route.path,
      htmlPath,
      title: page.title,
      description: page.description ?? '',
      processingBackend: 'html',
    };
    let output = '';
    if (html === undefined || rendered !== undefined) {
      const nodes = await document.process(rendered);
      const written = await writeDocument(nodes, page);
      const paragraph = nodes.find((node) => node.type === 'paragraph');
      doc = {
        ...doc,
        title: written.title,
        description: page.description ?? (paragraph ? nodeText(paragraph) : ''),
        processingBackend: 'source',
      };
      output = written.output;
    } else if (hasLlmsTag(html)) {
      // From a partial that a React page imports
      throw new UnhandledTagError(route.path);
    } else if (wantsMarkdown) {
      output = convertHtml(html, route);
    }
    for (const name of document.unhandled) {
      unhandled.set(name, [...(unhandled.get(name) ?? []), route.path]);
    }
    if (!wantsMarkdown) {
      return doc;
    }

    if (transformOutput) {
      const text = output;
      output = await runHook(
        'transformOutput',
        () => transformOutput(text, context),
        (value) => typeof value === 'string',
        'a string'
      );
    }
    if (!markdown.enableFiles) {
      return { ...doc, markdownContent: output };
    }
    const mdPath = htmlPathToMdPath(htmlPath, outDir);
    await saveMarkdownFile(mdPath, output);
    return {
      ...doc,
      markdownFile: pathManager.getRelativeMarkdownPath(mdPath),
    };
  }

  return {
    exportPage: async (route) => {
      // A hook that never settles would otherwise let Node.js run out of work
      // and exit successfully, without any output or message.
      const slowPageTimer = setInterval(() => {
        logger.warn(
          `Still exporting ${route.path}. Does a hook in the markdown options wait for something that never happens?`
        );
      }, SLOW_PAGE_INTERVAL_MS);
      try {
        return await exportPage(route, route.htmlPath ?? '');
      } finally {
        clearInterval(slowPageTimer);
      }
    },
    reportUnhandled: () => {
      if (unhandled.size === 0) {
        return;
      }
      const lines = [...unhandled]
        .sort(([, left], [, right]) => right.length - left.length)
        .map(([name, routes]) => {
          const more = routes.length - NAMED_PAGES;
          return `- ${name} on ${routes.sort().slice(0, NAMED_PAGES).join(', ')}${
            more > 0 ? ` and ${more} more` : ''
          }`;
        });
      const { unknownComponents } = markdown;
      const effect = ['keep', 'throw'].includes(unknownComponents)
        ? 'the exports have them as written'
        : 'the exports leave them out';
      const message = `These have no Markdown form, so ${effect}:
${lines.join('\n')}
Add a rule for each component to markdown.components, or one for all to markdown.unknownComponents.`;
      if (unknownComponents === 'throw') {
        logger.report('throw', message);
      }
      logger.warn(message);
    },
  };
}
