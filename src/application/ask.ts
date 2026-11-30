import type { Policy } from "../domain/model.ts";
import type { Journal, Memory, Workspace } from "./ports/workflow.ts";
export async function ask(
  { c, store, memory, worker }: { c: Policy; store: Journal; memory: Memory; worker: Workspace },
  key: string,
  question: string,
  messageId?:number,
) {
  const job = store.job(key);
  const repo = job?.repo ?? Object.values(c.projects).find((p) => p.repo === key)?.repo;
  if (!repo) throw Error("Unknown ticket or configured repository");
  return worker.withProject(
    job?.project ?? Object.keys(c.projects).find((k) => c.projects[k].repo === repo),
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
        if(messageId===undefined)store.rememberTurn(key, question, answer);
        return answer;
      });
    },
    key,
  );
}
