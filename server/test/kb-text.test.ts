// What the Archive knows about a document without a browser: title, tags, plain text — and how search ranks and quotes it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { foldCase } from "../src/kb/doc-index.ts";
import type { IndexedDoc } from "../src/kb/doc-index.ts";
import { queryWords, searchDocs } from "../src/kb/search.ts";
import { describeDocument, htmlToText, markdownToText, MAX_TEXT_CHARS } from "../src/kb/text.ts";
import { kindOf } from "../src/kb/walk.ts";
import { cpuMs } from "./helpers.ts";

test("kinds by extension, whatever the case", () => {
  assert.deepEqual(["a.md", "b.MARKDOWN", "c.html", "d.HTM", "e.txt", "f.png", "g.JPG", "h.svg", "i.pdf", "j", "k.md.bak"].map(kindOf), ["markdown", "markdown", "html", "html", "text", "image", "image", "image", "other", "other", "other"]);
});

test("markdown: title from the front matter, else the first heading, else the file name; tags in every spelling", () => {
  const full = describeDocument("notes/deploy.md", "markdown", '---\ntitle: "Shipping it"\ntags: [ops, "night shift", ops]\n---\n\n# A heading\n\nBody with **bold** words and a [link](https://example.com/x).\n');
  assert.deepEqual(full, { title: "Shipping it", tags: ["ops", "night shift"], text: "A heading Body with bold words and a link." });
  assert.equal(describeDocument("a.md", "markdown", "intro line\n\n## The *real* title ##\n\ntext with snake_case_name and 2 * 3 * 4").title, "The real title");
  assert.equal(describeDocument("a.md", "markdown", "Setext title\n============\n\ntext").title, "Setext title");
  assert.equal(describeDocument("notes/plain-file.md", "markdown", "no heading here\n").title, "plain-file");
  assert.equal(describeDocument("x.md", "markdown", "").title, "x");
  assert.deepEqual(describeDocument("x.md", "markdown", "---\ntags:\n  - one\n  - '#two'\n---\n").tags, ["one", "two"]);
  assert.deepEqual(describeDocument("x.md", "markdown", "---\ntags: red, green , blue\n---\n").tags, ["red", "green", "blue"]);
  assert.equal(describeDocument("x.md", "markdown", "---\ntitle: " + "long ".repeat(100) + "\n---\n").title.length, 200);
});

test("markdown text: the words stay, the marks go; code is kept", () => {
  const text = markdownToText("# Title\n\n> quoted *words*\n\n- item one\n2. item two\n\n```sh\nnpm run deploy\n```\n\n![diagram of it](img/d.png) and <b>inline</b> &amp; entity <!-- hidden -->\n");
  assert.equal(text, "Title quoted words item one item two npm run deploy diagram of it and inline & entity");
});

test("html: title from <title>, else the first <h1>; text without scripts, styles, tags; entities decoded", () => {
  const page = '<!doctype html><html><head><title> Quarterly &amp; annual </title><style>body{color:red}</style></head><body><h1>Report</h1><p>Numbers went <b>up</b>&nbsp;&#8212; 3&lt;4 &#x263A; &unknown;</p><script>var secret = "do not index";</script><!-- nor this --></body></html>';
  const described = describeDocument("r.html", "html", page);
  assert.equal(described.title, "Quarterly & annual");
  assert.equal(described.text, "Report Numbers went up — 3<4 ☺ &unknown;");
  assert.equal(describeDocument("r.html", "html", "<body><h1 class='x'>Only <em>a</em> heading</h1>").title, "Only a heading");
  assert.equal(describeDocument("folder/r.html", "html", "<p>nothing</p>").title, "r");
  assert.equal(htmlToText("<p>unclosed <script>alert(1)"), "unclosed", "as in a browser: a script that never closes swallows the rest");
  assert.equal(htmlToText("a < b and c > d, 1<2 <3"), "a < b and c > d, 1<2 <3", "a lone less-than sign is a character");
  assert.equal(htmlToText("before<!-- hidden --><SCRIPT type='x'>var a = '</p>';</SCRIPT><Style>p{}</sTyle>after <!-- never closed"), "before after");
  assert.equal(htmlToText("<scripted>custom element</scripted> <titlebar>too</titlebar>"), "custom element too", "only the real script/style/title elements hide their content");
});

test("markdown marks: links, images, emphasis, line marks — and what only looks like them", () => {
  const same = (markdown: string, text: string) => assert.equal(markdownToText(markdown), text, JSON.stringify(markdown));
  same("[a link](http://x/y) and ![a picture](p.png)", "a link and a picture");
  same("a [bracket] that is no link, an array[0](call) that is", "a [bracket] that is no link, an array0 that is");
  same("[never closed and ![neither", "[never closed and ![neither");
  same("[text]\n(next line)", "[text] (next line)");
  same("2 * 3 * 4 and *word* and **strong** and ~~gone~~ and __init__ and snake_case_name", "2 * 3 * 4 and word and strong and gone and init and snake_case_name");
  same("> quoted\n> - item in a quote\n1. first\n   - nested\n#hashtag is no heading\n-dash is no item", "quoted item in a quote first nested #hashtag is no heading -dash is no item");
  same("```js\nconst a = b[0];\n```\n~~~\nplain\n~~~", "const a = b[0]; plain");
  same("x <b>bold</b> <br/> y <!-- c --> z <not closed", "x bold y z <not closed");
  same("tail <!-- never closed\nmore", "tail");
  same("&lt;tag&gt; &amp; &#65;", "<tag> & A");
});

test("hostile text costs time in proportion to its size, not its square", async () => {
  // Files made of nothing but the character that starts a construct: each used to make a regular expression retry from
  // every position — seconds for these sizes, half an hour for a megabyte, with every terminal frozen meanwhile.
  const reviewed: [string, string][] = [
    ["[ x 60000", "[".repeat(60_000)], ["< x 60000", "<".repeat(60_000)], ["<!-- x 20000", "<!--".repeat(20_000)], ["![ x 40000", "![".repeat(40_000)],
    ["<script  x 20000", "<script ".repeat(20_000)], ["*a  x 20000", "*a ".repeat(20_000)], ["[a]( x 20000", "[a](".repeat(20_000)], ["<title> x 20000", "<title>".repeat(20_000)],
  ];
  const megabytes: [string, string][] = [
    ["newlines x 1 MB", "\n".repeat(1024 * 1024)], ["# x 100000 lines", "# \n".repeat(100_000)], ["[ x 1 MB", "[".repeat(1024 * 1024)], ["< x 1 MB", "<".repeat(1024 * 1024)], ["--- x 1 MB", "---\n".repeat(256 * 1024)],
    ["one 1 MB heading", "# " + "#x ".repeat(340_000)], ["one 1 MB front-matter line", "---\ntitle: " + "[\"a, ".repeat(200_000) + "\n---\n"],
  ];
  // Processor time, best of a few runs: this is about how much work it is, whatever else the machine is doing.
  const cost = async (kind: "markdown" | "html" | "text", text: string) => {
    let best = Infinity;
    for (let run = 0; run < 3; run++) best = Math.min(best, await cpuMs(() => describeDocument("doc", kind, text)));
    return best;
  };
  for (const kind of ["markdown", "html", "text"] as const) {
    for (const [label, text] of reviewed) {
      const ms = await cost(kind, text);
      assert.ok(ms < 100, `${label} as ${kind}: ${ms.toFixed(0)} ms`);
    }
    for (const [label, text] of megabytes) {
      const ms = await cost(kind, text);
      assert.ok(ms < 1000, `${label} as ${kind}: ${ms.toFixed(0)} ms`);
    }
  }
});

test("of a very large document only the first part is read for its text", () => {
  const text = "alpha ".repeat(50_000) + "omega"; // 300 KB
  const described = describeDocument("big.md", "markdown", "# Big\n\n" + text);
  assert.equal(described.title, "Big");
  assert.ok(described.text.length <= MAX_TEXT_CHARS && described.text.length > MAX_TEXT_CHARS - 100);
  assert.equal(described.text.includes("omega"), false);
});

test("plain text: the file name is the title", () => {
  assert.deepEqual(describeDocument("log/today.txt", "text", "line one\n\n  line two\n"), { title: "today", tags: [], text: "line one line two" });
});

test("folding case never changes positions", () => {
  assert.equal(foldCase("Hello WORLD"), "hello world");
  const odd = "İstanbul and ΣΊΣΥΦΟΣ";
  assert.equal(foldCase(odd).length, odd.length);
  assert.equal(foldCase(odd).indexOf("stanbul"), 1);
});

const doc = (path: string, title: string, text: string): IndexedDoc => ({ path, kind: "markdown", title, tags: [], size: text.length, mtimeMs: 1, text, lower: foldCase(text), lowerTitle: foldCase(title) });

test("query words: lower-cased, de-duplicated, bounded", () => {
  assert.deepEqual(queryWords("  Deploy   the DEPLOY\tthing "), ["deploy", "the", "thing"]);
  assert.deepEqual(queryWords("   "), []);
  assert.equal(queryWords("a b c d e f g h i j k").length, 8);
  assert.equal(queryWords("x".repeat(500))[0]!.length, 64);
});

test("search: every word must match (title or text); title matches first, then by number of occurrences", () => {
  const docs = [
    doc("a.md", "Cooking", "Ramen takes time. Deploy nothing while the ramen cooks. Ramen!"),
    doc("b.md", "Deploy guide", "How to ship. Ramen is optional."),
    doc("c.md", "Unrelated", "Nothing about noodles; deploy only."),
    doc("d.md", "Ramen deploy", "Both words are in the title, none in the text."),
    { ...doc("e.png", "ramen deploy", "ramen deploy"), kind: "image" as const },
  ];
  const hits = searchDocs(queryWords("ramen DEPLOY"), [{ sourceId: "s1", sourceLabel: "Library", docs }]);
  assert.deepEqual(hits.map((h) => h.path), ["d.md", "b.md", "a.md"]); // two title words; one title word; none but four occurrences
  assert.deepEqual([hits[0]!.sourceId, hits[0]!.sourceLabel, hits[0]!.title], ["s1", "Library", "Ramen deploy"]);
  assert.deepEqual(searchDocs(queryWords("ramen missing"), [{ sourceId: "s1", sourceLabel: "Library", docs }]), []);
  assert.deepEqual(searchDocs([], [{ sourceId: "s1", sourceLabel: "Library", docs }]), []);
  // several sources, at most 50 hits
  const many = Array.from({ length: 80 }, (_, i) => doc(`n${i}.md`, "n", "needle"));
  assert.equal(searchDocs(["needle"], [{ sourceId: "a", sourceLabel: "A", docs: many.slice(0, 40) }, { sourceId: "b", sourceLabel: "B", docs: many.slice(40) }]).length, 50);
});

test("snippets: plain text around the first match, with the matches marked", () => {
  const text = "Start of the document. " + "filler words go here ".repeat(30) + "The Needle is in this sentence, next to another needle and a haystack. " + "more filler follows ".repeat(30);
  const [hit] = searchDocs(queryWords("needle haystack"), [{ sourceId: "s", sourceLabel: "S", docs: [doc("x.md", "X", text)] }]);
  assert.ok(hit!.snippet.length <= 240 && hit!.snippet.length > 100, String(hit!.snippet.length));
  assert.deepEqual(hit!.marks.map(([from, to]) => hit!.snippet.slice(from, to)), ["Needle", "needle", "haystack"]);
  assert.ok(hit!.snippet.indexOf("Needle") < 70, "the match is near the start of the snippet");
  assert.ok(!hit!.snippet.startsWith(" ") && /^\S/.test(hit!.snippet), "cut at a word boundary");
  // a match at the very beginning; overlapping words become one mark; a title-only match quotes the beginning
  const [early] = searchDocs(["deploy", "deployment"], [{ sourceId: "s", sourceLabel: "S", docs: [doc("y.md", "Y", "Deployment day. We deploy at dawn.")] }]);
  assert.equal(early!.snippet, "Deployment day. We deploy at dawn.");
  assert.deepEqual(early!.marks, [[0, 10], [19, 25]]);
  const [titleOnly] = searchDocs(["guide"], [{ sourceId: "s", sourceLabel: "S", docs: [doc("z.md", "The guide", "Nothing of that word in here.")] }]);
  assert.deepEqual([titleOnly!.snippet, titleOnly!.marks], ["Nothing of that word in here.", []]);
  const [empty] = searchDocs(["guide"], [{ sourceId: "s", sourceLabel: "S", docs: [doc("z.md", "The guide", "")] }]);
  assert.deepEqual([empty!.snippet, empty!.marks], ["", []]);
});
