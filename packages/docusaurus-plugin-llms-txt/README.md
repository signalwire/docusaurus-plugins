# @signalwire/docusaurus-plugin-llms-txt

Exports every page of a Docusaurus site as a clean Markdown file, and writes an
[`llms.txt`](https://llmstxt.org) index of them. Pages written in Markdown or MDX are exported from
that file, through your site's own MDX setup. All other pages are converted from their built HTML.

Upgrading from 1.x or a 2.0 alpha? Read the
[migration guide](https://github.com/signalwire/docusaurus-plugins/blob/main/packages/docusaurus-plugin-llms-txt/docs/plugin/migration-v2.md).
The documentation of 1.x is
[on npm](https://www.npmjs.com/package/@signalwire/docusaurus-plugin-llms-txt/v/1.2.2).

- [Install](#install)
- [How pages are exported](#how-pages-are-exported)
- [Components](#components)
- [Hooks for whole pages](#hooks-for-whole-pages)
- [Content for people or for agents](#content-for-people-or-for-agents)
- [llms.txt](#llmstxt)
- [Copy button](#copy-button)
- [Commands and caching](#commands-and-caching)
- [Options](#options)

## Install

```bash
npm install @signalwire/docusaurus-plugin-llms-txt
```

```ts
// docusaurus.config.ts
import type { Config } from '@docusaurus/types';
import type { PluginOptions } from '@signalwire/docusaurus-plugin-llms-txt/public';

const config: Config = {
  // ...
  plugins: [
    [
      '@signalwire/docusaurus-plugin-llms-txt',
      {
        markdown: { includeBlog: true },
        llmsTxt: { includeBlog: true, enableLlmsFullTxt: true },
      } satisfies PluginOptions,
    ],
  ],
};
```

`docusaurus build` then writes:

- `build/docs/intro.md` next to `build/docs/intro.html` or `build/docs/intro/index.html`, for every
  page
- `build/llms.txt`, the index
- `build/llms-full.txt`, all pages in one file, with `enableLlmsFullTxt`

|            | Supported              |
| ---------- | ---------------------- |
| Docusaurus | `^3.10.0`              |
| Node.js    | `>=20.0`               |
| React      | `^18.0.0 \|\| ^19.0.0` |

## How pages are exported

**A page with an `.md` or `.mdx` file** (docs, blog posts and Markdown pages) is compiled a second
time after the build, with the options of the content plugin it belongs to. Your remark plugins,
admonition keywords, `markdown.preprocessor`, `parseFrontMatter` and the rest apply as they do on
the site. The plugin takes the Markdown tree at the end of that and writes it out. So the export has
what the author wrote, not what the theme made of it:

- It starts with one `# Title`: the page's own, else the one in the front matter.
- Imported `.md` and `.mdx` partials are inlined, with their props.
- `{expressions}` are evaluated when that only takes the page itself, its front matter, JSON files
  and `raw-loader` imports. No code of the page runs.
- Links and images point to the exported pages and built files.
- `<Tabs>`, `<TabItem>`, `<CodeBlock>`, `<Details>`, admonitions and HTML elements become Markdown.
- Other components are up to you, see [Components](#components).

**A page without such a file** (category indexes, tag pages and React pages) is converted from its
built HTML. `contentSelectors`, `routeRules`, `rehypeProcessTables` and the rehype plugins only
affect these pages.

`onRouteError` decides what happens when a page or one of your hooks fails. By default the build
warns and leaves out the page. A failed page is never exported in another way instead.

## Components

A component is code, so the plugin cannot know what it says. Without a rule it stays in the Markdown
as written, with the content inside it exported. The build ends with one warning that lists these
components and their pages:

```text
[WARNING] [docusaurus-plugin-llms-txt] WARNING: These have no Markdown form, so the exports have them as written:
- <PricingTable> on /docs/billing, /docs/plans
- <Icon> on /docs/intro
Add a rule for each component to markdown.components, or one for all to markdown.unknownComponents.
```

`markdown.components` has the rules, by tag name. A rule is a function, or one of `'keep'`,
`'unwrap'` (only keep the content) and `'remove'`:

```ts
import type {
  ComponentHandler,
  MarkdownOptions,
} from '@signalwire/docusaurus-plugin-llms-txt/public';

// <Endpoint method="GET" path="/users" />
const Endpoint: ComponentHandler = (node, ctx) => {
  const { method, path } = ctx.attributes(node);
  return `**Endpoint:** \`${method} ${path}\``;
};

// <Card title="Start here">Read the [guide](./guide.mdx).</Card>
const Card: ComponentHandler = async (node, ctx) => [
  {
    type: 'heading',
    depth: 3,
    children: [{ type: 'text', value: String(ctx.attributes(node).title) }],
  },
  ...(await ctx.children(node)),
];

const markdown: MarkdownOptions = {
  components: { Endpoint, Card, CardGrid: 'unwrap', Icon: 'remove' },
};
```

| A handler returns            | Result                                                                 |
| ---------------------------- | ---------------------------------------------------------------------- |
| a string                     | Parsed as Markdown (CommonMark and GFM, not MDX).                      |
| `MdastNode` or `MdastNode[]` | [mdast](https://github.com/syntax-tree/mdast) nodes, used as they are. |
| `null`                       | The component is removed.                                              |
| `undefined`                  | The component is treated as if it had no rule.                         |

It can also return a promise. Rules replace the built-in handling of `Tabs`, `TabItem`, `CodeBlock`,
`Details`, `Admonition` (which stands for `:::` blocks too, with the attributes `type` and `title`)
and HTML elements such as `img`. A rule for a partial goes by the name it is imported as.

`markdown.unknownComponents` sets what happens to all components without a rule. `'throw'` fails the
build and names them, so that no new component goes unnoticed.

## Hooks for whole pages

```ts
const markdown: MarkdownOptions = {
  // Write a page yourself: a Markdown string or an mdast root. Also called for
  // pages without a Markdown file. `undefined` exports the page as usual.
  renderPage: (ctx) => {
    const operation = operations[String(ctx.frontMatter.operationId)];
    return operation && `# ${ctx.title}\n\n\`${operation.method} ${operation.path}\`\n`;
  },
  // Last step of every page.
  transformOutput: (text, ctx) => `${text}\nSource: https://example.com${ctx.routePath}\n`,
};
```

`afterExport`, a top-level option, runs once when all files are written. It gets what Docusaurus
passes to [`postBuild`](https://docusaurus.io/docs/api/plugin-methods/lifecycle-apis#postBuild),
which includes the content of all plugins, and `pages` with the `routePath`, `title`, `description`
and `markdownPath` of each export:

```ts
{
  afterExport: async ({ pages, outDir }) => {
    const list = pages.map(({ title, routePath }) => ({ title, routePath }));
    await fs.writeFile(path.join(outDir, 'pages.json'), JSON.stringify(list));
  },
}
```

With `llmsTxt: false` the plugin writes no index, so you can write your own here.

### Hook context

Component handlers, `renderPage` and `transformOutput` get a `ctx` with:

| Property                      | Description                                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------------------------ |
| `routePath`                   | Route of the page, including `baseUrl`.                                                                |
| `sourcePath`                  | Absolute path of the page's file. `undefined` if it has none.                                          |
| `siteDir`                     | Absolute path of the site.                                                                             |
| `frontMatter`                 | Front matter of the page, `{}` if it has no Markdown file.                                             |
| `content`                     | Text of the page's file without front matter.                                                          |
| `title`, `description`        | From the front matter, else the page's own H1. From the built HTML for a page without a Markdown file. |
| `logger`                      | The logger of the plugin.                                                                              |
| `attributes(node)`            | Attribute values of a component. One that takes running code is `undefined`.                           |
| `children(node)`              | Promise of the content of a component, as finished mdast nodes.                                        |
| `parse(markdown, { format })` | Promise of the mdast nodes of a text. `format` is `'mdx'` (default) or `'md'`.                         |
| `toMarkdown(nodes)`           | Text of mdast nodes.                                                                                   |

### Order of steps

1. `renderPage`. If it returns something, steps 2 to 4 are skipped.
2. The site's own preprocessor and remark plugins.
3. `mdxRemarkPlugins`, for changes to the MDX tree that only the exports get. JSX, expressions and
   the metastrings of code blocks are still there. They also run for partials and `ctx.parse`.
4. Component rules, partials and expressions.
5. `beforeDefaultRemarkPlugins`, `remark-gfm`, `remarkPlugins`. The tree is plain Markdown now.
6. Links are rewritten and the text is written out.
7. `transformOutput`.

## Content for people or for agents

`<llms-only>` holds content that is only in the Markdown exports. `<llms-ignore>` holds content that
is only on the site. Wrap the `markdown` option of your site to use them:

```ts
// docusaurus.config.ts
import { withLlmsTags } from '@signalwire/docusaurus-plugin-llms-txt';

const config: Config = {
  markdown: withLlmsTags({ mermaid: true }), // your markdown options
};
```

```mdx
<llms-ignore>

<InteractiveDemo />

</llms-ignore>

<llms-only>

The demo sends `GET /users` and prints the response.

</llms-only>

You can <llms-ignore>click the button</llms-ignore><llms-only>call the endpoint</llms-only>.
```

They work in docs, blog posts, Markdown pages and partials, in `.md` and `.mdx` files, around blocks
and within a line, a heading or a table cell. The content of `<llms-only>` does not get into HTML,
JavaScript, tables of contents, descriptions or feeds, and neither does a component that is only
imported for it. If you use the tags without `withLlmsTags`, the build fails and says so.

- The tags take no attributes and wrap Markdown content. They cannot be in an expression, in an
  attribute or in an `export`. A mistake fails the build with the file, line and column.
- When tags are nested, the content is shown to those who may see both.
- If a remark plugin adds syntax to the files that have the tags, such as `remark-math`, pass it
  along: `withLlmsTags({ ... }, { remarkPlugins: [remarkMath] })`.

## llms.txt

Pages are listed in sections. A page belongs to the section with the most specific matching route.
Pages that match none get a section made from their path: with `autoSectionDepth: 1`, `/docs/intro`
goes to "Docs". Pages marked `unlisted` are exported, but not listed.

```ts
{
  llmsTxt: {
    siteTitle: 'My documentation',
    siteDescription: 'How to use My Product',
    sections: [
      {
        id: 'guides',
        name: 'Guides',
        description: 'How to do things',
        position: 1,
        routes: [{ route: '/docs/guides/**' }],
        subsections: [
          { id: 'deploying', name: 'Deploying', routes: [{ route: '/docs/guides/deploy/**' }] },
        ],
        optionalLinks: [{ title: 'Status', url: 'https://status.example.com' }],
      },
    ],
    // Text files, copied to assets/llms-txt/attachments in the build.
    attachments: [
      { source: './openapi.yaml', title: 'OpenAPI', description: 'The REST API', fileName: 'api' },
    ],
    // Links to other sites, in a section named "Optional".
    optionalLinks: [{ title: 'Forum', url: 'https://forum.example.com' }],
  },
}
```

## Copy button

Install
[`@signalwire/docusaurus-theme-llms-txt`](https://www.npmjs.com/package/@signalwire/docusaurus-theme-llms-txt)
and set `ui.copyPageContent` to give docs pages a button that copies the page or opens it in ChatGPT
or Claude.

## Commands and caching

`docusaurus build` exports all pages, every time.

- `docusaurus llms-txt` writes `llms.txt` and the pages that come from HTML again, from the last
  build. Other pages keep the Markdown of that build. Your content plugins do not run here, so it
  cannot export them.
- `docusaurus llms-txt-clean` deletes the generated files. `--clear-cache` also deletes the cache in
  `.docusaurus`.

`runOnPostBuild: false` turns the export off, for example in preview builds.

## Options

| Option           | Default  | Description                                                                  |
| ---------------- | -------- | ---------------------------------------------------------------------------- |
| `markdown`       | `{}`     | [Markdown options](#markdown-options).                                       |
| `llmsTxt`        | `{}`     | [llms.txt options](#llmstxt-options). `false` writes no index.               |
| `ui`             | `{}`     | `ui.copyPageContent`: `true` or [copy button options](#copy-button-options). |
| `afterExport`    |          | [Runs when all files are written](#hooks-for-whole-pages).                   |
| `onRouteError`   | `'warn'` | When a page cannot be exported: `'ignore'`, `'log'`, `'warn'` or `'throw'`.  |
| `onSectionError` | `'warn'` | When a section has no pages: `'ignore'`, `'log'`, `'warn'` or `'throw'`.     |
| `runOnPostBuild` | `true`   | Export in `docusaurus build`.                                                |
| `logLevel`       | `1`      | `0` quiet, `1` normal, `2` verbose, `3` debug.                               |

### Markdown options

| Option                       | Default                               | Description                                                                                                      |
| ---------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `enableFiles`                | `true`                                | Write a `.md` file for each page.                                                                                |
| `relativePaths`              | `true`                                | Links without the site's `url`: `/docs/intro.md` rather than `https://example.com/docs/intro.md`.                |
| `components`                 | `{}`                                  | [Rules for components](#components).                                                                             |
| `unknownComponents`          | `'keep'`                              | Components without a rule: `'keep'`, `'unwrap'`, `'remove'` or `'throw'`.                                        |
| `renderPage`                 |                                       | [Write a page yourself](#hooks-for-whole-pages).                                                                 |
| `transformOutput`            |                                       | [Change the text of a page](#hooks-for-whole-pages).                                                             |
| `mdxRemarkPlugins`           | `[]`                                  | Remark plugins for the [MDX tree](#order-of-steps).                                                              |
| `beforeDefaultRemarkPlugins` | `[]`                                  | Remark plugins for the finished page, before `remark-gfm`.                                                       |
| `remarkPlugins`              | `[]`                                  | Remark plugins for the finished page, after `remark-gfm`.                                                        |
| `remarkGfm`                  | `true`                                | Options of [`remark-gfm`](https://github.com/remarkjs/remark-gfm#options), or `false`.                           |
| `remarkStringify`            | `{}`                                  | Options of [`remark-stringify`](https://github.com/remarkjs/remark/tree/main/packages/remark-stringify#options). |
| `aliases`                    | `{}`                                  | Import aliases, relative to the site: `{ '@snippets': '../snippets' }`. `@site` is built in.                     |
| `includeDocs`                | `true`                                | Export docs.                                                                                                     |
| `includeVersionedDocs`       | `true`                                | Export older versions of docs.                                                                                   |
| `includeBlog`                | `false`                               | Export the blog.                                                                                                 |
| `includePages`               | `false`                               | Export `src/pages`.                                                                                              |
| `includeGeneratedIndex`      | `true`                                | Export generated category indexes.                                                                               |
| `excludeRoutes`              | [see below](#default-excluded-routes) | Globs of routes not to export, added to the default ones.                                                        |

These only affect pages that are converted from HTML:

| Option                       | Default                                                                                                            | Description                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `contentSelectors`           | `['.theme-doc-markdown', 'main .container .col', 'main .theme-doc-wrapper', 'article', 'main .container', 'main']` | CSS selectors of the content. The first match counts.                    |
| `routeRules`                 | `[]`                                                                                                               | `{ route, contentSelectors }`: other selectors for the routes of a glob. |
| `rehypeProcessTables`        | `true`                                                                                                             | Convert tables. `false` leaves them to the plugins below.                |
| `beforeDefaultRehypePlugins` | `[]`                                                                                                               | Rehype plugins that run first.                                           |
| `rehypePlugins`              | `[]`                                                                                                               | Plugins that run last, when the page is a Markdown tree already.         |

### llms.txt options

| Option                  | Default                               | Description                                                                        |
| ----------------------- | ------------------------------------- | ---------------------------------------------------------------------------------- |
| `enableLlmsFullTxt`     | `false`                               | Write `llms-full.txt` with the content of all listed pages.                        |
| `siteTitle`             | The site's `title`                    | Title of the index.                                                                |
| `siteDescription`       |                                       | Text under the title.                                                              |
| `enableDescriptions`    | `true`                                | Show descriptions of pages and sections.                                           |
| `sections`              | `[]`                                  | [Sections](#sections).                                                             |
| `autoSectionDepth`      | `1`                                   | Which part of the path names a section made from paths, `1` to `6`.                |
| `autoSectionPosition`   |                                       | `position` of these sections. Without it they come after the ones with a position. |
| `attachments`           | `[]`                                  | [Files to add](#attachments-and-links).                                            |
| `optionalLinks`         | `[]`                                  | [Links to add](#attachments-and-links).                                            |
| `includeDocs`           | `true`                                | List docs.                                                                         |
| `includeVersionedDocs`  | `false`                               | List older versions of docs.                                                       |
| `includeBlog`           | `false`                               | List the blog.                                                                     |
| `includePages`          | `false`                               | List `src/pages`.                                                                  |
| `includeGeneratedIndex` | `true`                                | List generated category indexes.                                                   |
| `excludeRoutes`         | [see below](#default-excluded-routes) | Globs of routes not to list, added to the default ones.                            |

#### Sections

| Property        | Description                                                                                                          |
| --------------- | -------------------------------------------------------------------------------------------------------------------- |
| `id`            | Required. Unique, of lowercase letters, digits and hyphens.                                                          |
| `name`          | Required. Heading of the section.                                                                                    |
| `description`   | Text under the heading.                                                                                              |
| `position`      | Sections are sorted by this number.                                                                                  |
| `routes`        | `{ route, contentSelectors }[]`. `route` is a glob, `contentSelectors` is that of [`routeRules`](#markdown-options). |
| `subsections`   | Sections inside this one.                                                                                            |
| `attachments`   | Files of this section.                                                                                               |
| `optionalLinks` | Links of this section.                                                                                               |

#### Attachments and links

| Property           | Description                                                                    |
| ------------------ | ------------------------------------------------------------------------------ |
| `source`           | Required for attachments. Path of a text file, relative to the site.           |
| `url`              | Required for links. An `http` or `https` URL.                                  |
| `title`            | Required for both.                                                             |
| `description`      | Text after the title.                                                          |
| `fileName`         | Attachments: name of the copy, without extension. Default: that of the source. |
| `includeInFullTxt` | Attachments: add the content to `llms-full.txt`. Default: `true`.              |

### Copy button options

| Option                  | Default                               | Description                                                                    |
| ----------------------- | ------------------------------------- | ------------------------------------------------------------------------------ |
| `buttonLabel`           | `'Copy Page'`                         | Text of the button.                                                            |
| `contentStrategy`       | `'prefer-markdown'`                   | Copy the Markdown if the page has any, or always the HTML with `'html-only'`.  |
| `display.docs`          | `true`                                | Show the button on docs pages.                                                 |
| `display.excludeRoutes` | [see below](#default-excluded-routes) | Globs of routes without the button, added to the default ones.                 |
| `actions.viewMarkdown`  | `true`                                | Offer to open the Markdown file.                                               |
| `actions.ai.chatGPT`    | `true`                                | Offer to open the page in ChatGPT. `{ prompt }` sets the text before the link. |
| `actions.ai.claude`     | `true`                                | Offer to open the page in Claude. `{ prompt }` sets the text before the link.  |

### Default excluded routes

`/search`, `/404.html`, `/tags`, `/tags/**`, `/blog/tags`, `/blog/tags/**`, `/blog/archive`,
`/blog/authors` and `/blog/authors/**` are never exported or listed.

## License

MIT © [SignalWire](https://github.com/signalwire)
