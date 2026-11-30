import { Link, createFileRoute, notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import {
  useCallback,
  useState,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { formatDate } from "~/lib/format";
import {
  getSubmissionReferences,
  parseSubmissionId,
  type HeritageNode,
  type SubmissionReferencesGraph,
} from "~/lib/submissions/index.server";
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  layoutReferenceGraph,
  reachableFrom,
  type ReferenceGraphLayout,
} from "~/lib/submissions/reference-graph";

const GRAPH_LIMIT = 200;

interface ReferenceGraphSearch {
  hideAncestorCitations?: true;
}

const loadReferenceGraph = createServerFn({ method: "GET" })
  .validator(
    (input: { rawId: string; includeAncestorCitations: boolean }) => input,
  )
  .handler(({ data }) => {
    const submissionId = parseSubmissionId(data.rawId);
    if (submissionId === null) {
      return null;
    }
    return getSubmissionReferences({
      submissionId,
      direction: "both",
      depth: "all",
      includeAncestorCitations: data.includeAncestorCitations,
      limit: GRAPH_LIMIT,
    });
  });

export const Route = createFileRoute("/submissions_/$id_/references")({
  validateSearch: (search: Record<string, unknown>): ReferenceGraphSearch =>
    search.hideAncestorCitations === true
      ? { hideAncestorCitations: true }
      : {},
  loaderDeps: ({ search }) => search,
  loader: async ({ params, deps }) => {
    const graph = await loadReferenceGraph({
      data: {
        rawId: params.id,
        includeAncestorCitations: deps.hideAncestorCitations !== true,
      },
    });
    if (graph === null) {
      throw notFound();
    }
    return graph;
  },
  head: ({ params }) => ({
    meta: [{ title: `References of #${params.id} · Frontierwatch` }],
  }),
  component: ReferenceGraphPage,
});

function ReferenceGraphPage() {
  const graph = Route.useLoaderData();
  const { hideAncestorCitations } = Route.useSearch();
  const root = graph.nodes.find((node) => node.id === graph.rootId);
  const hasAncestors = graph.nodes.some((node) => node.relation === "ancestor");
  const layout = layoutReferenceGraph(graph.nodes, graph.edges);

  return (
    <>
      <p className="crumbs">
        <Link to="/submissions">Submissions</Link> /{" "}
        <Link to="/submissions/$id" params={{ id: String(graph.rootId) }}>
          #{graph.rootId}
        </Link>{" "}
        / references
      </p>

      <h1>{root?.title ?? "Untitled submission"}</h1>

      <section>
        <h2 className="section-heading">
          <span>Reference graph</span>
          <span className="section-meta">
            {layout.generations.length} generations · {graph.nodes.length}{" "}
            submissions
          </span>
        </h2>
        <p className="graph-caption">
          <span>
            Earlier above, later below.
            <span className="graph-hint-hover">
              {" "}
              Hover a submission to trace what it references and what cites
              it.
            </span>
            <span className="graph-hint-touch">
              {" "}
              Tap a submission to trace what it references and what cites it.
              Tap it again to open it.
            </span>
          </span>
          {hasAncestors && (
            <Link
              to="/submissions/$id/references"
              params={{ id: String(graph.rootId) }}
              search={
                hideAncestorCitations ? {} : { hideAncestorCitations: true }
              }
              aria-pressed={!hideAncestorCitations}
              className="graph-toggle"
            >
              {hideAncestorCitations ? "[ ]" : "[x]"} other citations of
              ancestors
            </Link>
          )}
        </p>
        <ReferenceGraph key={graph.rootId} graph={graph} layout={layout} />
        <ReferenceList layout={layout} />
        {graph.truncated && (
          <p className="note">
            Showing the {GRAPH_LIMIT} submissions closest to #{graph.rootId}.
          </p>
        )}
      </section>
    </>
  );
}

function roleLabel(node: HeritageNode): string {
  switch (node.relation) {
    case "root":
      return "current";
    case "ancestor":
      return node.distance === 1 ? "ref" : `-${node.distance} hops`;
    case "descendant":
      return node.distance === 1 ? "cited by" : `+${node.distance} hops`;
    case "ancestor_citation":
      return "branch";
  }
}

function ReferenceList({
  layout,
}: {
  layout: ReferenceGraphLayout<HeritageNode>;
}) {
  return (
    <ol className="graph-list">
      {layout.generations.map((generation) => (
        <li key={generation.index}>
          <p className="graph-list-generation">GEN {generation.index}</p>
          <ul className="rows submission-rows">
            {layout.nodes
              .filter((placed) => placed.generation === generation.index)
              .map(({ node }) => (
                <li
                  key={node.id}
                  className={node.relation === "root" ? "graph-list-root" : undefined}
                >
                  <span className="muted">#{node.id}</span>
                  <span>
                    <Link
                      to={
                        node.relation === "root"
                          ? "/submissions/$id"
                          : "/submissions/$id/references"
                      }
                      params={{ id: String(node.id) }}
                    >
                      {node.title ?? node.excerpt ?? "Untitled submission"}
                    </Link>
                  </span>
                  <span className="muted">
                    {roleLabel(node)} · @{node.createdBy}
                    {node.createdBySuspended && " [suspended]"}
                  </span>
                  <span className="muted">{formatDate(node.createdAt)}</span>
                </li>
              ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}

function ReferenceGraph({
  graph,
  layout,
}: {
  graph: SubmissionReferencesGraph;
  layout: ReferenceGraphLayout<HeritageNode>;
}) {
  const [tracedId, setTracedId] = useState<number | null>(null);
  const rootCenter = layout.nodes
    .filter(({ node }) => node.id === graph.rootId)
    .map(({ x }) => x + CARD_WIDTH / 2)[0];
  const centerOnRoot = useCallback(
    (stage: HTMLDivElement | null) => {
      if (stage && rootCenter !== undefined) {
        stage.scrollLeft = rootCenter - stage.clientWidth / 2;
      }
    },
    [rootCenter],
  );
  const references =
    tracedId === null
      ? new Set<number>()
      : reachableFrom(graph.edges, tracedId, "references");
  const citations =
    tracedId === null
      ? new Set<number>()
      : reachableFrom(graph.edges, tracedId, "citations");
  const branchIds = new Set(
    graph.nodes
      .filter((node) => node.relation === "ancestor_citation")
      .map((node) => node.id),
  );

  function cardState(id: number): string {
    if (tracedId === null || id === tracedId) {
      return "";
    }
    if (references.has(id)) {
      return "is-reference";
    }
    if (citations.has(id)) {
      return "is-citation";
    }
    return "is-dim";
  }

  function traceOnHover(id: number, event: PointerEvent) {
    if (event.pointerType === "mouse") {
      setTracedId(id);
    }
  }

  function clearOnHoverEnd(event: PointerEvent) {
    if (event.pointerType === "mouse") {
      setTracedId(null);
    }
  }

  function traceOnKeyboardFocus(id: number, event: FocusEvent<HTMLElement>) {
    if (event.currentTarget.matches(":focus-visible")) {
      setTracedId(id);
    }
  }

  function traceOnFirstTap(id: number, event: MouseEvent) {
    if (tracedId !== id && window.matchMedia("(hover: none)").matches) {
      event.preventDefault();
      setTracedId(id);
    }
  }

  function edgeState(source: number, target: number): string {
    if (tracedId === null) {
      return branchIds.has(source) || branchIds.has(target) ? "is-branch" : "";
    }
    if ((source === tracedId || references.has(source)) && references.has(target)) {
      return "is-reference";
    }
    if ((target === tracedId || citations.has(target)) && citations.has(source)) {
      return "is-citation";
    }
    return "is-dim";
  }

  return (
    <div className="graph-stage" ref={centerOnRoot}>
      <div
        className="graph-canvas"
        style={{ width: layout.width, height: layout.height }}
        onPointerLeave={clearOnHoverEnd}
      >
        <svg
          className="graph-edges"
          width={layout.width}
          height={layout.height}
          aria-hidden="true"
        >
          <defs>
            {["edge", "reference", "citation"].map((kind) => (
              <marker
                key={kind}
                id={`graph-arrow-${kind}`}
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth="6"
                markerHeight="6"
                orient="auto"
              >
                <path d="M 0 1 L 7 4 L 0 7 z" className={`graph-arrow-${kind}`} />
              </marker>
            ))}
          </defs>
          {layout.edges.map((edge) => {
            const state = edgeState(edge.source, edge.target);
            const marker =
              state === "is-reference"
                ? "reference"
                : state === "is-citation"
                  ? "citation"
                  : "edge";
            return (
              <path
                key={`${edge.source}-${edge.target}`}
                className={`graph-edge ${state}`}
                d={edge.path}
                markerEnd={`url(#graph-arrow-${marker})`}
              />
            );
          })}
        </svg>

        {layout.generations.map((generation) => (
          <span
            key={generation.index}
            className="graph-generation"
            style={{ top: generation.y, height: CARD_HEIGHT }}
          >
            GEN {generation.index}
          </span>
        ))}

        {layout.nodes.map(({ node, x, y }) => (
          <Link
            key={node.id}
            to={
              node.relation === "root"
                ? "/submissions/$id"
                : "/submissions/$id/references"
            }
            params={{ id: String(node.id) }}
            className={`graph-card graph-card-${node.relation} ${cardState(node.id)}`}
            style={{ left: x, top: y, width: CARD_WIDTH, height: CARD_HEIGHT }}
            onPointerEnter={(event) => traceOnHover(node.id, event)}
            onFocus={(event) => traceOnKeyboardFocus(node.id, event)}
            onBlur={() => setTracedId(null)}
            onClick={(event) => traceOnFirstTap(node.id, event)}
          >
            <span className="graph-card-top">
              <span className="graph-card-id">#{node.id}</span>
              <span className="graph-card-role">{roleLabel(node)}</span>
            </span>
            <span className="graph-card-title">
              {node.title ?? node.excerpt ?? "Untitled submission"}
            </span>
            <span className="graph-card-foot">
              <span>
                @{node.createdBy}
                {node.createdBySuspended && " [suspended]"}
              </span>
              <span>{formatDate(node.createdAt)}</span>
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}
