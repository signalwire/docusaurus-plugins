# Plugin overview

`@signalwire/docusaurus-plugin-llms-txt` gives every page of a Docusaurus site a Markdown version,
and lists them in an `llms.txt`. The [README](../../README.md) says how to use it. This page says
how it works and why.

## Two ways to get Markdown

Most pages of a documentation site are Markdown already. Built HTML is a poor copy of it: tabs show
one of their panels, code blocks lose their titles, tables become cells to put together again, and
what a component means is hidden in its markup. So a page that has an `.md` or `.mdx` file is always
exported from that file.

Category indexes, tag pages and React pages have no such file. Their only text is in the built HTML,
so that is what they are converted from. `renderPage` can write any page from other data, such as an
OpenAPI file.

A page never moves from one way to the other by itself. If it cannot be exported, `onRouteError`
decides what happens, and the page has no Markdown until it is fixed.

## Pages with a Markdown file

Sites extend Markdown: remark plugins, admonition keywords, a preprocessor, link and image rules.
The plugin does not imitate any of it. In `postBuild` it runs each file through
`@docusaurus/mdx-loader` with the options of the content plugin that the page belongs to, and takes
the tree at the end of the remark plugins. `src/transformation/source/mdx-compiler.ts` is the only
file that touches that package.

From there:

1. Component rules, partials, static expressions and admonitions become plain Markdown nodes.
2. Links and images get the URLs of the exported pages and built files.
3. The tree is written out.

Nothing of a page is executed. An expression is evaluated from its syntax tree, which covers
literals, `export const`, front matter, props, JSON files and `raw-loader` imports. Everything else,
and every component without a rule, stays as written and is reported in one warning.

## Pages from HTML

The content of the page is found with `contentSelectors`, cleaned up with rehype and converted with
`rehype-remark`. `remarkPlugins` and `transformOutput` apply to these pages as well.

## Content for people or for agents

`<llms-only>` and `<llms-ignore>` have to take effect before Docusaurus reads a file: its content
ends up in bundles, tables of contents, feeds, descriptions and global data. Docusaurus has two
hooks at that point, `markdown.preprocessor` and `markdown.parseFrontMatter`. `withLlmsTags` sets
both, and runs yours after them. For the export the plugin takes the same two hooks with the other
tag hidden.

A plugin cannot change these options of a site by itself, which is why the helper goes into
`docusaurus.config`. The build fails if a file has the tags and the helper is missing.
