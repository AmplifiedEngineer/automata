// Keep this check at the publication boundary. Internal reports and git operations retain object IDs.
export function checkProse(
  text: string,
  kind: string,
  knownObjects: (string | null | undefined)[] = [],
) {
  if (typeof text !== "string" || !text.trim()) throw Error("Empty public text");
  const prose = text.replace(/(?:\b[A-Z][A-Z0-9_]*-|\/(?:pull|issues)\/|#)\d+\b/g, "ticket");
  const tokens = prose.match(/(?<![a-z0-9])[a-f0-9]{4,64}(?![a-z0-9])/gi) ?? [];
  const resemblesRevision = tokens.some(
    (token) =>
      token.length >= 7 ||
      (/[a-f]/i.test(token) && /\d/.test(token)) ||
      knownObjects.some((oid) => oid?.toLowerCase().startsWith(token.toLowerCase())),
  );
  if (
    resemblesRevision ||
    /(?:\b(?:commit|sha(?:-?1|-?256)?|revision)\s*[:#=]?\s*[`'"]?|\/(?:commit|commits|blob|tree)\/)[a-f0-9]{4,64}\b/i.test(
      text,
    ) ||
    /\[ae-harness\s|<!--/.test(text)
  )
    throw Error(
      "Rewrite using a PR, file or behaviour reference. Remove hashes and machine markers.",
    );
  if (kind === "prBody" && text.length > 1200)
    throw Error("The PR description exceeds 1200 characters");
  if (kind === "title" && (text.length > 72 || /[\r\n]/.test(text)))
    throw Error("The PR title must fit on one line within 72 characters");
  if (kind === "reply") {
    const prose = text.replace(/`[^`]*`|https?:\/\/\S+/g, "reference");
    if (
      [
        ...new Intl.Segmenter("en", {
          granularity: "sentence",
        }).segment(prose),
      ].length > 2 ||
      /\n\s*\n|^\s*[-*#]/m.test(text)
    )
      throw Error("Use one or two sentences in a review reply");
  }
  return text.trim();
}
