import { Semaphore } from "./semaphore.ts";
import { codexAuthMethod } from "./process.ts";

const subscriptionSession = new Semaphore(1);

export function withCodexSubscriptionSession<T>(run: () => Promise<T>): Promise<T> {
  return codexAuthMethod() === "subscription" ? subscriptionSession.run(run) : run();
}
