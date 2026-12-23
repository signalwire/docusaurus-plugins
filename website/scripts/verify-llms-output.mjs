/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { readdir, readFile } from 'node:fs/promises';

const fixtures = [
  {
    routePath: '/docs/unlisted-llm-index-verification',
    title: 'Unlisted LLM Index Verification',
    marker: 'LLMS_UNLISTED_REGRESSION_MARKER',
    htmlUrl: new URL(
      '../build/docs/unlisted-llm-index-verification/index.html',
      import.meta.url
    ),
    markdownUrl: new URL(
      '../build/docs/unlisted-llm-index-verification.md',
      import.meta.url
    ),
  },
  {
    routePath: '/blog/unlisted-llm-blog-verification',
    title: 'Unlisted Blog LLM Index Verification',
    marker: 'LLMS_UNLISTED_BLOG_REGRESSION_MARKER',
    htmlUrl: new URL(
      '../build/blog/unlisted-llm-blog-verification/index.html',
      import.meta.url
    ),
    markdownUrl: new URL(
      '../build/blog/unlisted-llm-blog-verification.md',
      import.meta.url
    ),
  },
  {
    routePath: '/unlisted-llm-page-verification',
    title: 'Unlisted Page LLM Index Verification',
    marker: 'LLMS_UNLISTED_PAGE_REGRESSION_MARKER',
    htmlUrl: new URL(
      '../build/unlisted-llm-page-verification/index.html',
      import.meta.url
    ),
    markdownUrl: new URL(
      '../build/unlisted-llm-page-verification.md',
      import.meta.url
    ),
  },
];
const llmsTxtUrl = new URL('../build/llms.txt', import.meta.url);
const llmsFullTxtUrl = new URL('../build/llms-full.txt', import.meta.url);
const cacheUrl = new URL(
  '../.docusaurus/docusaurus-plugin-llms-txt/cache.json',
  import.meta.url
);
const visibilityHtmlUrl = new URL(
  '../build/docs/llms-visibility-verification/index.html',
  import.meta.url
);
const visibilityMarkdownUrl = new URL(
  '../build/docs/llms-visibility-verification.md',
  import.meta.url
);
const fallbackHtmlUrl = new URL(
  '../build/docs/llms-visibility-html-fallback/index.html',
  import.meta.url
);
const fallbackMarkdownUrl = new URL(
  '../build/docs/llms-visibility-html-fallback.md',
  import.meta.url
);
const [
  llmsTxt,
  llmsFullTxt,
  cacheJson,
  fixtureOutputs,
  visibilityHtml,
  visibilityMarkdown,
  fallbackHtml,
  fallbackMarkdown,
] = await Promise.all([
  readFile(llmsTxtUrl, 'utf8'),
  readFile(llmsFullTxtUrl, 'utf8'),
  readFile(cacheUrl, 'utf8'),
  Promise.all(
    fixtures.map(async (fixture) => ({
      fixture,
      html: await readFile(fixture.htmlUrl, 'utf8'),
      markdown: await readFile(fixture.markdownUrl, 'utf8'),
    }))
  ),
  readFile(visibilityHtmlUrl, 'utf8'),
  readFile(visibilityMarkdownUrl, 'utf8'),
  readFile(fallbackHtmlUrl, 'utf8'),
  readFile(fallbackMarkdownUrl, 'utf8'),
]);

const cache = JSON.parse(cacheJson);
if (cache.schemaVersion !== 2) {
  throw new Error('The current LLM route cache schema was not persisted.');
}

const sharedHeadingPattern = /\bid=(?:["']shared-heading["']|shared-heading)(?:\s|>)/;
const publicDescription = 'Public verification page for audience-specific documentation.';
const ogDescriptionTag =
  visibilityHtml.match(
    /<meta\b(?=[^>]*property=["']?og:description["']?)[^>]*>/i
  )?.[0] ?? '';

if (
  !visibilityHtml.includes('HUMAN_ONLY_BLOCK') ||
  !visibilityHtml.includes('NESTED_IGNORE_OUTER') ||
  !visibilityHtml.includes('NESTED_IGNORE_INNER') ||
  visibilityHtml.includes('LLM_ONLY_BLOCK') ||
  visibilityHtml.includes('llm-only-heading') ||
  !visibilityHtml.includes('human-only-heading') ||
  !sharedHeadingPattern.test(visibilityHtml) ||
  visibilityHtml.includes('shared-heading-ai-suffix') ||
  visibilityHtml.includes('Shared heading AI suffix') ||
  !ogDescriptionTag.includes(publicDescription) ||
  ogDescriptionTag.includes('LLM_ONLY')
) {
  throw new Error('The built human page has incorrect LLM visibility semantics.');
}

// Nothing of `<llms-only>` may be published for people, in any file.
const buildUrl = new URL('../build/', import.meta.url);
const publicFiles = (await readdir(buildUrl, { recursive: true })).filter(
  (file) => /\.(?:html|js|json|xml|css)$/.test(file)
);
await Promise.all(
  publicFiles.map(async (file) => {
    const content = await readFile(new URL(file, buildUrl), 'utf8');
    if (
      /LLM_ONLY|LLM_INLINE|NESTED_ONLY_INSIDE_ONLY|ONLY_INSIDE_IGNORE|<llms-/.test(
        content
      )
    ) {
      throw new Error(`Content for LLMs or a visibility tag is in ${file}.`);
    }
  })
);

if (
  !fallbackHtml.includes('FALLBACK_HUMAN_ONLY') ||
  fallbackHtml.includes('FALLBACK_LLM_ONLY') ||
  fallbackHtml.includes('fallback-llm-heading') ||
  !fallbackHtml.includes('fallback-human-heading') ||
  !fallbackMarkdown.includes('FALLBACK\\_LLM\\_ONLY') ||
  fallbackMarkdown.includes('FALLBACK_HUMAN_ONLY') ||
  !fallbackMarkdown.includes('[introduction](/docs/intro.md)') ||
  !fallbackMarkdown.includes('[reference introduction](/docs/intro.md)') ||
  !fallbackMarkdown.includes('https://example.com/logo.png') ||
  fallbackMarkdown.includes('fallback-introduction') ||
  fallbackMarkdown.includes('fallback-logo') ||
  !fallbackMarkdown.includes('An empty included-only span disappears: beforeafter.') ||
  fallbackMarkdown.includes('<!-- -->') ||
  !fallbackMarkdown.includes('Inline fallback cases: abc; a b c; a (b), c.')
) {
  throw new Error('The page generated from HTML has incorrect visibility semantics.');
}

for (const required of [
  'LLM_ONLY_BLOCK',
  'NESTED_ONLY_INSIDE_ONLY',
  'LLM_INLINE',
  '## Shared heading AI suffix',
  '[introduction](/docs/intro.md)',
]) {
  if (!visibilityMarkdown.includes(required)) {
    throw new Error(`Generated Markdown is missing visibility content: ${required}`);
  }
}

for (const forbidden of [
  'HUMAN_ONLY_BLOCK',
  'HUMAN_INLINE',
  'NESTED_IGNORE_INSIDE_ONLY',
  'ONLY_INSIDE_IGNORE',
  'NESTED_IGNORE_OUTER',
  'NESTED_IGNORE_INNER',
  '<llms-only>',
  '<llms-ignore>',
]) {
  if (visibilityMarkdown.includes(forbidden)) {
    throw new Error(`Generated Markdown leaked visibility content: ${forbidden}`);
  }
}

if (
  !llmsFullTxt.includes('LLM_ONLY_BLOCK') ||
  llmsFullTxt.includes('HUMAN_ONLY_BLOCK')
) {
  throw new Error('llms-full.txt has incorrect LLM visibility semantics.');
}

const visibilityRoute = cache.routes?.find(
  (route) => route.path === '/docs/llms-visibility-verification'
);
if (
  visibilityRoute?.processingBackend !== 'source' ||
  visibilityRoute?.sourceFilePath !== 'docs/llms-visibility-verification.mdx'
) {
  throw new Error('The visibility fixture was not generated from route source.');
}

const fallbackRoute = cache.routes?.find(
  (route) => route.path === '/docs/llms-visibility-html-fallback'
);
if (fallbackRoute?.processingBackend !== 'html') {
  throw new Error('The fallback fixture did not use the HTML backend.');
}

for (const { fixture, html, markdown } of fixtureOutputs) {
  if (!html.includes(fixture.marker) || !markdown.includes(fixture.title)) {
    throw new Error(
      `The unlisted verification content was not built for ${fixture.routePath}.`
    );
  }

  const cachedRoute = cache.routes?.find(
    (route) => route.path === fixture.routePath
  );
  if (cachedRoute?.isUnlisted !== true) {
    throw new Error(
      `The unlisted flag was not cached for ${fixture.routePath}.`
    );
  }
}

for (const [filename, content] of [
  ['llms.txt', llmsTxt],
  ['llms-full.txt', llmsFullTxt],
]) {
  for (const fixture of fixtures) {
    if (content.includes(fixture.title)) {
      throw new Error(
        `Unlisted content for ${fixture.routePath} leaked into ${filename}.`
      );
    }
  }
}

console.log(
  'Verified unlisted indexing, source processing, and LLM visibility output.'
);
