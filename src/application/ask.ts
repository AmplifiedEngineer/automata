import type { Policy } from "#/src/domain/model.ts";
import type { Journal, Memory, Workspace } from "./ports/workflow.ts";
export async function ask(
  { c, store, memory, worker }: { c: Policy; store: Journal; memory: Memory; worker: Workspace },
  key: string,
  question: string,
  messageId?: number,
) {
  const job = store.job(key);
  const configuredProject = Object.entries(c.projects).find(([, project]) => project.repo === key);
  const repo = job?.repo ?? configuredProject?.[1].repo;
  const projectKey = job?.project ?? configuredProject?.[0];
  if (!repo || !projectKey) throw Error("Unknown ticket or configured repository");
  return worker.withProject(
    projectKey,
    async () => {
      await worker.validate();
      return worker.withReadDirectory(async (dir) => {
        await memory.sync(store);
        const recalled = await memory.recall(repo, key + " " + question);
        const result = await worker.agent("ask", dir, {
          messageId,
          conversation: store.conversation(key, 12),
          question,
          key,
          repo,
          pr: job?.pr,
          stage: job?.op?.phase,
          operatorDirection: job ? store.control(job.key).notes : [],
          events: job ? store.events(key, 60) : [],
          memory: recalled,
        });
        const answer = await worker.prose("answer", dir, {
          draft: result.answer,
          sources: result.sources,
          question,
        });
        if (messageId === undefined) store.rememberTurn(key, question, answer);
        return answer;
      });
    },
    key,
  );
}
