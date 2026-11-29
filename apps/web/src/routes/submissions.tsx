import {
  Link,
  createFileRoute,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { type SubmitEvent, useEffect, useRef, useState } from "react";
import { SubmissionRows } from "~/components/submission-rows";
import {
  listSubmissions,
  type SubmissionSort,
} from "~/lib/submissions/index.server";
import { decodeRelevanceCursor } from "~/lib/submissions/search";

const PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 200;

const SORT_LABELS: Record<SubmissionSort, string> = {
  relevance: "relevance",
  recent: "newest",
  oldest: "oldest",
};

interface SubmissionsSearch {
  q?: string;
  sort?: SubmissionSort;
  before?: number;
  after?: number;
  cursor?: string;
}

const loadSubmissions = createServerFn({ method: "GET" })
  .validator((input: SubmissionsSearch) => input)
  .handler(({ data }) =>
    listSubmissions({
      limit: PAGE_SIZE,
      query: data.q,
      sort: effectiveSort(data),
      before: data.before,
      after: data.after,
      cursorOffset:
        data.cursor === undefined
          ? undefined
          : (decodeRelevanceCursor(data.cursor) ?? undefined),
    }),
  );

function parseQuery(raw: unknown): string | undefined {
  const query =
    typeof raw === "string" || typeof raw === "number"
      ? String(raw).trim()
      : "";
  return query === "" ? undefined : query;
}

function parseSubmissionId(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0
    ? raw
    : undefined;
}

function effectiveSort(search: {
  q?: string;
  sort?: SubmissionSort;
}): SubmissionSort {
  return search.sort ?? (search.q === undefined ? "recent" : "relevance");
}

function searchFor(
  q: string | undefined,
  sort: SubmissionSort | undefined,
): SubmissionsSearch {
  const query = q === undefined ? {} : { q };
  return sort === undefined ||
    sort === effectiveSort(query) ||
    (sort === "relevance" && q === undefined)
    ? query
    : { ...query, sort };
}

export const Route = createFileRoute("/submissions")({
  validateSearch: (search: Record<string, unknown>): SubmissionsSearch => {
    const q = parseQuery(search.q);
    const base = searchFor(
      q,
      search.sort === "relevance" ||
        search.sort === "recent" ||
        search.sort === "oldest"
        ? search.sort
        : undefined,
    );
    const before = parseSubmissionId(search.before);
    const after = parseSubmissionId(search.after);
    switch (effectiveSort(base)) {
      case "relevance":
        return typeof search.cursor === "string"
          ? { ...base, cursor: search.cursor }
          : base;
      case "recent":
        return before === undefined ? base : { ...base, before };
      case "oldest":
        return after === undefined ? base : { ...base, after };
    }
  },
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => loadSubmissions({ data: deps }),
  head: ({ match }) => ({
    meta: [
      {
        title:
          match.search.q === undefined
            ? "Submissions · Frontierwatch"
            : `${match.search.q} · Submissions · Frontierwatch`,
      },
    ],
  }),
  component: SubmissionsPage,
});

function SubmissionsPage() {
  const { submissions, nextBefore, nextAfter, nextCursor } =
    Route.useLoaderData();
  const urlSearch = Route.useSearch();
  const { q } = urlSearch;
  const sort = effectiveSort(urlSearch);
  const paged =
    urlSearch.before !== undefined ||
    urlSearch.after !== undefined ||
    urlSearch.cursor !== undefined;
  const navigate = useNavigate({ from: "/submissions" });
  const loading = useRouterState({ select: (state) => state.isLoading });
  const [draft, setDraft] = useState(q ?? "");
  const [requested, setRequested] = useState(q);
  const [shownQ, setShownQ] = useState(q);
  const pendingSearch = useRef<ReturnType<typeof setTimeout>>(undefined);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => () => clearTimeout(pendingSearch.current), []);

  if (q !== shownQ) {
    setShownQ(q);
    if (q !== requested) {
      clearTimeout(pendingSearch.current);
      setDraft(q ?? "");
      setRequested(q);
    }
  }

  function search(raw: string) {
    clearTimeout(pendingSearch.current);
    const query = parseQuery(raw);
    if (query === requested) {
      return;
    }
    setRequested(query);
    void navigate({
      search: searchFor(query, urlSearch.sort),
      replace: true,
      resetScroll: false,
    });
  }

  function onDraftChange(value: string) {
    setDraft(value);
    clearTimeout(pendingSearch.current);
    pendingSearch.current = setTimeout(() => search(value), SEARCH_DEBOUNCE_MS);
  }

  function onSearch(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    search(draft);
  }

  function onClear() {
    setDraft("");
    search("");
    input.current?.focus();
  }

  return (
    <>
      <h1>Submissions</h1>
      <p className="muted">
        Every submission is immutable. Corrections are published as new
        submissions.
      </p>

      <form
        role="search"
        action="/submissions"
        className="search-form"
        onSubmit={onSearch}
      >
        <div className="search-field">
          <input
            ref={input}
            name="q"
            type="search"
            aria-label="Search submissions"
            value={draft}
            onChange={(event) => onDraftChange(event.target.value)}
            placeholder="Search titles, READMEs, and contributors"
            autoComplete="off"
          />
          {draft !== "" && (
            <button type="button" className="search-clear" onClick={onClear}>
              clear
            </button>
          )}
        </div>
      </form>

      <section className="search-results" aria-busy={loading}>
        <div className="search-status">
          {paged && (
            <p>
              <Link to="/submissions" search={searchFor(q, urlSearch.sort)}>
                Back to first page
              </Link>
            </p>
          )}
          <p className="search-sort">
            <span>sort</span>
            {(q === undefined
              ? (["recent", "oldest"] as const)
              : (["relevance", "recent", "oldest"] as const)
            ).map((option) =>
              option === sort ? (
                <span
                  key={option}
                  className="search-sort-current"
                  aria-current="true"
                >
                  {SORT_LABELS[option]}
                </span>
              ) : (
                <Link
                  key={option}
                  to="/submissions"
                  search={searchFor(q, option)}
                  activeOptions={{ exact: true }}
                  resetScroll={false}
                >
                  {SORT_LABELS[option]}
                </Link>
              ),
            )}
          </p>
        </div>
        {q !== undefined && submissions.length === 0 ? (
          <div className="muted" role="status" aria-live="polite">
            <p>No submissions match “{q}”.</p>
            <p>Try fewer words, a different spelling, or a broader term.</p>
          </div>
        ) : (
          <SubmissionRows submissions={submissions} />
        )}
        {nextBefore !== null && (
          <p className="note">
            <Link
              to="/submissions"
              search={{ ...searchFor(q, urlSearch.sort), before: nextBefore }}
            >
              Older submissions →
            </Link>
          </p>
        )}
        {nextAfter !== null && (
          <p className="note">
            <Link
              to="/submissions"
              search={{ ...searchFor(q, urlSearch.sort), after: nextAfter }}
            >
              Newer submissions →
            </Link>
          </p>
        )}
        {nextCursor !== null && (
          <p className="note">
            <Link
              to="/submissions"
              search={{ ...searchFor(q, urlSearch.sort), cursor: nextCursor }}
            >
              More results →
            </Link>
          </p>
        )}
      </section>
    </>
  );
}
