#!/usr/bin/env node
// Writes the docs site's changelog page from CHANGELOG.md, which stays the
// one place release notes are written. `pnpm run docs:changelog` writes it,
// and the docs check fails when it's out of date. The formatter skips the
// page (.oxfmtrc.json): it would re-indent lines CHANGELOG.md keeps.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(import.meta.dirname, "..");
export const changelogPage = path.join(
	"site",
	"content",
	"docs",
	"(latest)",
	"changelog.mdx",
);
const site = "https://effetch-query.monarcode.dev";

const header = `---
title: Changelog
description: Every release of Effetch Query, newest first, with what it added, changed and fixed.
---

{/* Written by scripts/changelog-docs.mjs from CHANGELOG.md. Don't edit it: edit CHANGELOG.md, then run \`pnpm run docs:changelog\`. */}

An update within 0.1 doesn't break code written for 0.1.0, apart from the
one exception [Versioning](/docs/installation#versioning) lists. The
alphas and release candidates before 0.1.0 are in
[CHANGELOG.md](https://github.com/monarcode/effetch-query/blob/main/CHANGELOG.md)
on GitHub.
`;

// The page starts at the first stable release: the pre-releases before it
// stay in CHANGELOG.md.
const beforeFirstStable = (heading) => {
	const version = /^(\d+)\.(\d+)\.(\d+)(-\S+)?\s*$/.exec(heading);
	if (version === null) return false;
	const [major, minor, patch] = version.slice(1, 4).map(Number);
	const order = major - 0 || minor - 1 || patch - 0;
	return order < 0 || (order === 0 && version[4] !== undefined);
};

// MDX reads `<` and `{` as JSX, so prose escapes them. Code spans and
// fences are left as they are; a span can run across lines.
const escapeProse = (text) => {
	let out = "";
	let i = 0;
	while (i < text.length) {
		if (text[i] === "`") {
			let run = 1;
			while (text[i + run] === "`") run++;
			const ticks = "`".repeat(run);
			let close = text.indexOf(ticks, i + run);
			while (close !== -1 && text[close + run] === "`") {
				close = text.indexOf(ticks, close + run + 1);
			}
			if (close !== -1) {
				out += text.slice(i, close + run);
				i = close + run;
				continue;
			}
			out += ticks;
			i += run;
			continue;
		}
		const char = text[i];
		out +=
			char === "<"
				? "&lt;"
				: char === "{" || char === "}"
					? `\\${char}`
					: char;
		i++;
	}
	return out;
};

export function renderChangelog(
	markdown = readFileSync(path.join(root, "CHANGELOG.md"), "utf8"),
) {
	const lines = markdown.replace(/\r\n/g, "\n").split("\n");
	const first = lines.findIndex((line) => /^## /.test(line));
	if (first === -1) {
		throw new Error(
			"changelog-docs: CHANGELOG.md has no `## <version>` heading",
		);
	}
	// Unreleased changes aren't on npm yet, so the page lists releases only.
	const body = [];
	let skipping = false;
	for (const line of lines.slice(first)) {
		const heading = /^## (.*)$/.exec(line);
		if (heading !== null) {
			skipping =
				/^Unreleased\s*$/i.test(heading[1]) ||
				beforeFirstStable(heading[1]);
		}
		if (!skipping) body.push(line);
	}
	// Fences are copied as they are, except TypeScript ones: the docs check
	// compiles those, and an old release's code needn't compile today.
	const out = [];
	let prose = [];
	let fence;
	const flush = () => {
		out.push(escapeProse(prose.join("\n")));
		prose = [];
	};
	for (const line of body) {
		const opener = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
		if (fence === undefined && opener !== null) {
			if (/^\s*(ts|tsx|typescript|mts|cts)\b/i.test(opener[2])) {
				throw new Error(
					`changelog-docs: CHANGELOG.md has a TypeScript fence (${line.trim()}). The docs check would compile it on the changelog page: fence it as \`\`\`diff or \`\`\`text instead.`,
				);
			}
			flush();
			fence = opener[1];
			out.push(line);
			continue;
		}
		if (fence !== undefined) {
			out.push(line);
			if (
				line.trim().startsWith(fence) &&
				line.trim().replace(/[`~]/g, "") === ""
			) {
				fence = undefined;
			}
			continue;
		}
		prose.push(line);
	}
	flush();
	// Links into these docs are root-relative, as on every other page.
	const content = out
		.join("\n")
		.replaceAll(`](${site}/docs/`, "](/docs/")
		.replace(/\n+$/, "\n");
	return `${header}\n${content}`;
}

const invoked = process.argv[1] && realpathSync(process.argv[1]);
if (invoked === realpathSync(fileURLToPath(import.meta.url))) {
	writeFileSync(path.join(root, changelogPage), renderChangelog());
	console.log(`✓ wrote ${changelogPage}`);
}
