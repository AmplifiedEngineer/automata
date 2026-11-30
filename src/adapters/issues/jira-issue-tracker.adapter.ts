import type { Config } from "../configuration/schema.ts";
import { Jira } from "./jira-cli.adapter.ts";

import { JiraRest } from "./jira-rest.adapter.ts";

export class JiraTracker {
  api: Jira | JiraRest;
  private readonly cli: Jira;
  namespace: string;
  type = "jira";
  constructor(c: Config) {
    this.cli = new Jira(c);
    const accessToken = process.env.JIRA_OAUTH_ACCESS_TOKEN?.trim();
    this.api = accessToken ? new JiraRest(c, accessToken) : this.cli;
    this.namespace = c.jiraUrl;
  }
  async currentUser() {
    return this.api.whoami();
  }
  async discover() {
    return (await this.api.discover()).map((i) => ({
      id: i.id,
      key: i.key,
      project: i.fields.project.key,
      summary: i.fields.summary,
      url: this.url(i.key),
      status: i.fields.status.name,
    }));
  }
  async transition(key: string, status: string, expected: { assignee: string; source: string }) {
    await this.cli.transition(key, status, expected);
  }
  url(key) {
    return this.namespace + "/browse/" + key;
  }
  async issue(key) {
    return { ...(await this.api.issue(key)), url: this.url(key) };
  }
  async post(key, body) {
    return this.api.post(key, body);
  }
}
