---
'@signalwire/docusaurus-plugin-llms-txt': major
---

Export pages from their Markdown source.

**Breaking — see the
[migration guide](https://github.com/signalwire/docusaurus-plugins/blob/main/packages/docusaurus-plugin-llms-txt/docs/plugin/migration-v2.md).**

- A page with an `.md` or `.mdx` file is exported from that file, with the remark plugins,
  admonitions and Markdown hooks of your site. All other pages are converted from their built HTML,
  as before. `contentSelectors`, `routeRules`, `rehypeProcessTables` and the rehype plugins only
  affect those.
- A component without a rule stays in the export as written, and the build lists such components in
  one warning. `markdown.components` holds the rules, `markdown.unknownComponents` sets what happens
  without one. `Tabs`, `TabItem`, `CodeBlock`, `Details`, admonitions and HTML elements are built
  in.
- `docusaurus llms-txt` keeps the exports of pages with a Markdown file as the last build wrote
  them.
- `react` and `react-dom` are peer dependencies.

**Added**

- `markdown.renderPage` writes a page from other data, `markdown.transformOutput` changes the text
  of a page, and `afterExport` runs when all files are written.
- `markdown.mdxRemarkPlugins` and `markdown.aliases`.
- `withLlmsTags` gives `<llms-only>` and `<llms-ignore>` their meaning: content that is only in the
  exports, or only on the site. Wrap the `markdown` option of `docusaurus.config` in it.
- `llmsTxt: false` writes no index.

**Fixed**

- The package can be imported by Node.js without a bundler.
- `llms-full.txt` no longer loses its page content on cached builds with `enableFiles: false`.
