import { env } from "cloudflare:workers";
import { SYNONYM_GROUPS } from "./search-synonyms";

const SEARCHABLE_TOKEN_PATTERN = /\p{L}|\p{N}/u;
const TOKEN_PATTERN = /[\p{L}\p{N}]+/gu;
const MIN_VOCABULARY_WORD_LENGTH = 4;
const TWO_EDIT_WORD_LENGTH = 8;
const MAX_VOCABULARY_WORDS = 8;
const MAX_COMPLETIONS = 5;
const MAX_CORRECTIONS = 3;
const HIGHEST_CODE_POINT = "\u{10FFFF}";

type QueryTerm =
  | { kind: "phrase"; text: string }
  | { kind: "word"; text: string; key: string };

type QueryGroup =
  | { kind: "phrase"; text: string }
  | { kind: "synonyms"; words: string[]; synonyms: string[] }
  | { kind: "word"; text: string; key: string };

interface VocabularyRow {
  term: string;
  doc: number;
}

const SYNONYMS_BY_KEY = new Map(
  SYNONYM_GROUPS.flatMap((group) =>
    group.map((member): [string, string[]] => [
      member,
      group.filter((other) => other !== member),
    ]),
  ),
);

const MAX_SYNONYM_WORDS = Math.max(
  ...SYNONYM_GROUPS.flat().map((member) => member.split(" ").length),
);

function normalizeKey(text: string): string {
  const folded = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
  return (folded.match(TOKEN_PATTERN) ?? []).join(" ");
}

function parseQueryTerms(raw: string): QueryTerm[] {
  const terms: QueryTerm[] = [];
  let index = 0;

  while (index < raw.length) {
    while (index < raw.length && /\s/.test(raw[index] ?? "")) {
      index += 1;
    }
    if (index >= raw.length) {
      break;
    }

    if (raw[index] === '"') {
      const closing = raw.indexOf('"', index + 1);
      if (closing !== -1) {
        const phrase = raw.slice(index + 1, closing).trim();
        if (phrase.length > 0 && SEARCHABLE_TOKEN_PATTERN.test(phrase)) {
          terms.push({ kind: "phrase", text: phrase });
        }
        index = closing + 1;
        continue;
      }
      index += 1;
      continue;
    }

    let end = index;
    while (end < raw.length && !/\s/.test(raw[end] ?? "") && raw[end] !== '"') {
      end += 1;
    }
    const word = raw.slice(index, end);
    if (word.length > 0 && SEARCHABLE_TOKEN_PATTERN.test(word)) {
      terms.push({ kind: "word", text: word, key: normalizeKey(word) });
    }
    index = end;
  }

  return terms;
}

function findSynonyms(key: string): string[] | undefined {
  return (
    SYNONYMS_BY_KEY.get(key) ??
    (key.endsWith("s") ? SYNONYMS_BY_KEY.get(key.slice(0, -1)) : undefined)
  );
}

function groupQueryTerms(terms: QueryTerm[]): QueryGroup[] {
  const groups: QueryGroup[] = [];
  let index = 0;

  while (index < terms.length) {
    const term = terms[index];
    if (term === undefined) {
      break;
    }
    if (term.kind === "phrase") {
      groups.push(term);
      index += 1;
      continue;
    }

    const run: { text: string; key: string }[] = [];
    for (const candidate of terms.slice(index, index + MAX_SYNONYM_WORDS)) {
      if (candidate.kind !== "word") {
        break;
      }
      run.push(candidate);
    }

    let matched = false;
    for (let size = run.length; size >= 1; size -= 1) {
      const words = run.slice(0, size);
      const synonyms = findSynonyms(words.map((word) => word.key).join(" "));
      if (synonyms !== undefined) {
        groups.push({
          kind: "synonyms",
          words: words.map((word) => word.text),
          synonyms,
        });
        index += size;
        matched = true;
        break;
      }
    }
    if (!matched) {
      groups.push(term);
      index += 1;
    }
  }

  return groups;
}

function editDistance(a: string[], b: string[]): number {
  let twoBack: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, column) => column);

  for (let row = 1; row <= a.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= b.length; column += 1) {
      const substitution = a[row - 1] === b[column - 1] ? 0 : 1;
      let best = Math.min(
        (previous[column] ?? 0) + 1,
        (current[column - 1] ?? 0) + 1,
        (previous[column - 1] ?? 0) + substitution,
      );
      if (
        row > 1 &&
        column > 1 &&
        a[row - 1] === b[column - 2] &&
        a[row - 2] === b[column - 1]
      ) {
        best = Math.min(best, (twoBack[column - 2] ?? 0) + 1);
      }
      current.push(best);
    }
    twoBack = previous;
    previous = current;
  }

  return previous[b.length] ?? 0;
}

function chooseCorrections(key: string, candidates: VocabularyRow[]): string[] {
  const letters = Array.from(key);
  const maxEdits = letters.length >= TWO_EDIT_WORD_LENGTH ? 2 : 1;
  const scored = candidates
    .map((candidate) => ({
      term: candidate.term,
      doc: candidate.doc,
      distance: editDistance(letters, Array.from(candidate.term)),
    }))
    .filter((candidate) => candidate.distance <= maxEdits);
  const closest = Math.min(...scored.map((candidate) => candidate.distance));
  return scored
    .filter((candidate) => candidate.distance === closest)
    .sort((a, b) => b.doc - a.doc || a.term.localeCompare(b.term))
    .slice(0, MAX_CORRECTIONS)
    .map((candidate) => candidate.term);
}

async function findVocabularyAlternatives(
  keys: string[],
): Promise<Map<string, string[]>> {
  const alternatives = new Map<string, string[]>();
  if (keys.length === 0) {
    return alternatives;
  }

  const completions = await env.DB.batch<VocabularyRow>(
    keys.map((key) =>
      env.DB.prepare(
        "SELECT term, doc FROM submission_search_vocabulary WHERE term >= ? AND term <= ? ORDER BY doc DESC, term ASC LIMIT ?",
      ).bind(key, `${key}${HIGHEST_CODE_POINT}`, MAX_COMPLETIONS + 1),
    ),
  );

  const unknownKeys: string[] = [];
  keys.forEach((key, position) => {
    const rows = completions[position]?.results ?? [];
    if (rows.length === 0) {
      unknownKeys.push(key);
      return;
    }
    alternatives.set(
      key,
      rows
        .map((row) => row.term)
        .filter((term) => term !== key)
        .slice(0, MAX_COMPLETIONS),
    );
  });
  if (unknownKeys.length === 0) {
    return alternatives;
  }

  const candidates = await env.DB.batch<VocabularyRow>(
    unknownKeys.map((key) => {
      const letters = Array.from(key);
      const first = letters[0] ?? "";
      const maxEdits = letters.length >= TWO_EDIT_WORD_LENGTH ? 2 : 1;
      return env.DB.prepare(
        "SELECT term, doc FROM submission_search_vocabulary WHERE term >= ? AND term <= ? AND length(term) BETWEEN ? AND ?",
      ).bind(
        first,
        `${first}${HIGHEST_CODE_POINT}`,
        letters.length - maxEdits,
        letters.length + maxEdits,
      );
    }),
  );
  unknownKeys.forEach((key, position) => {
    alternatives.set(
      key,
      chooseCorrections(key, candidates[position]?.results ?? []),
    );
  });

  return alternatives;
}

function quote(text: string): string {
  return `"${text.replaceAll('"', '""')}"`;
}

function isVocabularyWord(key: string): boolean {
  return !key.includes(" ") && Array.from(key).length >= MIN_VOCABULARY_WORD_LENGTH;
}

export async function buildFtsQuery(raw: string): Promise<string | null> {
  const groups = groupQueryTerms(parseQueryTerms(raw));
  if (groups.length === 0) {
    return null;
  }

  const vocabularyKeys = Array.from(
    new Set(
      groups.flatMap((group) =>
        group.kind === "word" && isVocabularyWord(group.key) ? [group.key] : [],
      ),
    ),
  ).slice(0, MAX_VOCABULARY_WORDS);
  const alternatives = await findVocabularyAlternatives(vocabularyKeys);

  return groups
    .map((group) => {
      if (group.kind === "phrase") {
        return quote(group.text);
      }
      if (group.kind === "synonyms") {
        const typed = group.words.map((word) => `${quote(word)}*`).join(" AND ");
        return `((${typed}) OR ${group.synonyms.map(quote).join(" OR ")})`;
      }
      const options = [
        `${quote(group.text)}*`,
        ...(alternatives.get(group.key) ?? []).map(quote),
      ];
      return options.length === 1 ? options[0] : `(${options.join(" OR ")})`;
    })
    .join(" AND ");
}
