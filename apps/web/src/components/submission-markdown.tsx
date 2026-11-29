import Markdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  resolveSubmissionRelativePath,
  submissionFilePageUrl,
} from "~/lib/submissions/preview";

const REMARK_PLUGINS = [remarkGfm];
const SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

interface SubmissionMarkdownFile {
  path: string;
  url: string;
}

function splitUrlSuffix(url: string): { path: string; hash: string } {
  const hashIndex = url.indexOf("#");
  const withoutHash = hashIndex === -1 ? url : url.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : url.slice(hashIndex);
  const queryIndex = withoutHash.indexOf("?");
  const path = queryIndex === -1 ? withoutHash : withoutHash.slice(0, queryIndex);
  return { path, hash };
}

function resolveSubmissionUrl(
  url: string,
  key: string,
  submissionId: number,
  currentPath: string,
  fileUrls: ReadonlyMap<string, string>,
): string {
  const safe = defaultUrlTransform(url);
  if (
    safe === "" ||
    safe.startsWith("#") ||
    safe.startsWith("/") ||
    SCHEME_PATTERN.test(safe)
  ) {
    return safe;
  }

  const { path, hash } = splitUrlSuffix(safe);
  const resolved = resolveSubmissionRelativePath(currentPath, path);
  if (resolved === null) {
    return safe;
  }

  const downloadUrl = fileUrls.get(resolved);
  if (downloadUrl === undefined) {
    return safe;
  }

  if (key === "src") {
    return downloadUrl;
  }
  return `${submissionFilePageUrl(submissionId, resolved)}${hash}`;
}

export function SubmissionMarkdown({
  submissionId,
  currentPath,
  files,
  content,
}: {
  submissionId: number;
  currentPath: string;
  files: ReadonlyArray<SubmissionMarkdownFile>;
  content: string;
}) {
  if (content.trim().length === 0) {
    return <p className="muted">Empty file.</p>;
  }

  const fileUrls = new Map(files.map((file) => [file.path, file.url]));

  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={REMARK_PLUGINS}
        urlTransform={(url, key) =>
          resolveSubmissionUrl(url, key, submissionId, currentPath, fileUrls)
        }
      >
        {content}
      </Markdown>
    </div>
  );
}
