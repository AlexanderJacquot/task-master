import type { JiraApi } from "../lib/api";
import type { JiraIssueType, JiraProject, JiraStatus } from "../lib/types";

export function jiraProject(overrides: Partial<JiraProject> = {}): JiraProject {
  return {
    id: "100",
    key: "DATA",
    name: "Data platform",
    synced: false,
    scope: "mine",
    target_project_id: null,
    target_epic_id: null,
    pulled_at: null,
    ...overrides,
  };
}

/** A Jira connection for component tests: records calls, keeps a status. */
export function fakeJira(
  initial: Partial<JiraStatus> = {},
  issueTypes: JiraIssueType[] = [
    { id: "10001", name: "Task", subtask: false, hierarchy_level: 0 },
    { id: "10002", name: "Bug", subtask: false, hierarchy_level: 0 },
  ],
) {
  const calls: string[] = [];
  let status: JiraStatus = {
    connected: false,
    site: null,
    email: null,
    display_name: null,
    interval_minutes: 15,
    syncing: false,
    last_sync_at: null,
    last_error: null,
    last_report: null,
    projects: [],
    statuses: [],
    ...initial,
  };
  const api: JiraApi = {
    status: async () => status,
    connect: async (site, email, token) => {
      calls.push(`connect ${site} ${email} ${token}`);
      status = {
        ...status,
        connected: true,
        site: `https://${site}`,
        email,
        display_name: "Ada",
        projects: [jiraProject(), jiraProject({ id: "200", key: "OPS", name: "Operations" })],
      };
      return status;
    },
    disconnect: async () => {
      calls.push("disconnect");
      status = { ...status, connected: false, site: null, email: null, projects: [] };
      return status;
    },
    refreshProjects: async () => {
      calls.push("refresh");
      return status;
    },
    setProject: async (id, choice) => {
      calls.push(`project ${id} ${JSON.stringify(choice)}`);
      status = {
        ...status,
        projects: status.projects.map((p) => (p.id === id ? { ...p, ...choice } : p)),
      };
      return status;
    },
    setStatus: async (jiraStatusId, statusId) => {
      calls.push(`status ${jiraStatusId} ${statusId}`);
      status = {
        ...status,
        statuses: status.statuses.map((m) =>
          m.id === jiraStatusId ? { ...m, status_id: statusId } : m,
        ),
      };
      return status;
    },
    setInterval: async (minutes) => {
      calls.push(`interval ${minutes}`);
      status = { ...status, interval_minutes: minutes };
      return status;
    },
    syncNow: async () => {
      calls.push("sync");
      return status;
    },
    issueTypes: async (projectKey) => {
      calls.push(`types ${projectKey}`);
      return issueTypes;
    },
    sendTask: async (taskId, projectKey, issueTypeId) => {
      calls.push(`send ${taskId} ${projectKey} ${issueTypeId}`);
      return `${projectKey}-1`;
    },
    onSynced: async () => () => {},
  };
  return { api, calls };
}
