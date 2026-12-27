# Migrate to version 2

Version 2 exports pages that have an `.md` or `.mdx` file from that file, no longer from their built
HTML. This changes the text of nearly every export, and the options are organized anew. An option
that no longer exists fails the build with its name.

- [From 1.x](#from-1x)
- [From 2.0.0-alpha](#from-200-alpha)
- [What is different in the exports](#what-is-different-in-the-exports)

## From 1.x

### 1. Update the site

Version 2 needs Docusaurus 3.10 and Node.js 20 or later.

### 2. Move the options

`content` is now `markdown`, which is about the `.md` files. Everything about the index moved to
`llmsTxt`.

| 1.x                                                                                                                                                 | 2.0                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `content.enableMarkdownFiles`                                                                                                                       | `markdown.enableFiles`                                                     |
| `content.enableLlmsFullTxt`                                                                                                                         | `llmsTxt.enableLlmsFullTxt`                                                |
| `content.includeDocs`, `includeVersionedDocs`, `includeBlog`, `includePages`, `includeGeneratedIndex`, `excludeRoutes`                              | The same names in `markdown` for the files, and in `llmsTxt` for the index |
| `content.relativePaths`, `contentSelectors`, `remarkStringify`, `remarkGfm`, `rehypeProcessTables`, and the four lists of rehype and remark plugins | The same names in `markdown`                                               |
| `content.routeRules[].contentSelectors`                                                                                                             | `markdown.routeRules[].contentSelectors`                                   |
| `content.routeRules[].categoryName`, `includeOrder`, `depth`                                                                                        | A section in `llmsTxt.sections`, with `name`, `position` and `subsections` |
| `includeOrder`                                                                                                                                      | `llmsTxt.sections[].position`                                              |
| `depth`                                                                                                                                             | `llmsTxt.autoSectionDepth`, see below                                      |
| `siteTitle`, `siteDescription`, `enableDescriptions`, `optionalLinks`                                                                               | The same names in `llmsTxt`                                                |
| `runOnPostBuild`, `onRouteError`, `logLevel`                                                                                                        | Unchanged                                                                  |

```ts
// 1.x
{
  siteTitle: 'My docs',
  depth: 2,
  content: {
    includeBlog: true,
    enableLlmsFullTxt: true,
    routeRules: [{ route: '/docs/api/**', categoryName: 'API' }],
  },
}

// 2.0
{
  markdown: { includeBlog: true },
  llmsTxt: {
    siteTitle: 'My docs',
    includeBlog: true,
    enableLlmsFullTxt: true,
    sections: [{ id: 'api', name: 'API', position: 1, routes: [{ route: '/docs/api/**' }] }],
  },
}
```

Three defaults to know about:

- `llmsTxt.includeVersionedDocs` is `false`, so older versions of docs are exported but not listed.
- Search, tag, archive and author pages are excluded.
- `autoSectionDepth` names sections after one part of the path. It does not nest them as `depth`
  did. Use `subsections` for that.

### 3. Build and read the warning

Go on with [What is different in the exports](#what-is-different-in-the-exports).

## From 2.0.0-alpha

The options of the alphas still exist. `react` and `react-dom` are new peer dependencies, which
every Docusaurus site has. The `<llms-only>` and `<llms-ignore>` tags, `components`,
`unknownComponents`, `renderPage`, `transformOutput`, `mdxRemarkPlugins`, `aliases` and
`afterExport` are new.

- `docusaurus llms-txt` no longer exports pages with a Markdown file again. It keeps the files of
  the last build.
- Pages marked `unlisted` are no longer in `llms.txt` and `llms-full.txt`.

## What is different in the exports

**Your own components.** The HTML of a component had its rendered text. Its source has a tag and
props. After the first build, one warning lists the components without a rule and their pages. For
each, add a rule to [`markdown.components`](../../README.md#components) that says in Markdown what
the component shows, or `'unwrap'` or `'remove'`. Components of the Docusaurus theme such as `Tabs`
and `CodeBlock` have rules already.

If a component loads its data in the browser or from a plugin, read the same data in its rule.

**Options for HTML.** `contentSelectors`, `routeRules`, `rehypeProcessTables` and the rehype plugins
no longer affect pages with a Markdown file. Move what a rehype plugin did there to a component
rule, to `remarkPlugins`, or to `mdxRemarkPlugins` if it needs the components.

**Tabs, code and tables.** All tabs are exported, each under its label. Code blocks keep their
`title`, and comments that highlight lines, such as `// highlight-next-line`. A table cell that
spans others has its content once, and empty cells after it.

**Errors.** A page with a Markdown file that cannot be exported follows `onRouteError`, as others
do. With the default, `'warn'`, it has no Markdown file. Set `'throw'` to notice in CI.

**Content for one kind of reader.** If you hid parts of a page from the export with CSS selectors or
a rehype plugin, wrap them in `<llms-ignore>` instead. See
[Content for people or for agents](../../README.md#content-for-people-or-for-agents).
