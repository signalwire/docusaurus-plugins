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
const buildUrl = new URL('../build/', import.meta.url);
const readBuilt = (file) => readFile(new URL(file, buildUrl), 'utf8');
const [llmsTxt, llmsFullTxt, cacheJson, fixtureOutputs] = await Promise.all([
  readBuilt('llms.txt'),
  readBuilt('llms-full.txt'),
  readFile(
    new URL(
      '../.docusaurus/docusaurus-plugin-llms-txt/cache.json',
      import.meta.url
    ),
    'utf8'
  ),
  Promise.all(
    fixtures.map(async (fixture) => ({
      fixture,
      html: await readFile(fixture.htmlUrl, 'utf8'),
      markdown: await readFile(fixture.markdownUrl, 'utf8'),
    }))
  ),
]);

const cache = JSON.parse(cacheJson);
if (cache.schemaVersion !== 2) {
  throw new Error('The current LLM route cache schema was not persisted.');
}

/** What a built file must and must not contain. */
const expectations = {
  // Components, with rules of the plugin and of llms-source.ts.
  'docs/llms-source-markdown.md': {
    has: [
      'set to **Example**.',
      '**npm**\n\n```bash title="Terminal"\nnpm install example_sdk\n```',
      '> **Note: Before you start**',
      'Calls at 10:30 to sip:user@example.com are not directives.',
      'curl -X POST https://api.example.com/v2/calls',
      '```tsx title="EndpointExample/index.tsx"',
      '\n  readonly method?: string;\n',
      /!\[Docusaurus plushie\]\(\/assets\/images\/docusaurus-plushie-banner-\w+\.jpeg\)/,
      '<HomepageFeatures />',
      '[endpoint reference](/docs/llms-source-endpoint.md)',
    ],
    lacks: ['import Tabs', 'This comment', '<Tabs', '#call'],
  },
  'docs/llms-source-endpoint.md': {
    has: ['`POST /v2/calls`', '| `to`', 'This page describes one endpoint'],
    lacks: ['EndpointExample'],
  },

  // The tags on the site.
  'docs/llms-visibility-verification/index.html': {
    has: [
      'HUMAN_ONLY_BLOCK',
      'HUMAN_INLINE',
      'NESTED_IGNORE_OUTER',
      'NESTED_IGNORE_INNER',
      'human-only-heading',
      /\bid=["']?shared-heading["'\s>]/,
      /property=["']?og:description["']? content="Public verification page/,
    ],
    lacks: ['llm-only-heading', 'AI suffix'],
  },
  'docs/llms-visibility-commonmark/index.html': {
    has: ['HUMAN_ONLY_BLOCK', 'HUMAN_INLINE', /href=["']?\/docs\/intro\b/],
  },
  'blog/rss.xml': { has: ['LLM visibility in feeds', 'SHARED_EXCERPT'] },
  'blog/atom.xml': { has: ['LLM visibility in feeds', 'SHARED_EXCERPT'] },

  // The tags in the exports.
  'docs/llms-visibility-verification.md': {
    has: [
      'LLM_ONLY_BLOCK',
      'NESTED_ONLY_INSIDE_ONLY',
      'LLM_INLINE',
      '## Shared heading AI suffix',
      '[introduction](/docs/intro.md)',
    ],
    lacks: ['HUMAN_', 'IGNORE'],
  },
  'docs/llms-visibility-commonmark.md': {
    has: [
      '# LLM visibility in CommonMark LLM_ONLY_TITLE\n\nText with {braces} and LLM_INLINE.',
      '[introduction](/docs/intro.md)',
    ],
    lacks: ['HUMAN_'],
  },
  'blog/llm-visibility.md': {
    has: ['# LLM visibility in feeds LLM_ONLY_TITLE', 'LLM_ONLY_CHART as text.'],
  },
  'llms-full.txt': { has: ['LLM_ONLY_BLOCK'], lacks: ['HUMAN_'] },
};
for (const [file, { has = [], lacks = [] }] of Object.entries(expectations)) {
  const content = await readBuilt(file);
  const contains = (part) =>
    typeof part === 'string' ? content.includes(part) : part.test(content);
  const missing = has.filter((part) => !contains(part));
  const extra = [...lacks, '<llms-'].filter(contains);
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `${file} lacks ${JSON.stringify(missing.map(String))} and must not have ${JSON.stringify(extra)}.`
    );
  }
}

// Nothing of `<llms-only>` may be published for people, in any file.
const publicFiles = (await readdir(buildUrl, { recursive: true })).filter(
  (file) => /\.(?:html|js|json|xml|css|map)$/.test(file)
);
await Promise.all(
  publicFiles.map(async (file) => {
    if (/LLM_ONLY|LLM_INLINE|_INSIDE_|<llms-/.test(await readBuilt(file))) {
      throw new Error(`Content for LLMs or a visibility tag is in ${file}.`);
    }
  })
);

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
