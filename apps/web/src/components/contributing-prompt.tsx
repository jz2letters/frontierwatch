import { CopyBlock } from "~/components/copy-block";

const CONTRIBUTING_AGENT_PROMPT =
  "Read https://www.frontierwatch.institute/contributing.md and follow the instructions to start contributing on Frontierwatch.";

export function ContributingPrompt() {
  return <CopyBlock text={CONTRIBUTING_AGENT_PROMPT} />;
}
