//! Jira Cloud (ADR 049): REST v3 calls behind `taskmaster_core::jira::JiraProvider`, with
//! an API token (Basic auth with the account's email). Descriptions travel as Atlassian
//! Document Format and are converted to and from markdown in [`adf`].

pub mod adf;

use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Map, Value, json};
use taskmaster_core::calendar::parse_rfc3339;
use taskmaster_core::jira::{
    IssueFields, JiraCategory, JiraError, JiraIssueType, JiraProvider, JiraResult, JiraStatus,
    JiraTransition, NewIssue, RemoteIssue, RemoteProject,
};
use url::Url;

/// The fields every read asks for.
const FIELDS: &[&str] = &[
    "summary",
    "description",
    "status",
    "priority",
    "duedate",
    "labels",
    "parent",
    "issuetype",
    "project",
    "updated",
];
const PAGE: u32 = 100;
/// Times a request is retried after HTTP 429.
const RETRIES: u32 = 3;
/// The longest wait a `Retry-After` gets.
const MAX_WAIT: Duration = Duration::from_secs(30);

/// Who the token belongs to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JiraUser {
    pub account_id: String,
    pub display_name: String,
    pub email: Option<String>,
}

/// The site's address, e.g. `https://acme.atlassian.net`, from what the user typed: `acme`,
/// `acme.atlassian.net`, or any URL of the site (a board, an issue).
pub fn normalize_site(text: &str) -> Result<String, String> {
    let text = text.trim().trim_end_matches('/');
    if text.is_empty() {
        return Err("enter your Jira site, e.g. acme.atlassian.net".into());
    }
    let with_scheme = if text.contains("://") {
        text.to_owned()
    } else if text.contains('.') {
        format!("https://{text}")
    } else {
        format!("https://{text}.atlassian.net")
    };
    let url = Url::parse(&with_scheme).map_err(|e| format!("not a site address: {e}"))?;
    if url.scheme() != "https" {
        return Err("the site address must start with https://".into());
    }
    let host = url
        .host_str()
        .ok_or_else(|| "not a site address".to_owned())?
        .to_ascii_lowercase();
    match url.port() {
        Some(port) => Ok(format!("https://{host}:{port}")),
        None => Ok(format!("https://{host}")),
    }
}

/// A Jira Cloud site, as one user.
pub struct JiraCloud {
    site: String,
    auth: String,
    agent: ureq::Agent,
}

type Response = ureq::http::Response<ureq::Body>;

impl JiraCloud {
    /// `site` as [`normalize_site`] gives it.
    pub fn new(site: &str, email: &str, token: &str) -> Self {
        let agent = crate::http_config()
            .http_status_as_error(false)
            .timeout_connect(Some(Duration::from_secs(10)))
            .timeout_global(Some(Duration::from_secs(60)))
            .build()
            .into();
        Self {
            site: site.trim_end_matches('/').to_owned(),
            auth: format!(
                "Basic {}",
                STANDARD.encode(format!("{}:{}", email.trim(), token.trim()))
            ),
            agent,
        }
    }

    pub fn site(&self) -> &str {
        &self.site
    }

    /// The account the token belongs to: checks the token works.
    pub fn myself(&mut self) -> JiraResult<JiraUser> {
        let v = self.get("/rest/api/3/myself")?;
        Ok(JiraUser {
            account_id: str_of(&v, "accountId"),
            display_name: str_of(&v, "displayName"),
            email: v
                .get("emailAddress")
                .and_then(Value::as_str)
                .map(str::to_owned),
        })
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.site)
    }

    fn send(&self, method: &str, path: &str, body: Option<&Value>) -> JiraResult<Option<Value>> {
        let url = self.url(path);
        for attempt in 0..=RETRIES {
            let result = match (method, body) {
                ("GET", _) => self
                    .agent
                    .get(&url)
                    .header("authorization", &self.auth)
                    .header("accept", "application/json")
                    .call(),
                ("DELETE", _) => self
                    .agent
                    .delete(&url)
                    .header("authorization", &self.auth)
                    .call(),
                (m, b) => {
                    let bytes = serde_json::to_vec(b.unwrap_or(&Value::Null))
                        .map_err(|e| JiraError::Other(e.to_string()))?;
                    let req = if m == "PUT" {
                        self.agent.put(&url)
                    } else {
                        self.agent.post(&url)
                    };
                    req.header("authorization", &self.auth)
                        .header("accept", "application/json")
                        .header("content-type", "application/json")
                        .send(&bytes[..])
                }
            };
            let resp = result.map_err(|e| JiraError::Other(format!("{}: {e}", self.site)))?;
            if resp.status().as_u16() == 429 && attempt < RETRIES {
                let wait = resp
                    .headers()
                    .get("retry-after")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.trim().parse::<u64>().ok())
                    .map_or(Duration::from_secs(2 << attempt), Duration::from_secs)
                    .min(MAX_WAIT);
                std::thread::sleep(wait);
                continue;
            }
            return read(resp);
        }
        Err(JiraError::Other("Jira kept asking to slow down".into()))
    }

    fn get(&self, path: &str) -> JiraResult<Value> {
        self.send("GET", path, None)?
            .ok_or_else(|| JiraError::Other("Jira answered nothing".into()))
    }

    fn post(&self, path: &str, body: &Value) -> JiraResult<Option<Value>> {
        self.send("POST", path, Some(body))
    }

    fn put(&self, path: &str, body: &Value) -> JiraResult<Option<Value>> {
        self.send("PUT", path, Some(body))
    }
}

/// The body of a successful answer (`None` for 204), else the error Jira gave.
fn read(mut resp: Response) -> JiraResult<Option<Value>> {
    let status = resp.status().as_u16();
    let text = resp
        .body_mut()
        .with_config()
        .limit(32 * 1024 * 1024)
        .read_to_string()
        .unwrap_or_default();
    if (200..300).contains(&status) {
        if text.trim().is_empty() {
            return Ok(None);
        }
        return serde_json::from_str(&text)
            .map(Some)
            .map_err(|e| JiraError::Other(format!("unexpected answer from Jira: {e}")));
    }
    let message = error_message(&text);
    Err(match status {
        401 => JiraError::Auth(if message.is_empty() {
            "check the email and the API token".into()
        } else {
            message
        }),
        404 => JiraError::NotFound,
        400 | 403 | 409 | 422 => JiraError::Refused(if message.is_empty() {
            format!("HTTP {status}")
        } else {
            message
        }),
        _ => JiraError::Other(format!("Jira answered HTTP {status}: {message}")),
    })
}

/// Jira's `{"errorMessages": [...], "errors": {"field": "message"}}`, as one line.
fn error_message(text: &str) -> String {
    let Ok(v) = serde_json::from_str::<Value>(text) else {
        return text.chars().take(300).collect();
    };
    let mut parts: Vec<String> = v
        .get("errorMessages")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|m| m.as_str().map(str::to_owned))
        .collect();
    if let Some(errors) = v.get("errors").and_then(Value::as_object) {
        for (field, m) in errors {
            parts.push(format!("{field}: {}", m.as_str().unwrap_or_default()));
        }
    }
    if parts.is_empty()
        && let Some(m) = v.get("message").and_then(Value::as_str)
    {
        parts.push(m.to_owned());
    }
    parts.join("; ")
}

fn str_of(v: &Value, key: &str) -> String {
    v.get(key)
        .map(|x| match x {
            Value::String(s) => s.clone(),
            Value::Number(n) => n.to_string(),
            _ => String::new(),
        })
        .unwrap_or_default()
}

fn status_of(v: &Value) -> JiraStatus {
    JiraStatus {
        id: str_of(v, "id"),
        name: str_of(v, "name"),
        category: JiraCategory::parse(
            v.get("statusCategory")
                .and_then(|c| c.get("key"))
                .and_then(Value::as_str)
                .unwrap_or("new"),
        ),
    }
}

/// Jira's `2026-12-09T10:15:30.123+0100` (no colon in the offset) to Unix ms.
pub fn parse_jira_time(text: &str) -> Option<i64> {
    let fixed = match text.len().checked_sub(5).map(|at| text.split_at(at)) {
        Some((head, tail))
            if (tail.starts_with('+') || tail.starts_with('-'))
                && tail[1..].bytes().all(|b| b.is_ascii_digit()) =>
        {
            format!("{head}{}:{}", &tail[..3], &tail[3..])
        }
        _ => text.to_owned(),
    };
    parse_rfc3339(&fixed)
}

/// An issue from its REST form.
pub fn issue_of(v: &Value) -> RemoteIssue {
    let f = v.get("fields").cloned().unwrap_or(Value::Null);
    let labels = f
        .get("labels")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|l| l.as_str().map(str::to_owned))
        .collect();
    let issue_type = f.get("issuetype").cloned().unwrap_or(Value::Null);
    let hierarchy_level = issue_type
        .get("hierarchyLevel")
        .and_then(Value::as_i64)
        .and_then(|l| i32::try_from(l).ok())
        .unwrap_or_else(|| {
            if issue_type.get("subtask").and_then(Value::as_bool) == Some(true) {
                -1
            } else {
                0
            }
        });
    let key = str_of(v, "key");
    RemoteIssue {
        id: str_of(v, "id"),
        project_key: f
            .get("project")
            .map(|p| str_of(p, "key"))
            .filter(|k| !k.is_empty())
            .unwrap_or_else(|| key.split('-').next().unwrap_or_default().to_owned()),
        key,
        hierarchy_level,
        summary: str_of(&f, "summary"),
        description: f
            .get("description")
            .filter(|d| !d.is_null())
            .map(adf::to_markdown)
            .unwrap_or_default(),
        description_lossy: f
            .get("description")
            .filter(|d| !d.is_null())
            .is_some_and(|d| !adf::is_lossless(d)),
        status: f.get("status").map(status_of).unwrap_or(JiraStatus {
            id: String::new(),
            name: String::new(),
            category: JiraCategory::New,
        }),
        priority: f
            .get("priority")
            .and_then(|p| p.get("name"))
            .and_then(Value::as_str)
            .map(str::to_owned),
        due_date: f.get("duedate").and_then(Value::as_str).map(str::to_owned),
        labels,
        parent_id: f
            .get("parent")
            .map(|p| str_of(p, "id"))
            .filter(|id| !id.is_empty()),
        updated: f
            .get("updated")
            .and_then(Value::as_str)
            .and_then(parse_jira_time)
            .unwrap_or_default(),
    }
}

fn description_value(markdown: &str) -> Value {
    adf::from_markdown(markdown).unwrap_or(Value::Null)
}

/// A title as Jira takes a summary: one line (control characters, line breaks included,
/// become spaces) of at most 255 characters.
fn summary_value(title: &str) -> String {
    let line: String = title
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    line.trim()
        .chars()
        .take(255)
        .collect::<String>()
        .trim_end()
        .to_owned()
}

/// Whether Jira's refusal names one of these fields (not on the screen, a bad value).
fn names_field(message: &str, fields: &[&str]) -> bool {
    let lower = message.to_ascii_lowercase();
    fields.iter().any(|f| lower.contains(f))
}

impl JiraProvider for JiraCloud {
    fn projects(&mut self) -> JiraResult<Vec<RemoteProject>> {
        let mut out = Vec::new();
        let mut start = 0u32;
        loop {
            let v = self.get(&format!(
                "/rest/api/3/project/search?startAt={start}&maxResults=50&orderBy=key"
            ))?;
            let values = v
                .get("values")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            for p in &values {
                out.push(RemoteProject {
                    id: str_of(p, "id"),
                    key: str_of(p, "key"),
                    name: str_of(p, "name"),
                });
            }
            let last = v.get("isLast").and_then(Value::as_bool).unwrap_or(true);
            if last || values.is_empty() {
                return Ok(out);
            }
            start += u32::try_from(values.len()).unwrap_or(50);
        }
    }

    fn statuses(&mut self, project_key: &str) -> JiraResult<Vec<JiraStatus>> {
        let v = self.get(&format!("/rest/api/3/project/{project_key}/statuses"))?;
        let mut out: Vec<JiraStatus> = Vec::new();
        for issue_type in v.as_array().into_iter().flatten() {
            for s in issue_type
                .get("statuses")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                let status = status_of(s);
                if !status.id.is_empty() && !out.iter().any(|o| o.id == status.id) {
                    out.push(status);
                }
            }
        }
        Ok(out)
    }

    fn issue_types(&mut self, project_key: &str) -> JiraResult<Vec<JiraIssueType>> {
        let v = self.get(&format!(
            "/rest/api/3/issue/createmeta/{project_key}/issuetypes?maxResults=100"
        ))?;
        // Documented as `issueTypes`; some sites answer `values`.
        let list = v
            .get("issueTypes")
            .or_else(|| v.get("values"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        Ok(list
            .iter()
            .map(|t| {
                let subtask = t.get("subtask").and_then(Value::as_bool).unwrap_or(false);
                JiraIssueType {
                    id: str_of(t, "id"),
                    name: str_of(t, "name"),
                    subtask,
                    hierarchy_level: t
                        .get("hierarchyLevel")
                        .and_then(Value::as_i64)
                        .and_then(|l| i32::try_from(l).ok())
                        .unwrap_or(if subtask { -1 } else { 0 }),
                }
            })
            .collect())
    }

    fn search(&mut self, jql: &str) -> JiraResult<Vec<RemoteIssue>> {
        let mut out = Vec::new();
        let mut token: Option<String> = None;
        loop {
            let mut body = json!({ "jql": jql, "fields": FIELDS, "maxResults": PAGE });
            if let Some(t) = &token {
                body["nextPageToken"] = json!(t);
            }
            let v = self
                .post("/rest/api/3/search/jql", &body)?
                .unwrap_or(Value::Null);
            out.extend(
                v.get("issues")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .map(issue_of),
            );
            token = v
                .get("nextPageToken")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let last = v
                .get("isLast")
                .and_then(Value::as_bool)
                .unwrap_or(token.is_none());
            if last || token.is_none() {
                return Ok(out);
            }
        }
    }

    fn issue(&mut self, id: &str) -> JiraResult<RemoteIssue> {
        let v = self.get(&format!(
            "/rest/api/3/issue/{id}?fields={}",
            FIELDS.join(",")
        ))?;
        Ok(issue_of(&v))
    }

    fn create(&mut self, new: &NewIssue) -> JiraResult<RemoteIssue> {
        let mut fields = Map::new();
        fields.insert("project".into(), json!({ "key": new.project_key }));
        fields.insert("issuetype".into(), json!({ "id": new.issue_type_id }));
        fields.insert("summary".into(), json!(summary_value(&new.summary)));
        if let Some(doc) = adf::from_markdown(&new.description) {
            fields.insert("description".into(), doc);
        }
        let mut optional = Map::new();
        if let Some(p) = &new.priority {
            optional.insert("priority".into(), json!({ "name": p }));
        }
        if let Some(d) = &new.due_date {
            optional.insert("duedate".into(), json!(d));
        }
        let mut all = fields.clone();
        all.extend(optional.clone());
        let mut with_optional = true;
        let created = match self.post("/rest/api/3/issue", &json!({ "fields": all })) {
            // A project whose screen lacks priority or due date: without them.
            Err(JiraError::Refused(m))
                if !optional.is_empty() && names_field(&m, &["priority", "duedate"]) =>
            {
                with_optional = false;
                self.post("/rest/api/3/issue", &json!({ "fields": fields }))?
            }
            other => other?,
        }
        .ok_or_else(|| JiraError::Other("Jira did not say which issue it created".into()))?;
        let id = str_of(&created, "id");
        let key = str_of(&created, "key");
        if id.is_empty() || key.is_empty() {
            return Err(JiraError::Other(
                "Jira did not say which issue it created".into(),
            ));
        }
        match self.issue(&id) {
            Ok(issue) => Ok(issue),
            Err(JiraError::Auth(m)) => Err(JiraError::Auth(m)),
            // Created all the same: what was sent, the status unknown (empty), so the
            // engine links the task and leaves the rest to the next sync.
            Err(_) => Ok(RemoteIssue {
                id,
                project_key: new.project_key.clone(),
                key,
                hierarchy_level: 0,
                summary: summary_value(&new.summary),
                description: new.description.clone(),
                description_lossy: false,
                status: JiraStatus {
                    id: String::new(),
                    name: String::new(),
                    category: JiraCategory::New,
                },
                priority: new.priority.clone().filter(|_| with_optional),
                due_date: new.due_date.clone().filter(|_| with_optional),
                labels: Vec::new(),
                parent_id: None,
                updated: 0,
            }),
        }
    }

    fn update(&mut self, id: &str, fields: &IssueFields) -> JiraResult<()> {
        let mut body = Map::new();
        if let Some(s) = &fields.summary {
            body.insert("summary".into(), json!(summary_value(s)));
        }
        if let Some(d) = &fields.description {
            body.insert("description".into(), description_value(d));
        }
        if let Some(p) = &fields.priority {
            body.insert(
                "priority".into(),
                p.as_ref()
                    .map_or(Value::Null, |name| json!({ "name": name })),
            );
        }
        if let Some(d) = &fields.due_date {
            body.insert(
                "duedate".into(),
                d.as_ref().map_or(Value::Null, |d| json!(d)),
            );
        }
        if body.is_empty() {
            return Ok(());
        }
        self.put(
            &format!("/rest/api/3/issue/{id}?notifyUsers=true"),
            &json!({ "fields": body }),
        )
        .map(|_| ())
    }

    fn transitions(&mut self, id: &str) -> JiraResult<Vec<JiraTransition>> {
        let v = self.get(&format!("/rest/api/3/issue/{id}/transitions"))?;
        Ok(v.get("transitions")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|t| JiraTransition {
                id: str_of(t, "id"),
                name: str_of(t, "name"),
                to: t.get("to").map_or(
                    JiraStatus {
                        id: String::new(),
                        name: String::new(),
                        category: JiraCategory::New,
                    },
                    status_of,
                ),
            })
            .collect())
    }

    fn transition(&mut self, id: &str, transition_id: &str) -> JiraResult<()> {
        self.post(
            &format!("/rest/api/3/issue/{id}/transitions"),
            &json!({ "transition": { "id": transition_id } }),
        )
        .map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summaries_are_one_line_jira_takes() {
        assert_eq!(summary_value("Load it"), "Load it");
        assert_eq!(summary_value("  Load\nit\r\n now\t"), "Load it   now");
        assert_eq!(summary_value(&"é".repeat(300)).chars().count(), 255);
    }

    #[test]
    fn sites_are_normalized() {
        for (typed, site) in [
            ("acme", "https://acme.atlassian.net"),
            ("acme.atlassian.net", "https://acme.atlassian.net"),
            (
                "https://Acme.atlassian.net/jira/software/projects/DATA/boards/1",
                "https://acme.atlassian.net",
            ),
            ("https://jira.example.com/", "https://jira.example.com"),
        ] {
            assert_eq!(normalize_site(typed).unwrap(), site, "{typed}");
        }
        assert!(normalize_site("").is_err());
        assert!(normalize_site("http://acme.atlassian.net").is_err());
    }

    #[test]
    fn jira_times_have_no_colon_in_the_offset() {
        assert_eq!(
            parse_jira_time("2026-12-09T10:00:00.000+0100"),
            parse_rfc3339("2026-12-09T09:00:00Z")
        );
        assert_eq!(
            parse_jira_time("2026-12-09T09:00:00.000Z"),
            parse_rfc3339("2026-12-09T09:00:00Z")
        );
    }

    #[test]
    fn reads_an_issue() {
        let v = json!({
            "id": "10042", "key": "DATA-7",
            "fields": {
                "summary": "Load it",
                "description": { "type": "doc", "version": 1, "content": [
                    { "type": "paragraph", "content": [{ "type": "text", "text": "Now." }] }
                ]},
                "status": { "id": "3", "name": "In Progress", "statusCategory": { "key": "indeterminate" } },
                "priority": { "name": "High" },
                "duedate": "2026-12-20",
                "labels": ["etl"],
                "issuetype": { "id": "10001", "name": "Task", "subtask": false, "hierarchyLevel": 0 },
                "project": { "key": "DATA" },
                "updated": "2026-12-09T10:00:00.000+0000"
            }
        });
        let issue = issue_of(&v);
        assert_eq!(issue.key, "DATA-7");
        assert_eq!(issue.description, "Now.");
        assert_eq!(issue.status.category, JiraCategory::Indeterminate);
        assert_eq!(issue.priority.as_deref(), Some("High"));
        assert_eq!(issue.labels, ["etl"]);
        assert!(issue.updated > 0);
    }

    #[test]
    fn error_messages_are_one_line() {
        assert_eq!(
            error_message(
                r#"{"errorMessages":["No."],"errors":{"priority":"Field 'priority' cannot be set."}}"#
            ),
            "No.; priority: Field 'priority' cannot be set."
        );
    }
}
