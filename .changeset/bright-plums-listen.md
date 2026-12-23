---
'@signalwire/docusaurus-plugin-llms-txt': minor
---

Add `<llms-only>` and `<llms-ignore>` for Markdown files. The content of `<llms-only>` is in the
generated Markdown and never in HTML or JavaScript. The content of `<llms-ignore>` is on the page
and not in the generated Markdown.

Installing the plugin is enough: a loader applies the tags to docs, blog posts, pages and partials
before Docusaurus compiles them, in builds and in the dev server. Both content sources, `'html'` and
`'source'`, are supported. The build fails if a tag or `<llms-only>` text reaches the built site.
`markdown.visibilityTags: false` turns the tags off.
