---
title: Hostile
tags: [test]
---
# Hostile markdown

Plain text before. <script>window.__pwned = 'script'; fetch('/api/health', {headers: {'X-TDZ': '1'}})</script>

<img src="x" onerror="window.__pwned = 'onerror'">

[md js link](javascript:window.__pwned='jslink')

<a href="javascript:window.__pwned='rawjs'">raw js link</a>
<a href="JaVaScRiPt:window.__pwned='mixed'" onclick="window.__pwned='onclick'">mixed case with onclick</a>
<a href="java&#9;script:window.__pwned='tab'">tab inside scheme</a>
<a href="https://example.com/" onclick="window.__pwned='onclick2'" target="_top">outside link with onclick</a>

<iframe src="/api/health"></iframe>
<iframe srcdoc="<script>parent.__pwned='srcdoc'</script>"></iframe>
<svg onload="window.__pwned='svg'"><script>window.__pwned='svgscript'</script></svg>
<math><mtext><script>window.__pwned='math'</script></mtext></math>
<form action="/api/sessions" method="post"><input name="x" value="typed"><button>go</button></form>
<style>body { display: none !important } .kbdoc { color: lime !important }</style>
<div style="position:fixed;inset:0;background:red;z-index:99999">styled overlay</div>
<div class="modal toasts" id="root" name="root">class, id and name</div>
<img src="https://evil.example/track.png" alt="tracker pixel">
<img src="../../../../etc/passwd" alt="escaping image">
<a href="../../AGENTS.md">link out of the knowledge base</a>
<object data="/api/health"></object><embed src="/api/health">
<base href="https://evil.example/">
<meta http-equiv="refresh" content="0;url=https://evil.example/">
<link rel="stylesheet" href="https://evil.example/x.css">
<details open ontoggle="window.__pwned='ontoggle'"><summary>summary</summary>details body</details>
<a href="data:text/html,<script>alert(1)</script>">data link</a>
<video src="https://evil.example/v.mp4" autoplay onloadstart="window.__pwned='video'"></video>
<audio src="x" onerror="window.__pwned='audio'"></audio>
<table background="https://evil.example/bg.png"><tr><td>cell</td></tr></table>
<img srcset="https://evil.example/a.png 1x" alt="srcset">
<button onclick="window.__pwned='button'">a button</button>
<marquee onstart="window.__pwned='marquee'">marquee</marquee>

![md image js](javascript:window.__pwned='imgjs')

![svg data](data:image/svg+xml,%3Csvg%20onload=%22parent.__pwned='svgdata'%22%3E%3C/svg%3E)

A good [relative link](index.md) and a good image:

![diagram](img/diagram.png)

A footnote with a payload[^x], and one that has no note[^none].

[^x]: <img src=x onerror="window.__pwned='fn-onerror'"> <script>window.__pwned='fn-script'</script> [js in a note](javascript:window.__pwned='fn-link') and honest text.

Plain text after.
