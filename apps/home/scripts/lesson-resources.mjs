import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const EXTERNAL_HREF = /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i;

function buildLinkResolver(lesson) {
  const byCanonicalSource = new Map();
  const basenameCounts = new Map();
  const byBasename = new Map();
  const publishedTargets = new Set();
  for (const item of lesson.artifacts) {
    const destName = path.posix.basename(item.href);
    publishedTargets.add(destName);
    const sourceKey = item.source ? path.posix.normalize(item.source) : undefined;
    if (sourceKey) byCanonicalSource.set(sourceKey, destName);
    const base = path.posix.basename(item.source ?? item.href);
    basenameCounts.set(base, (basenameCounts.get(base) ?? 0) + 1);
    byBasename.set(base, destName);
  }
  for (const [base, count] of basenameCounts) {
    if (count > 1) byBasename.delete(base);
  }
  return (sourceRel, rawTarget) => {
    const normalized = rawTarget.replace(/^\.\//, "");
    if (sourceRel) {
      const resolved = path.posix.normalize(
        path.posix.join(path.posix.dirname(sourceRel), normalized),
      );
      if (byCanonicalSource.has(resolved)) return byCanonicalSource.get(resolved);
    }
    if (byBasename.has(normalized)) return byBasename.get(normalized);
    if (publishedTargets.has(normalized)) return normalized;
    return undefined;
  };
}

export async function prepareLessonResources(app, lessonNumber) {
  const lessons = JSON.parse(
    await readFile(path.join(app, "src/lib/lesson-resources.json"), "utf8"),
  );
  const reference = path.join(app, "reference");
  const useReference = existsSync(reference);
  const selected =
    lessonNumber === undefined ? lessons : lessons.filter((item) => item.number === lessonNumber);
  if (!selected.length) throw new Error("Unknown lesson " + lessonNumber);
  const files = selected.flatMap((lesson) => {
    const resolveLink = buildLinkResolver(lesson);
    const artifactFiles = lesson.artifacts.flatMap((artifact) => {
      const editions = artifact.markdown ? [artifact, artifact.markdown] : [artifact];
      return editions.map((edition) => ({
        source: useReference
          ? path.join(reference, "lessons", String(lesson.number), path.basename(edition.href))
          : path.resolve(app, "../..", edition.source),
        sourceRel: edition.source ? path.posix.normalize(edition.source) : undefined,
        destination: path.join(app, "public", edition.href),
        resolveLink: edition === artifact ? resolveLink : undefined,
      }));
    });
    const assetFiles = (lesson.assets ?? []).map((asset) => {
      const relativeHref = path.posix.relative(`/resources/lessons/${lesson.number}`, asset.href);
      return {
        source: useReference
          ? path.join(reference, "lessons", String(lesson.number), relativeHref)
          : path.resolve(app, "../..", asset.source),
        destination: path.join(app, "public", asset.href),
        resolveLink: undefined,
      };
    });
    return [...artifactFiles, ...assetFiles];
  });
  // Check every source before refreshing the generated directory.
  for (const { source } of files) {
    if (!existsSync(source)) throw new Error(`Missing lesson resource: ${source}`);
  }
  if (lessonNumber === undefined) {
    await rm(path.join(app, "public/resources/lessons"), { recursive: true, force: true });
  }
  let needsReviewDesignAssets = false;
  for (const { source, sourceRel, destination, resolveLink } of files) {
    await mkdir(path.dirname(destination), { recursive: true });
    if (!resolveLink) {
      await copyFile(source, destination);
      continue;
    }
    const rawHtml = await readFile(source, "utf8");
    if (rawHtml.includes("../../_design/")) needsReviewDesignAssets = true;
    const html = rawHtml
      .replace(
        /<a\b[^>]*\bhref=(["'])([^"'#?]+)(?:[?#][^"']*)?\1[^>]*>([\s\S]*?)<\/a>/gi,
        (match, _quote, target, label) => {
          if (EXTERNAL_HREF.test(target)) return match;
          if (/\.html$/i.test(target)) return resolveLink(sourceRel, target) ? match : label;
          if (/\.md$/i.test(target)) return label;
          return match;
        },
      )
      .replace(/href=(["'])([^"'#?]+)([?#][^"']*)?\1/g, (match, quote, target, suffix = "") => {
        if (EXTERNAL_HREF.test(target) || !/\.html$/i.test(target)) return match;
        const mapped = resolveLink(sourceRel, target);
        return mapped ? `href=${quote}${mapped}${suffix}${quote}` : match;
      });
    await writeFile(
      destination,
      html.replace(
        "</head>",
        `<style id="home-reader-overrides">
          .topbar, .doc-topbar { display: none !important; }
          html { scroll-padding-top: 16px !important; }
          [id] { scroll-margin-top: 16px !important; }
        </style></head>`,
      ),
    );
  }
  if (needsReviewDesignAssets) {
    const designSrc = useReference
      ? path.join(reference, "_design")
      : path.resolve(app, "../../mai-specs/_design");
    const designDst = path.join(app, "public/resources/_design");
    await mkdir(designDst, { recursive: true });
    for (const filename of ["review-base.css", "project-theme.css", "review-runtime.js"]) {
      const srcFile = path.join(designSrc, filename);
      if (existsSync(srcFile)) await copyFile(srcFile, path.join(designDst, filename));
    }
  }
  if (lessonNumber !== undefined) {
    const directory = path.join(app, "public/resources/lessons", String(lessonNumber));
    const destinations = new Set(files.map(({ destination }) => path.resolve(destination)));
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const filename = path.join(directory, entry.name);
      if (
        entry.isFile() &&
        /\.(html|md)$/i.test(entry.name) &&
        !destinations.has(path.resolve(filename))
      )
        await rm(filename);
    }
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [flag, value, ...extra] = process.argv.slice(2);
  if (flag !== "--lesson" || !/^[1-9]\d*$/.test(value ?? "") || extra.length) {
    throw new Error("Usage: node apps/home/scripts/lesson-resources.mjs --lesson <number>");
  }
  await prepareLessonResources(fileURLToPath(new URL("../", import.meta.url)), Number(value));
}
