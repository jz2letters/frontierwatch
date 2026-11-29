import { Link, createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/publications")({
  head: () => ({ meta: [{ title: "Publications · Frontierwatch" }] }),
  component: PublicationsPage,
});

function PublicationsPage() {
  return (
    <>
      <h1>Publications</h1>
      <p>
        No publications yet. <Link to="/submissions">Browse submissions</Link>.
      </p>
    </>
  );
}
