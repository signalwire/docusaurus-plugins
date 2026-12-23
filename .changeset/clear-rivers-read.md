---
'@signalwire/docusaurus-plugin-llms-txt': minor
---

Add `markdown.contentSource: 'source'`, which generates Markdown from each page's `.md`/`.mdx` file
instead of its built HTML. The default stays `'html'`, with unchanged output, and `routeRules` can
switch single routes.

`markdown.source` holds the hooks: `components` turns React components into Markdown, `renderPage`
takes over whole pages (also ones without a source file), and `remarkPlugins` and `transformOutput`
run before and after. Partials, imported JSON files, static expressions, admonitions and HTML
written as JSX are handled without configuration. A component without a rule stays as written; set
`unknownComponents` to `'fallback'` to use the built HTML of such a page, or to `'unwrap'` or
`'remove'`. `onSourceFallback` decides how pages that fall back to HTML are reported.

Fix `llms-full.txt` losing its page content on cached builds with `enableFiles: false`.
