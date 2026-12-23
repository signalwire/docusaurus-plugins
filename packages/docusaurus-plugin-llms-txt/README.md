# @signalwire/docusaurus-plugin-llms-txt

> **📣 Version 2.0 Documentation** This documentation is for version 2.0, which includes breaking
> API changes. If you're using version 1.x, please refer to the
> [v1.2.2 documentation on npm](https://www.npmjs.com/package/@signalwire/docusaurus-plugin-llms-txt/v/1.2.2).

A Docusaurus plugin that transforms your documentation into AI-friendly formats. It automatically
converts your site's rendered HTML pages into clean markdown files and generates an `llms.txt` index
file, making your documentation easily consumable by Large Language Models while preserving the
human-readable experience.

**Perfect for**: API documentation, internal knowledge bases, developer resources, and any
documentation that you want to make accessible to AI assistants, chatbots, or LLM-powered tools.

## Compatibility

|            | Supported                               |
| ---------- | --------------------------------------- |
| Docusaurus | `^3.10.0`                               |
| Node.js    | `>=20.0`                                |
| React      | supplied by Docusaurus (`^18` or `^19`) |

`@docusaurus/core` is a **peer dependency** supplied by your site, so this plugin does not install a
second copy of the Docusaurus application. The directly imported build helpers `@docusaurus/logger`,
`@docusaurus/utils`, and `@docusaurus/utils-validation` are runtime dependencies of the plugin.

## How It Works

By default, this plugin processes the **final HTML output** after Docusaurus builds your site. This
captures rendered components, resolved data, and content that only exists after build time. With
[`contentSource: 'source'`](#markdown-from-source) it uses the original Markdown/MDX files instead
and can use the final HTML of pages that need Docusaurus rendering. Either way it runs after the
build, when Docusaurus exposes the final routes.

## Features

- 🔄 **HTML to Markdown Conversion**: Automatically converts your Docusaurus HTML pages to clean
  markdown files
- 🧩 **Markdown from Source**: Optionally generates Markdown from your MDX files, with hooks for
  your own React components and API pages
- 📝 **llms.txt Generation**: Creates a comprehensive index file with links to all your
  documentation
- 🗂️ **Section-Based Organization**: Intuitive section-based organization with route precedence
  logic
- ⚡ **Smart Caching**: Efficient caching system for fast incremental builds
- 🎯 **Content Filtering**: Flexible filtering by content type (docs, blog, pages) and custom
  patterns
- 📎 **File Attachments**: Include local files (OpenAPI specs, schemas, guides) with YAML/JSON
  formatting preservation
- 🔗 **External Links**: Organize external URLs within sections or optional sections
- 💻 **CLI Commands**: Standalone CLI for generation and cleanup operations
- 🎨 **Customizable Content Extraction**: Configurable CSS selectors for precise content extraction
- 🔗 **Link Management**: Smart internal link processing with relative/absolute path options

## Core Concepts

### Output Files

- **`llms.txt`** - Hierarchical index file with links to all your documentation, organized by
  sections
- **Individual markdown files** - Clean .md versions of each page, mirroring your route structure
- **`llms-full.txt`** - Optional single file containing all content, useful for complete exports

### Section Organization

Content is organized into logical sections that help AI systems understand documentation structure.
You can define sections in two ways:

#### Manual Sections

Define sections explicitly with custom names, descriptions, and route patterns:

```typescript
sections: [
  {
    id: 'api-docs',
    name: 'API Reference',
    routes: [{ route: '/api/**' }],
  },
];
```

#### Auto-Generated Sections

For routes not matching any manual section, the plugin auto-generates sections based on URL path
segments. Use `autoSectionDepth` to control which path level becomes top-level sections:

**With `autoSectionDepth: 1`** (group by first segment):

- `/blog/post-1.md` → "Blog" section
- `/blog/post-2.md` → "Blog" section
- `/docs/intro.md` → "Docs" section

**With `autoSectionDepth: 2`** (group by second segment):

- `/docs/advanced/plugin.md` → "Advanced" section
- `/docs/tutorial-basics/intro.md` → "Tutorial Basics" section
- `/blog/post-1.md` → "Post 1" section (falls back to depth 1)

Routes shallower than `autoSectionDepth` automatically fall back to their actual depth, ensuring all
content is included.

Documents within each section are sorted by **path hierarchy** (depth-first, then lexicographic),
ensuring related content stays grouped together (e.g., `/api/methods/*` before `/api/guides/*`).

### Content Processing Pipeline

HTML → Content Extraction (CSS selectors) → HTML Processing (rehype) → Markdown Conversion (remark)
→ Clean Output

With `contentSource: 'source'`: MDX → `source` hooks → Markdown processing (remark) → Clean Output.
See [Markdown from source](#markdown-from-source).

### Route Patterns

Use glob patterns like `/docs/**` or `/api/*` to filter and organize content. Routes determine both
what gets processed and how it's organized in sections.

### Default Excluded Routes

The plugin automatically excludes common Docusaurus-generated pages from processing. These defaults
apply to all three `excludeRoutes` options (`markdown`, `llmsTxt`, and
`ui.copyPageContent.display`):

- `/search` - Search page
- `/404.html` - 404 error page
- `/tags` - Global tags index
- `/tags/**` - Individual tag pages
- `/blog/tags` - Blog tags index
- `/blog/tags/**` - Individual blog tag pages
- `/blog/archive` - Blog archive page
- `/blog/authors` - Blog authors index
- `/blog/authors/**` - Individual author pages

You can add your own patterns to any `excludeRoutes` array, which will be merged with these
defaults:

```typescript
{
  markdown: {
    excludeRoutes: ['/admin/**', '/internal/**'], // Merged with defaults
  },
}
```

## Installation

```bash
npm install @signalwire/docusaurus-plugin-llms-txt
# or
yarn add @signalwire/docusaurus-plugin-llms-txt
```

## Quick Start

### Basic Setup

Add the plugin to your `docusaurus.config.ts`:

```typescript
import type { Config } from '@docusaurus/types';
import type { PluginOptions } from '@signalwire/docusaurus-plugin-llms-txt/public';

const config: Config = {
  plugins: [
    [
      '@signalwire/docusaurus-plugin-llms-txt',
      {
        markdown: {
          enableFiles: true,
          includeBlog: false,
          includePages: false,
          includeDocs: true,
        },
        llmsTxt: {
          enableLlmsFullTxt: false,
          includeBlog: false,
          includePages: false,
          includeDocs: true,
        },
      } satisfies PluginOptions,
    ],
  ],
};

export default config;
```

Build your site and the plugin will automatically generate:

- `build/llms.txt` - Hierarchical index of your documentation
- `build/**/*.md` - Individual markdown files for each page (mirrors your route structure)

## LLM content visibility

Two tags decide who gets a piece of content. They work in every Markdown file of the site as soon as
the plugin is installed: docs, versioned docs, blog posts, pages and partials.

```mdx
Shared content.

<llms-ignore>

## Try it

<InteractiveDemo />

</llms-ignore>

<llms-only>

The demo on this page sends `GET /users` and prints the response.

</llms-only>

Also inline: humans see <llms-ignore>this</llms-ignore><llms-only>that</llms-only>.
```

| Output                                        | `<llms-only>` | `<llms-ignore>` |
| --------------------------------------------- | ------------- | --------------- |
| HTML, JavaScript, table of contents, feeds    | Absent        | Included        |
| Page titles and descriptions in HTML          | Absent        | Included        |
| Per-page `.md` files and `llms-full.txt`      | Included      | Absent          |
| Titles and extracted descriptions, `llms.txt` | Included      | Absent          |

The tags are applied to the source text before Docusaurus compiles it, in `docusaurus build` and
`docusaurus start`. The content of `<llms-only>` never enters a bundle, and `<llms-ignore>` leaves
no wrapper element behind. Tags shown in code blocks and inline code stay as they are. Files without
the tags are not changed.

After a build the plugin checks every HTML and JavaScript file and fails if a tag or the text of an
`<llms-only>` is in there.

Nested tags are resolved from the inside out:

| Nesting                                | Markdown                                                        |
| -------------------------------------- | --------------------------------------------------------------- |
| `<llms-only>` inside `<llms-only>`     | The inner content is unwrapped and included once.               |
| `<llms-ignore>` inside `<llms-only>`   | The ignored content is removed from the included outer content. |
| `<llms-only>` inside `<llms-ignore>`   | The entire ignored outer content is removed.                    |
| `<llms-ignore>` inside `<llms-ignore>` | The entire ignored outer content is removed.                    |

### Rules for the tags

- They take no attributes and need a closing tag. A mistake fails the build with file and line.
- They wrap Markdown, not code: they cannot be used in `{expressions}` or in `export`ed JSX.
- A footnote defined inside `<llms-only>` can only be used there. Link definitions
  (`[name]: ./page.md`) can be shared, and stay in the page if something else uses them.
- Prefer an explicit `description` in the front matter of a page that starts with one of the tags.
  Without one, humans get the first visible text.

### Tags and Markdown from HTML

With `contentSource: 'html'` the HTML of a tagged page contains an empty
`<template data-llms="...">` where Markdown differs. It holds an opaque id, never content. The
content is read from the source file after the build and rendered like
[Markdown from source](#markdown-from-source), including your `source.components`. Two places are
not supported there, because the page does not render markers in them:

- Directly inside a component that only accepts certain children, such as `<Tabs>`. Put the tag
  inside `<TabItem>`.
- In the `#` heading of a blog post. The build prints a warning.

With `contentSource: 'source'` pages contain no markers. If such a page has to fall back to HTML, or
a React page imports a tagged Markdown file, no Markdown is written for it, and
[`onSourceFallback`](#markdownoptions) decides how that is reported. To generate its Markdown from
HTML, give it a [route rule](#routerule) with `contentSource: 'html'`.

Set `markdown.visibilityTags: false` to turn all of this off, for example if your site has
components of its own for these tags.

## Markdown from source

By default Markdown is generated from the built HTML. Set `contentSource: 'source'` to generate it
from each page's `.md`/`.mdx` file instead. Source keeps what HTML loses, such as code block
languages, tables and component structure, and lets you decide what your own components become.

```typescript
{
  markdown: {
    contentSource: 'source', // 'html' is the default
    routeRules: [
      // Per route, in either direction. The most specific rule that sets it wins.
      { route: '/docs/legacy/**', contentSource: 'html' },
    ],
  },
}
```

Setting it back to `'html'` restores the previous output: `source` is only read for routes that use
source, and the options that work on HTML (`contentSelectors`, `rehypeProcessTables` and the rehype
plugins) only apply to HTML routes. `remarkPlugins`, `beforeDefaultRemarkPlugins`, `remarkGfm` and
`remarkStringify` apply to both.

What you get without further options:

- Every document starts with one `# Title`: the page's own H1, else the front matter `title`.
- Imported `.md`/`.mdx` partials are inlined, including nested ones, `props` and `props.children`.
- `import`, `export`, MDX comments, HTML comments and heading ids (`{#id}`) are dropped.
- Static expressions such as `{version}` with `export const version = '2.1'` are evaluated. They are
  read from the syntax tree; no page code runs.
- JSON files are read where a page imports them (`import data from './data.json'`) or requires them
  (`{...require('./data.json')}`), so their values reach expressions and component rules.
- Code blocks are copied verbatim. The info string is reduced to the language.
- HTML written as JSX (`<br />`, `<img>`, `<table>`, `<details>`, ...) becomes Markdown.
- Admonitions become quotes: `> **Note:** ...`.
- Links to source files and to routes follow `relativePaths` and `enableFiles`, as in HTML mode.
- Local images link to their built copy.

Docs, versioned docs, blog posts and Markdown pages have a source file. Generated index pages, tag
pages, blog lists and React pages do not: they use HTML, unless [`renderPage`](#whole-pages) returns
something for them.

### Components without a rule

A component you have no [rule](#components) for stays in the Markdown as written: its tag and props,
with the content inside processed like the rest of the page. So does everything else the plugin
cannot work out from the files, such as an expression that calls code, or a link, partial or JSON
file that does not exist.

```mdx
<Card title='Start here' icon={<Rocket />}>
  Read the [guide](./guide.mdx) for version {version}.
</Card>

<PricingTable />
```

becomes

```mdx
<Card title='Start here' icon={<Rocket />}>
  Read the [guide](/docs/guide.md) for version 2.1.
</Card>

<PricingTable />
```

A component such as `<PricingTable />`, whose content is in its code, says nothing to a reader of
the Markdown. Give it a rule, or set `source.unknownComponents`:

| Value              | A component without a rule                                                     |
| ------------------ | ------------------------------------------------------------------------------ |
| `'keep'` (default) | Stays as written.                                                              |
| `'fallback'`       | The whole page uses its built HTML, see [Fallback to HTML](#fallback-to-html). |
| `'unwrap'`         | Only its content stays.                                                        |
| `'remove'`         | Is dropped with its content.                                                   |

### Fallback to HTML

A page uses its built HTML instead when its file has a syntax error or one of your hooks throws.
With `unknownComponents: 'fallback'` it also does for a component without a rule, an expression that
calls code, and an unresolved partial, JSON file or link. Reasons are logged as a summary after
processing:

```text
Markdown from source: 47 from source, 1 fell back to HTML, 14 without a Markdown source. Reasons:
- component <PricingTable>: 1 (/docs/pricing)
```

Use `onSourceFallback: 'throw'` to fail a build that has fallbacks. Together with
`unknownComponents: 'fallback'` it makes sure that every component has a rule.

A hook that throws, or returns something else than documented, only affects its own page. A hook
that never settles blocks the build: a warning names the page every 30 seconds.

### Components

`source.components` maps a tag name to `'unwrap'` (keep the children), `'remove'`, or a handler:

```typescript
import type {
  ComponentHandler,
  SourceOptions,
} from '@signalwire/docusaurus-plugin-llms-txt/public';

// <TabItem label="npm">...</TabItem>
const TabItem: ComponentHandler = async (node, ctx) => {
  const { label, value } = ctx.attributes(node);
  return [
    {
      type: 'paragraph',
      children: [{ type: 'strong', children: [{ type: 'text', value: String(label ?? value) }] }],
    },
    ...(await ctx.children(node)),
  ];
};

// <Endpoint method="GET" path="/users" />
const Endpoint: ComponentHandler = (node, ctx) => {
  const { method, path } = ctx.attributes(node);
  return path ? `**Endpoint:** \`${method} ${path}\`` : undefined;
};

const source: SourceOptions = {
  components: { Tabs: 'unwrap', TabItem, Endpoint, Icon: 'remove' },
};
```

A handler returns, or resolves to:

| Return value                 | Result                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------- |
| `MdastNode` or `MdastNode[]` | Used in place of the element. MDX nodes in it are processed.                          |
| `string`                     | Parsed as Markdown (CommonMark and GFM). `{` and `<` are plain text or HTML, not MDX. |
| `null`                       | The element is removed.                                                               |
| `undefined`                  | Not handled: built-in handling applies, then `unknownComponents`.                     |

Rules also apply to partials (by the name they are imported as), to HTML elements (`img`, `kbd`) and
to `Admonition`, which stands for `:::` blocks with the attributes `type` and `title`. A handler can
be called for an inline element (`node.type === 'mdxJsxTextElement'`), a heading or a table cell.
Block results are flattened where only inline content fits, so handlers need no special case.

Adjacent lists in one document alternate between `-` and `*` markers, as Markdown requires. Return a
single `list` with several `listItem` children where you want one list.

### Whole pages

`source.renderPage` runs before a page is parsed and can replace it, for example with Markdown
written from an OpenAPI file. Return a Markdown string, an mdast root, or `undefined` for normal
processing. It is also called for routes without a Markdown source, where `ctx.sourcePath` is
`undefined` or a `.tsx`/`.jsx` file, `ctx.frontMatter` is `{}`, and `ctx.title` and
`ctx.description` come from the built page.

```typescript
const source: SourceOptions = {
  renderPage: (ctx) => {
    const operation = operations[String(ctx.frontMatter.operationId)];
    if (!operation) {
      return undefined;
    }
    return `# ${ctx.title}\n\n\`${operation.method} ${operation.path}\`\n\n${operation.description}`;
  },
  // Last step for every document: the text that is written to the file.
  transformOutput: (markdown, ctx) => `${markdown}\nSource: https://example.com${ctx.routePath}\n`,
  // The hooks read this file, so its hash belongs to the cache key.
  cacheKey: openApiFileHash,
};
```

### Order of steps

1. `renderPage`. What it returns replaces the file, and parsing is skipped.
2. The file is parsed the way your site does it: `markdown.format`, `parseFrontMatter`,
   `preprocessor` and `mdx1Compat` of the Docusaurus config are honored, and visibility tags are
   applied. Then `source.remarkPlugins` run, while JSX nodes and code block info strings are still
   present. Use them for syntax such as `remark-math`, or to turn `title="..."` of a code block into
   text. They also run for partials and for strings that hooks return or parse.
3. Components, partials, expressions and admonitions become plain Markdown nodes.
4. The title and the optional description are added.
5. `markdown.beforeDefaultRemarkPlugins` and `markdown.remarkPlugins` run, and links are resolved.
6. The document is serialized and passed to `transformOutput`.

### Caching

A page is generated again when its source file, an inlined partial, an imported JSON file, a local
image or the set of routes changes. Any change of the plugin options, including the code of your
hooks, regenerates every page. Data that hooks read from elsewhere is invisible to the plugin: pass
a hash of it as `source.cacheKey`. The same goes for values captured by a closure and for modules
that a hook imports.

### Advanced Configuration

```typescript
import type { Config } from '@docusaurus/types';
import type { PluginOptions } from '@signalwire/docusaurus-plugin-llms-txt/public';

const config: Config = {
  plugins: [
    [
      '@signalwire/docusaurus-plugin-llms-txt',
      {
        // Markdown file generation options
        markdown: {
          enableFiles: true,
          relativePaths: true,
          includeBlog: true,
          includePages: true,
          includeDocs: true,
          includeVersionedDocs: true,
          excludeRoutes: ['/admin/**', '/internal/**'],
        },

        // llms.txt index file configuration
        llmsTxt: {
          enableLlmsFullTxt: true,
          includeBlog: true,
          includePages: true,
          includeDocs: true,
          excludeRoutes: ['/admin/**'],

          // Site metadata
          siteTitle: 'My Documentation',
          siteDescription: 'Comprehensive documentation for developers',

          // Auto-section organization
          autoSectionDepth: 2, // Group by 2nd path segment (/docs/api/* → "Api" section)
          autoSectionPosition: 10, // Auto-sections appear after positioned manual sections

          // Manual section organization
          sections: [
            {
              id: 'getting-started',
              name: 'Getting Started',
              description: 'Quick start guides and tutorials',
              position: 1,
              routes: [{ route: '/docs/intro/**' }],
            },
            {
              id: 'api-reference',
              name: 'API Reference',
              description: 'Complete API documentation',
              position: 2,
              routes: [{ route: '/docs/api/**' }],
              attachments: [
                {
                  source: './api/openapi.yaml',
                  title: 'OpenAPI Specification',
                  description: 'Complete API specification in OpenAPI 3.0 format',
                },
              ],
            },
          ],
        },

        // UI features (requires theme package)
        ui: {
          copyPageContent: {
            buttonLabel: 'Copy Page',
            display: {
              docs: true,
              excludeRoutes: ['/admin/**'],
            },
          },
        },
      } satisfies PluginOptions,
    ],
  ],
};

export default config;
```

## API Reference

The plugin configuration is organized into three main areas: **markdown file generation**,
**llms.txt index creation**, and **UI features**.

### Top-Level Options

These options control plugin behavior and error handling.

| Property         | Type                                           | Required | Default  | Description                                                                                              |
| ---------------- | ---------------------------------------------- | -------- | -------- | -------------------------------------------------------------------------------------------------------- |
| `markdown`       | [`MarkdownOptions`](#markdownoptions)          | ❌       | `{}`     | Generate individual .md files for each page. See [MarkdownOptions](#markdownoptions) below.              |
| `llmsTxt`        | [`LlmsTxtOptions`](#llmstxtoptions)            | ❌       | `{}`     | Generate llms.txt index file with organized content. See [LlmsTxtOptions](#llmstxtoptions) below.        |
| `ui`             | [`UiOptions`](#uioptions)                      | ❌       | `{}`     | Enable UI features like copy buttons. See [UiOptions](#uioptions) below.                                 |
| `runOnPostBuild` | `boolean`                                      | ❌       | `true`   | Automatically run during build. Set to `false` to manually trigger via CLI.                              |
| `onSectionError` | `'ignore'` \| `'log'` \| `'warn'` \| `'throw'` | ❌       | `'warn'` | How to handle section configuration errors (invalid IDs, route conflicts).                               |
| `onRouteError`   | `'ignore'` \| `'log'` \| `'warn'` \| `'throw'` | ❌       | `'warn'` | How to handle page processing errors (HTML parsing failures). `'warn'` skips failed pages and continues. |
| `logLevel`       | `0` \| `1` \| `2` \| `3`                       | ❌       | `1`      | Console output verbosity. `0`=silent, `1`=normal, `2`=verbose, `3`=debug.                                |

---

### MarkdownOptions

Generate individual .md files for each page.

| Property                     | Type                                           | Required | Default                                                                                         | Description                                                                                                                                                                                                           |
| ---------------------------- | ---------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enableFiles`                | `boolean`                                      | ❌       | `true`                                                                                          | Generate .md files. Disable to skip file generation entirely.                                                                                                                                                         |
| `relativePaths`              | `boolean`                                      | ❌       | `true`                                                                                          | Use relative paths (`./docs/intro.md`) vs absolute URLs (`https://site.com/docs/intro`).                                                                                                                              |
| `contentSource`              | `'html'` \| `'source'`                         | ❌       | `'html'`                                                                                        | Generate Markdown from the built HTML or from the page's `.md`/`.mdx` file. See [Markdown from source](#markdown-from-source).                                                                                        |
| `source`                     | [`SourceOptions`](#sourceoptions)              | ❌       | `{}`                                                                                            | Options for `contentSource: 'source'`.                                                                                                                                                                                |
| `onSourceFallback`           | `'ignore'` \| `'log'` \| `'warn'` \| `'throw'` | ❌       | `'log'`                                                                                         | How to report pages with `contentSource: 'source'` that fell back to HTML. `'throw'` fails the build after all pages were processed.                                                                                  |
| `includeDocs`                | `boolean`                                      | ❌       | `true`                                                                                          | Include documentation pages.                                                                                                                                                                                          |
| `includeVersionedDocs`       | `boolean`                                      | ❌       | `true`                                                                                          | Include older doc versions. Disable to only process current version.                                                                                                                                                  |
| `includeBlog`                | `boolean`                                      | ❌       | `false`                                                                                         | Include blog posts.                                                                                                                                                                                                   |
| `includePages`               | `boolean`                                      | ❌       | `false`                                                                                         | Include standalone pages from `src/pages/`.                                                                                                                                                                           |
| `includeGeneratedIndex`      | `boolean`                                      | ❌       | `true`                                                                                          | Include auto-generated category index pages.                                                                                                                                                                          |
| `excludeRoutes`              | `string[]`                                     | ❌       | See [default excludes](#default-excluded-routes)                                                | Glob patterns to exclude routes from markdown generation. Defaults include common Docusaurus pages like `/search`, `/blog/tags/**`, `/blog/archive`, etc. Add your own patterns like `['/admin/**', '/internal/**']`. |
| `contentSelectors`           | `string[]`                                     | ❌       | `['.theme-doc-markdown', 'main .container .col', 'main .theme-doc-wrapper', 'article', 'main']` | CSS selectors to find main content. First match wins.                                                                                                                                                                 |
| `visibilityTags`             | `boolean`                                      | ❌       | `true`                                                                                          | Apply `<llms-only>` and `<llms-ignore>`. See [LLM content visibility](#llm-content-visibility).                                                                                                                       |
| `routeRules`                 | [`RouteRule[]`](#routerule)                    | ❌       | `[]`                                                                                            | Override selectors for specific routes. See [RouteRule](#routerule).                                                                                                                                                  |
| `remarkStringify`            | `object`                                       | ❌       | `{}`                                                                                            | Markdown formatting options. See [remark-stringify](https://github.com/remarkjs/remark/tree/main/packages/remark-stringify#options).                                                                                  |
| `remarkGfm`                  | `boolean \| object`                            | ❌       | `true`                                                                                          | Enable GitHub Flavored Markdown (tables, strikethrough, task lists).                                                                                                                                                  |
| `rehypeProcessTables`        | `boolean`                                      | ❌       | `true`                                                                                          | Convert HTML tables to markdown. Disable for complex tables.                                                                                                                                                          |
| `beforeDefaultRehypePlugins` | `PluginInput[]`                                | ❌       | `[]`                                                                                            | Custom rehype plugins to run BEFORE defaults.                                                                                                                                                                         |
| `rehypePlugins`              | `PluginInput[]`                                | ❌       | `[]`                                                                                            | Custom rehype plugins that REPLACE defaults. Use with caution.                                                                                                                                                        |
| `beforeDefaultRemarkPlugins` | `PluginInput[]`                                | ❌       | `[]`                                                                                            | Custom remark plugins to run BEFORE defaults.                                                                                                                                                                         |
| `remarkPlugins`              | `PluginInput[]`                                | ❌       | `[]`                                                                                            | Custom remark plugins that REPLACE defaults. Use with caution.                                                                                                                                                        |

---

### SourceOptions

Options under `markdown.source`, read when `contentSource` is `'source'`. See
[Markdown from source](#markdown-from-source).

| Property             | Type                                                       | Required | Default     | Description                                                                                                                                                                                                                                                                                            |
| -------------------- | ---------------------------------------------------------- | -------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `components`         | `Record<string, ComponentHandler \| 'unwrap' \| 'remove'>` | ❌       | `{}`        | How to render JSX elements, by tag name (`Card`, `Tabs.Item`, `img`).                                                                                                                                                                                                                                  |
| `unknownComponents`  | `'keep'` \| `'fallback'` \| `'unwrap'` \| `'remove'`       | ❌       | `'keep'`    | What to do with [components without a rule](#components-without-a-rule): leave them as written, use HTML for the whole page, keep their children, or drop them. With `'unwrap'` and `'remove'`, expressions and partials that cannot be resolved are dropped. Syntax and hook errors always fall back. |
| `renderPage`         | `(ctx: SourceContext) => string \| MdastRoot \| undefined` | ❌       | -           | Take over a whole page. May be async.                                                                                                                                                                                                                                                                  |
| `remarkPlugins`      | `PluginInput[]`                                            | ❌       | `[]`        | Run on the source tree, before components are handled.                                                                                                                                                                                                                                                 |
| `transformOutput`    | `(markdown: string, ctx: SourceContext) => string`         | ❌       | -           | Last step per document. May be async.                                                                                                                                                                                                                                                                  |
| `titleHeading`       | `boolean`                                                  | ❌       | `true`      | Make every document start with `# Title`.                                                                                                                                                                                                                                                              |
| `description`        | `'omit'` \| `'paragraph'` \| `'blockquote'`                | ❌       | `'omit'`    | Emit the front matter description under the title.                                                                                                                                                                                                                                                     |
| `links`              | `'resolve'` \| `'preserve'`                                | ❌       | `'resolve'` | `'resolve'` applies `relativePaths` and `enableFiles` to internal links. `'preserve'` keeps URLs as authored, except that links to `.md`/`.mdx` files become the URL of the target page.                                                                                                               |
| `aliases`            | `Record<string, string>`                                   | ❌       | `{}`        | Import aliases for partials and JSON files, as directories relative to the site directory: `{ '@snippets': '../snippets' }`. `@site` is built in. Both are only read from the site directory and these directories.                                                                                    |
| `admonitionKeywords` | `string[]`                                                 | ❌       | `[]`        | Keywords added to the Docusaurus admonitions.                                                                                                                                                                                                                                                          |
| `cacheKey`           | `string`                                                   | ❌       | -           | Changes when data read by your hooks changes.                                                                                                                                                                                                                                                          |

#### SourceContext

Passed to component handlers, `renderPage` and `transformOutput`.

| Property                      | Type                      | Description                                                                                                                       |
| ----------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `sourcePath`                  | `string \| undefined`     | Absolute path of the page's source file.                                                                                          |
| `routePath`                   | `string`                  | Route path, including `baseUrl`.                                                                                                  |
| `siteDir`                     | `string`                  | Absolute path of the site directory.                                                                                              |
| `frontMatter`                 | `Record<string, unknown>` | The page's front matter. Inside a partial this is still the page's.                                                               |
| `content`                     | `string`                  | The page's text without front matter.                                                                                             |
| `title`                       | `string`                  | Front matter title, else the page's H1, else the file name.                                                                       |
| `description`                 | `string \| undefined`     | Front matter description.                                                                                                         |
| `logger`                      | `Logger`                  | The plugin's logger.                                                                                                              |
| `attributes(node)`            | `Record<string, unknown>` | Attribute values of an element. Static expressions and names bound by `export const` are evaluated; other values are `undefined`. |
| `children(node)`              | `Promise<MdastNode[]>`    | The element's children as finished Markdown nodes.                                                                                |
| `parse(markdown, { format })` | `Promise<MdastNode[]>`    | Parse a string into finished Markdown nodes. `format` is `'mdx'` (default) or `'md'`.                                             |
| `toMarkdown(nodes)`           | `string`                  | Serialize nodes.                                                                                                                  |

The types `SourceOptions`, `SourceContext`, `ComponentHandler`, `RenderPage`, `TransformOutput`,
`MdastNode`, `MdastRoot` and `MdxJsxElement` are exported from
`@signalwire/docusaurus-plugin-llms-txt/public`.

---

### LlmsTxtOptions

Generate and configure the llms.txt index file.

| Property                | Type                                        | Required | Default                                          | Description                                                                                                                                                                                                                                                                                     |
| ----------------------- | ------------------------------------------- | -------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enableLlmsFullTxt`     | `boolean`                                   | ❌       | `false`                                          | Generate llms-full.txt with complete page content (not just links).                                                                                                                                                                                                                             |
| `includeDocs`           | `boolean`                                   | ❌       | `true`                                           | Include documentation pages.                                                                                                                                                                                                                                                                    |
| `includeVersionedDocs`  | `boolean`                                   | ❌       | `false`                                          | ⚠️ Include older doc versions. **Default is `false`** (different from markdown).                                                                                                                                                                                                                |
| `includeBlog`           | `boolean`                                   | ❌       | `false`                                          | Include blog posts.                                                                                                                                                                                                                                                                             |
| `includePages`          | `boolean`                                   | ❌       | `false`                                          | Include standalone pages from `src/pages/`.                                                                                                                                                                                                                                                     |
| `includeGeneratedIndex` | `boolean`                                   | ❌       | `true`                                           | Include auto-generated category index pages.                                                                                                                                                                                                                                                    |
| `excludeRoutes`         | `string[]`                                  | ❌       | See [default excludes](#default-excluded-routes) | Glob patterns to exclude routes from llms.txt. Defaults include `/search`, `/blog/tags/**`, etc. Add your own like `['/admin/**']`.                                                                                                                                                             |
| `sections`              | [`SectionDefinition[]`](#sectiondefinition) | ❌       | `[]`                                             | Organize content into named sections. See [SectionDefinition](#sectiondefinition).                                                                                                                                                                                                              |
| `autoSectionDepth`      | `1 \| 2 \| 3 \| 4 \| 5 \| 6`                | ❌       | `1`                                              | Path depth for auto-generated sections. `1`=group by first segment (`/blog/*` → "Blog"), `2`=group by second segment (`/docs/advanced/*` → "Advanced"). Routes shallower than this depth fall back to their actual depth. Only affects auto-generated sections; manual sections are unaffected. |
| `autoSectionPosition`   | `number`                                    | ❌       | `undefined`                                      | Position for auto-generated sections. `undefined`=after positioned sections, number=sort with positioned sections.                                                                                                                                                                              |
| `siteTitle`             | `string`                                    | ❌       | `''`                                             | Title for llms.txt header. Falls back to Docusaurus config if not set.                                                                                                                                                                                                                          |
| `siteDescription`       | `string`                                    | ❌       | `''`                                             | Description for llms.txt header.                                                                                                                                                                                                                                                                |
| `enableDescriptions`    | `boolean`                                   | ❌       | `true`                                           | Include page and section descriptions. Disable for a more compact index.                                                                                                                                                                                                                        |
| `attachments`           | [`AttachmentFile[]`](#attachmentfile)       | ❌       | `[]`                                             | Include files like OpenAPI specs, schemas. Appear in 'Attachments' section.                                                                                                                                                                                                                     |
| `optionalLinks`         | [`OptionalLink[]`](#optionallink)           | ❌       | `[]`                                             | External links (APIs, forums). Appear in 'Optional' section.                                                                                                                                                                                                                                    |

---

### UiOptions

Enable UI features on your documentation pages.

| Property          | Type                                                              | Required | Default | Description                                                                                                    |
| ----------------- | ----------------------------------------------------------------- | -------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `copyPageContent` | `boolean \| ` [`CopyPageContentOptions`](#copypagecontentoptions) | ❌       | `false` | Add copy button to doc pages. Use `true` for defaults or object for customization. **Requires theme package.** |

---

### Complex Types Reference

These types are used in the configuration options above.

#### SectionDefinition

Organize content into logical sections in llms.txt.

```typescript
{
  id: 'api-docs',                    // Unique kebab-case ID
  name: 'API Documentation',         // Display name
  description: 'Complete API docs',  // Optional context
  position: 1,                       // Sort order (lower = earlier)
  routes: [{ route: '/api/**' }],    // Which pages belong here
  subsections: [],                   // Nested sections
  attachments: [],                   // Section-specific files
  optionalLinks: []                  // Section-specific external links
}
```

| Property        | Type                                  | Required | Description                                                                               |
| --------------- | ------------------------------------- | -------- | ----------------------------------------------------------------------------------------- |
| `id`            | `string`                              | ✅       | Unique identifier (lowercase, numbers, hyphens only). Must be unique across all sections. |
| `name`          | `string`                              | ✅       | Display name shown in llms.txt.                                                           |
| `description`   | `string`                              | ❌       | Optional description shown under heading.                                                 |
| `position`      | `number`                              | ❌       | Sort order. Lower numbers appear first.                                                   |
| `routes`        | [`SectionRoute[]`](#sectionroute)     | ❌       | Glob patterns to match pages to this section.                                             |
| `subsections`   | `SectionDefinition[]`                 | ❌       | Nested sections (max 3 levels recommended).                                               |
| `attachments`   | [`AttachmentFile[]`](#attachmentfile) | ❌       | Files specific to this section.                                                           |
| `optionalLinks` | [`OptionalLink[]`](#optionallink)     | ❌       | External links specific to this section.                                                  |

#### SectionRoute

Assign routes to sections using glob patterns.

```typescript
{
  route: '/api/**',                  // Match all /api/* routes
  contentSelectors: ['.api-content'] // Optional: custom selectors for these pages
}
```

| Property           | Type       | Required | Description                                                |
| ------------------ | ---------- | -------- | ---------------------------------------------------------- |
| `route`            | `string`   | ✅       | Glob pattern (`*` = single level, `**` = multiple levels). |
| `contentSelectors` | `string[]` | ❌       | Override content extraction for these routes.              |

#### RouteRule

Customize content extraction for specific routes (separate from section assignment).

```typescript
{
  route: '/api/**',
  contentSelectors: ['.api-content', 'article']
}
```

| Property           | Type                   | Required | Description                                         |
| ------------------ | ---------------------- | -------- | --------------------------------------------------- |
| `route`            | `string`               | ✅       | Glob pattern matching routes.                       |
| `contentSelectors` | `string[]`             | ❌       | CSS selectors for content extraction.               |
| `contentSource`    | `'html'` \| `'source'` | ❌       | Override `markdown.contentSource` for these routes. |

**Note:** Use `RouteRule` (in `markdown.routeRules`) for processing customization. Use
`SectionRoute` (in `sections[].routes`) for section assignment.

#### AttachmentFile

Include external text files in your output.

```typescript
{
  source: './specs/openapi.yaml',
  title: 'API Specification',
  description: 'Complete OpenAPI 3.0 spec',
  fileName: 'api-spec',  // Custom output filename (prevents collisions)
  includeInFullTxt: true
}
```

| Property           | Type      | Default | Description                                                                                                             |
| ------------------ | --------- | ------- | ----------------------------------------------------------------------------------------------------------------------- |
| `source`           | `string`  | -       | File path relative to site root.                                                                                        |
| `title`            | `string`  | -       | Display name in llms.txt.                                                                                               |
| `description`      | `string`  | -       | Optional context about the file.                                                                                        |
| `fileName`         | `string`  | -       | Custom output filename (without extension). If not provided, uses source filename. Auto-numbered if collision detected. |
| `includeInFullTxt` | `boolean` | `true`  | Include full content in llms-full.txt.                                                                                  |

#### OptionalLink

Link to external resources.

```typescript
{
  title: 'API Status Page',
  url: 'https://status.example.com',
  description: 'Real-time API status'
}
```

| Property      | Type     | Required | Description                        |
| ------------- | -------- | -------- | ---------------------------------- |
| `title`       | `string` | ✅       | Link text shown in llms.txt.       |
| `url`         | `string` | ✅       | External URL (must be HTTP/HTTPS). |
| `description` | `string` | ❌       | Optional context about the link.   |

#### CopyPageContentOptions

Configure the copy button feature (requires theme package).

```typescript
{
  buttonLabel: 'Copy Page',
  display: {
    docs: true,
    excludeRoutes: ['/admin/**']
  },
  contentStrategy: 'prefer-markdown',
  actions: {
    viewMarkdown: true,
    ai: {
      chatGPT: true,
      claude: { prompt: 'Help me understand this:' }
    }
  }
}
```

| Property                | Type                               | Required | Default                                          | Description                                                                                                                                                                                                           |
| ----------------------- | ---------------------------------- | -------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `buttonLabel`           | `string`                           | ❌       | `'Copy Page'`                                    | Button text.                                                                                                                                                                                                          |
| `display`               | `object`                           | ❌       | `{}`                                             | Control where button appears.                                                                                                                                                                                         |
| `display.docs`          | `boolean`                          | ❌       | `true`                                           | Show on docs pages.                                                                                                                                                                                                   |
| `display.excludeRoutes` | `string[]`                         | ❌       | See [default excludes](#default-excluded-routes) | Hide copy button on specific routes. Defaults include `/search`, `/blog/tags/**`, etc.                                                                                                                                |
| `contentStrategy`       | `'prefer-markdown' \| 'html-only'` | ❌       | `'prefer-markdown'`                              | Controls what content is copied. `'prefer-markdown'` copies markdown if available, falls back to HTML. `'html-only'` always copies HTML. Dropdown menu item shows "Copy Raw Markdown" or "Copy Raw HTML" accordingly. |
| `actions`               | `object`                           | ❌       | `{}`                                             | Available actions in dropdown.                                                                                                                                                                                        |
| `actions.viewMarkdown`  | `boolean`                          | ❌       | `true`                                           | Show "View Markdown" option in dropdown when markdown file exists. Independent of `contentStrategy`.                                                                                                                  |
| `actions.ai`            | `object`                           | ❌       | `{}`                                             | AI integration options.                                                                                                                                                                                               |
| `actions.ai.chatGPT`    | `boolean \| { prompt?: string }`   | ❌       | `true`                                           | ChatGPT integration. Default prompt: "Analyze this documentation:"                                                                                                                                                    |
| `actions.ai.claude`     | `boolean \| { prompt?: string }`   | ❌       | `true`                                           | Claude integration. Default prompt: "Analyze this documentation:"                                                                                                                                                     |

MIT © [SignalWire](https://github.com/signalwire)
