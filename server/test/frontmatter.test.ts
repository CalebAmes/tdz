import { test } from "node:test";
import assert from "node:assert/strict";
import { frontMatterValue, parseFrontMatter } from "../src/frontmatter.ts";

test("values, quoted values, inline and dashed lists, folded text", () => {
  const fm = parseFrontMatter(`---
title: "A title: with a colon"
Name: 'quoted'
tags: [one, "two words", three]
aliases:
  - first
  - "second one"
description: >
  Folded over
  two lines
plain: value # not a comment to us
---

# Body

text
`);
  assert.equal(fm.values.title, "A title: with a colon");
  assert.equal(fm.values.name, "quoted");
  assert.deepEqual(fm.lists.tags, ["one", "two words", "three"]);
  assert.deepEqual(fm.lists.aliases, ["first", "second one"]);
  assert.equal(fm.values.description, "Folded over two lines");
  assert.equal(fm.body, "\n# Body\n\ntext\n");
});

test("no block, an unclosed block, Windows line ends, a BOM, nonsense: never throws, the body is kept", () => {
  assert.deepEqual(parseFrontMatter("# Just a document\n"), { values: {}, lists: {}, body: "# Just a document\n" });
  const unclosed = "---\ntitle: x\n\nthe rest";
  assert.deepEqual(parseFrontMatter(unclosed), { values: {}, lists: {}, body: unclosed });
  const windows = parseFrontMatter("\uFEFF---\r\ntitle: W\r\ntags:\r\n- a\r\n- b\r\n---\r\nbody\r\n");
  assert.equal(windows.values.title, "W");
  assert.deepEqual(windows.lists.tags, ["a", "b"]);
  assert.equal(windows.body, "body\r\n");
  const odd = parseFrontMatter("---\n: nothing\n{ not: yaml ]\n\tindented: stray\ntags: [a, , b,]\n---\n");
  assert.deepEqual(odd.lists.tags, ["a", "b"]);
  assert.equal(parseFrontMatter("").body, "");
  assert.equal(parseFrontMatter("---\n---\nrest").body, "rest");
});

test("values written for a front-matter block read back as they were — by this reader and by a strict one", () => {
  const tricky = ['Taste the batch: "quotes" & colons: here', "a # that is no comment", "back\\slash and 'single' quotes", "- starts like a list", "[looks, like, a, list]", "{ braces }", "trailing colon:", "  spaces   collapsed  ", "tab\tand\nnewline", "true", "null", "123", "~", "émoji 🍜 ok"];
  for (const value of tricky) {
    const written = frontMatterValue(value);
    const expected = value.replace(/\s+/g, " ").trim();
    assert.equal(parseFrontMatter(`---\ndescription: ${written}\nname: after\n---\n`).values.description, expected, written);
    assert.equal(JSON.parse(written), expected, "quoted the way JSON and YAML both read");
    assert.equal(written.includes("\n"), false);
  }
  // simple words stay as they are
  assert.deepEqual(["review", "taste-test", "deploy_2"].map(frontMatterValue), ["review", "taste-test", "deploy_2"]);
  // and what other tools write is understood: escapes in double quotes, doubled quotes in single quotes
  const read = parseFrontMatter("---\na: \"tab\\there \\u00e9 \\\"q\\\" \\\\\"\nb: 'it''s'\nc: plain: with colon\n---\n").values;
  assert.deepEqual([read.a, read.b, read.c], ['tab\there é "q" \\', "it's", "plain: with colon"]);
});
