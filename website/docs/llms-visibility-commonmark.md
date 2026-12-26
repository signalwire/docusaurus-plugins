---
title: LLM visibility in CommonMark
description: Public verification page for visibility tags in a CommonMark file.
sidebar_position: 8
mdx:
  format: md
---

# LLM visibility in CommonMark <llms-only>LLM_ONLY_TITLE</llms-only>

Text with {braces} and <llms-ignore>HUMAN_INLINE</llms-ignore><llms-only>LLM_INLINE</llms-only>.

<llms-only>

## LLM-only heading

LLM_ONLY_BLOCK. See the [introduction](./intro.md) and the [reference introduction][introduction].

[introduction]: ./intro.md

</llms-only>

<llms-ignore>

## Human-only heading

HUMAN_ONLY_BLOCK. See the [reference introduction][introduction].

</llms-ignore>
