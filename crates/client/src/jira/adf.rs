//! Atlassian Document Format (Jira Cloud's rich text) to and from the markdown task
//! descriptions use (ADR 049).
//!
//! Both directions cover what a task description holds: paragraphs, headings, lists (nested,
//! numbered, task lists), code blocks, quotes, rules, tables (to markdown only), and inline
//! strong, emphasis, strike, code and links. Jira-only nodes come out as readable text:
//! mentions as `@Name`, cards as their URL, panels as quotes, media as nothing. The merge
//! stores each side's own form (`jira_links.base`), so a lossy round trip never loops.
//!
//! Markdown nests what ADF refuses (a rule or heading in a list item or quote, a list item
//! opening on a nested list, `**`code`**`), and Jira then refuses the whole description.
//! [`from_markdown`] therefore ends by rewriting the document into what ADF allows where
//! each block sits, keeping the text (see `normalize`).

use serde_json::{Map, Value, json};

// ---------------------------------------------------------------------------------------
// ADF → markdown

/// Markdown for an ADF document; `""` for none.
pub fn to_markdown(doc: &Value) -> String {
    let blocks = children(doc);
    let mut out = blocks_md(blocks, "");
    while out.ends_with('\n') {
        out.pop();
    }
    out
}

/// Whether markdown carries the document whole, so sending an edit back loses nothing:
/// only what [`from_markdown`] writes. Anything else (media, mentions, emoji, cards,
/// dates, status lozenges, panels, tables, expands, underline, colours…) is kept by not
/// sending the description at all.
pub fn is_lossless(doc: &Value) -> bool {
    const NODES: &[&str] = &[
        "doc",
        "paragraph",
        "text",
        "hardBreak",
        "heading",
        "bulletList",
        "orderedList",
        "listItem",
        "taskList",
        "taskItem",
        "codeBlock",
        "blockquote",
        "rule",
    ];
    const MARKS: &[&str] = &["strong", "em", "strike", "code", "link"];
    let kind = doc.get("type").and_then(Value::as_str).unwrap_or("");
    if !NODES.contains(&kind) {
        return false;
    }
    let marks_ok = doc
        .get("marks")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .all(|m| MARKS.contains(&m.get("type").and_then(Value::as_str).unwrap_or("")));
    marks_ok && children(doc).iter().all(is_lossless)
}

fn children(node: &Value) -> &[Value] {
    node.get("content")
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn attr<'a>(node: &'a Value, name: &str) -> Option<&'a Value> {
    node.get("attrs").and_then(|a| a.get(name))
}

/// Blocks separated by a blank line, each line after the first prefixed by `indent`.
fn blocks_md(blocks: &[Value], indent: &str) -> String {
    let parts: Vec<String> = blocks
        .iter()
        .map(|b| block_md(b, indent))
        .filter(|s| !s.is_empty())
        .collect();
    parts
        .join(&format!("\n{indent}\n{indent}"))
        .replace(&format!("\n{indent}\n"), "\n\n")
}

fn block_md(node: &Value, indent: &str) -> String {
    let kind = node.get("type").and_then(Value::as_str).unwrap_or("");
    match kind {
        "paragraph" => inline_md(children(node), indent),
        "heading" => {
            let level = attr(node, "level")
                .and_then(Value::as_u64)
                .unwrap_or(1)
                .clamp(1, 6);
            format!(
                "{} {}",
                "#".repeat(usize::try_from(level).unwrap_or(1)),
                inline_md(children(node), indent)
            )
        }
        "bulletList" => list_md(node, indent, None),
        "orderedList" => {
            let start = attr(node, "order").and_then(Value::as_u64).unwrap_or(1);
            list_md(node, indent, Some(start))
        }
        "taskList" => children(node)
            .iter()
            .map(|item| {
                let done = attr(item, "state").and_then(Value::as_str) == Some("DONE");
                let inner = if children(item)
                    .iter()
                    .any(|c| c.get("type").and_then(Value::as_str) != Some("text"))
                {
                    blocks_md(children(item), &format!("{indent}  "))
                } else {
                    inline_md(children(item), indent)
                };
                format!("- [{}] {inner}", if done { "x" } else { " " })
            })
            .collect::<Vec<_>>()
            .join(&format!("\n{indent}")),
        "codeBlock" => {
            let lang = attr(node, "language").and_then(Value::as_str).unwrap_or("");
            let text: String = children(node)
                .iter()
                .filter_map(|t| t.get("text").and_then(Value::as_str))
                .collect();
            let body = text.replace('\n', &format!("\n{indent}"));
            format!("```{lang}\n{indent}{body}\n{indent}```")
        }
        "blockquote" | "panel" => {
            let inner = blocks_md(children(node), "");
            inner
                .lines()
                .map(|l| {
                    if l.is_empty() {
                        ">".to_owned()
                    } else {
                        format!("> {l}")
                    }
                })
                .collect::<Vec<_>>()
                .join(&format!("\n{indent}"))
        }
        "rule" => "---".to_owned(),
        "table" => table_md(node, indent),
        "mediaSingle" | "mediaGroup" | "media" => String::new(),
        "blockCard" | "embedCard" => attr(node, "url")
            .and_then(Value::as_str)
            .map(|u| format!("<{u}>"))
            .unwrap_or_default(),
        "expand" | "nestedExpand" => {
            let title = attr(node, "title").and_then(Value::as_str).unwrap_or("");
            let inner = blocks_md(children(node), indent);
            if title.is_empty() {
                inner
            } else {
                format!("**{title}**\n{indent}\n{indent}{inner}")
            }
        }
        // Inline content where a block was expected, or a node from a newer Jira.
        _ if node.get("text").is_some() => inline_md(std::slice::from_ref(node), indent),
        _ => blocks_md(children(node), indent),
    }
}

fn list_md(node: &Value, indent: &str, start: Option<u64>) -> String {
    let mut lines = Vec::new();
    for (i, item) in children(node).iter().enumerate() {
        let marker = match start {
            Some(n) => format!("{}. ", n + i as u64),
            None => "- ".to_owned(),
        };
        let inner_indent = format!("{indent}{}", " ".repeat(marker.len()));
        let mut parts = Vec::new();
        for (j, child) in children(item).iter().enumerate() {
            let text = block_md(child, &inner_indent);
            if text.is_empty() {
                continue;
            }
            let nested = matches!(
                child.get("type").and_then(Value::as_str),
                Some("bulletList" | "orderedList" | "taskList")
            );
            if j == 0 {
                parts.push(text);
            } else if nested {
                parts.push(format!("\n{inner_indent}{text}"));
            } else {
                parts.push(format!("\n{inner_indent}\n{inner_indent}{text}"));
            }
        }
        lines.push(format!("{marker}{}", parts.concat()));
    }
    lines.join(&format!("\n{indent}"))
}

fn table_md(node: &Value, indent: &str) -> String {
    let rows: Vec<Vec<String>> = children(node)
        .iter()
        .map(|row| {
            children(row)
                .iter()
                .map(|cell| {
                    blocks_md(children(cell), "")
                        .replace('\n', " ")
                        .replace('|', "\\|")
                })
                .collect()
        })
        .collect();
    let Some(width) = rows.iter().map(Vec::len).max().filter(|w| *w > 0) else {
        return String::new();
    };
    let line = |cells: &[String]| {
        let mut padded: Vec<String> = cells.to_vec();
        padded.resize(width, String::new());
        format!("| {} |", padded.join(" | "))
    };
    let mut out = vec![line(&rows[0]), format!("|{}", " --- |".repeat(width))];
    out.extend(rows[1..].iter().map(|r| line(r)));
    out.join(&format!("\n{indent}"))
}

fn inline_md(nodes: &[Value], indent: &str) -> String {
    let mut out = String::new();
    for node in nodes {
        match node.get("type").and_then(Value::as_str).unwrap_or("") {
            "text" => {
                let text = node.get("text").and_then(Value::as_str).unwrap_or("");
                out.push_str(&marked(text, node.get("marks").and_then(Value::as_array)));
            }
            "hardBreak" => {
                // Typed line breaks come back as typed.
                out.push('\n');
                out.push_str(indent);
            }
            "mention" => {
                let name = attr(node, "text")
                    .and_then(Value::as_str)
                    .unwrap_or("@someone");
                if name.starts_with('@') {
                    out.push_str(name);
                } else {
                    out.push('@');
                    out.push_str(name);
                }
            }
            "emoji" => out.push_str(
                attr(node, "text")
                    .or_else(|| attr(node, "shortName"))
                    .and_then(Value::as_str)
                    .unwrap_or(""),
            ),
            "inlineCard" => {
                if let Some(url) = attr(node, "url").and_then(Value::as_str) {
                    out.push_str(&format!("<{url}>"));
                }
            }
            "date" => {
                if let Some(ms) = attr(node, "timestamp").and_then(|t| {
                    t.as_str()
                        .and_then(|s| s.parse::<i64>().ok())
                        .or(t.as_i64())
                }) {
                    out.push_str(&taskmaster_core::utc_date(ms));
                }
            }
            "status" => out.push_str(attr(node, "text").and_then(Value::as_str).unwrap_or("")),
            _ => out.push_str(&inline_md(children(node), indent)),
        }
    }
    out
}

fn marked(text: &str, marks: Option<&Vec<Value>>) -> String {
    let Some(marks) = marks else {
        return escape(text);
    };
    let has = |kind: &str| {
        marks
            .iter()
            .any(|m| m.get("type").and_then(Value::as_str) == Some(kind))
    };
    let mut s = if has("code") {
        let fence = if text.contains('`') { "``" } else { "`" };
        format!("{fence}{text}{fence}")
    } else {
        escape(text)
    };
    if has("strike") {
        s = format!("~~{s}~~");
    }
    if has("em") {
        s = format!("*{s}*");
    }
    if has("strong") {
        s = format!("**{s}**");
    }
    if let Some(href) = marks
        .iter()
        .find(|m| m.get("type").and_then(Value::as_str) == Some("link"))
        .and_then(|m| m.get("attrs")?.get("href")?.as_str())
    {
        s = if text == href && marks.len() == 1 {
            format!("<{href}>")
        } else {
            format!("[{s}]({href})")
        };
    }
    s
}

/// Escapes what would otherwise start markup in plain text.
fn escape(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    for (i, &c) in chars.iter().enumerate() {
        // `_` inside a word (snake_case) starts nothing.
        let inside_word = c == '_'
            && i > 0
            && chars[i - 1].is_alphanumeric()
            && chars.get(i + 1).is_some_and(|n| n.is_alphanumeric());
        if matches!(c, '*' | '_' | '`' | '[' | ']' | '\\') && !inside_word {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

// ---------------------------------------------------------------------------------------
// markdown → ADF

/// An ADF document for a markdown description; `None` for an empty one. Always one Jira
/// accepts: markdown nests what ADF does not (see [`normalize`]).
pub fn from_markdown(markdown: &str) -> Option<Value> {
    let lines: Vec<&str> = markdown.lines().collect();
    let content = normalize(&parse_blocks(&lines));
    if content.is_empty() {
        return None;
    }
    Some(json!({ "type": "doc", "version": 1, "content": content }))
}

// ---------------------------------------------------------------------------------------
// What Jira accepts

/// The container blocks sit in. Jira refuses a whole description when one block sits
/// where ADF's schema does not allow it, and markdown allows nearly anything anywhere.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Within {
    Doc,
    /// A list item: paragraphs, lists, task lists and code, starting with a paragraph or code.
    ListItem,
    /// A quote: paragraphs, bullet and numbered lists, and code.
    Quote,
}

/// Rewrites parsed blocks into what ADF allows where they sit, keeping their text: a rule
/// in a list item or quote becomes the text `———`, a heading there bold text, a quote in a
/// quote or list item its content, a task list in a quote a bullet list with `[ ]` / `[x]`.
/// Marks Jira refuses together are dropped (`code` takes only `link`; no mark twice), empty
/// text and control characters go, and every `localId` is unique.
fn normalize(blocks: &[Value]) -> Vec<Value> {
    let mut ids = 0;
    normalize_blocks(blocks, Within::Doc, &mut ids)
}

fn normalize_blocks(blocks: &[Value], within: Within, ids: &mut u32) -> Vec<Value> {
    let mut out = Vec::new();
    for block in blocks {
        match block.get("type").and_then(Value::as_str).unwrap_or("") {
            "paragraph" => {
                let inline = clean_inline(children(block), None);
                if !inline.is_empty() {
                    out.push(json!({ "type": "paragraph", "content": inline }));
                }
            }
            "heading" if within == Within::Doc => {
                let mut node = json!({ "type": "heading", "attrs": block["attrs"].clone() });
                let inline = clean_inline(children(block), None);
                if !inline.is_empty() {
                    node["content"] = Value::Array(inline);
                }
                out.push(node);
            }
            "heading" => {
                let inline = clean_inline(children(block), Some(&json!({ "type": "strong" })));
                if !inline.is_empty() {
                    out.push(json!({ "type": "paragraph", "content": inline }));
                }
            }
            "rule" if within == Within::Doc => out.push(json!({ "type": "rule" })),
            // Text markdown reads back as text (`- ---` would be a rule of its own).
            "rule" => out.push(json!({ "type": "paragraph", "content": [
                { "type": "text", "text": "———" }
            ]})),
            "codeBlock" => {
                let text: String = children(block)
                    .iter()
                    .filter_map(|t| t.get("text").and_then(Value::as_str))
                    .collect::<String>()
                    .chars()
                    .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
                    .collect();
                let mut node = json!({ "type": "codeBlock" });
                if let Some(attrs) = block.get("attrs") {
                    node["attrs"] = attrs.clone();
                }
                if !text.is_empty() {
                    node["content"] = json!([{ "type": "text", "text": text }]);
                }
                out.push(node);
            }
            "blockquote" if within == Within::Doc => {
                let content = normalize_blocks(children(block), Within::Quote, ids);
                if !content.is_empty() {
                    out.push(json!({ "type": "blockquote", "content": content }));
                }
            }
            "blockquote" => out.extend(normalize_blocks(children(block), within, ids)),
            "bulletList" | "orderedList" => {
                let items: Vec<Value> = children(block)
                    .iter()
                    .map(|item| list_item_node(children(item), ids))
                    .collect();
                if !items.is_empty() {
                    let mut node = json!({ "type": block["type"].clone(), "content": items });
                    if let Some(attrs) = block.get("attrs") {
                        node["attrs"] = attrs.clone();
                    }
                    out.push(node);
                }
            }
            "taskList" if within == Within::Quote => {
                let items: Vec<Value> = task_items(block)
                    .into_iter()
                    .map(|(done, inline)| {
                        let mut content = vec![json!({
                            "type": "text", "text": if done { "[x] " } else { "[ ] " }
                        })];
                        content.extend(inline);
                        list_item_node(&[json!({ "type": "paragraph", "content": content })], ids)
                    })
                    .collect();
                if !items.is_empty() {
                    out.push(json!({ "type": "bulletList", "content": items }));
                }
            }
            "taskList" => {
                if let Some(node) = task_list_node(block, ids) {
                    out.push(node);
                }
            }
            // Nothing else is parsed; kept out rather than risk a refusal.
            _ => out.extend(normalize_blocks(children(block), within, ids)),
        }
    }
    out
}

/// A list item for these blocks: never empty, and starting with a paragraph or code.
fn list_item_node(blocks: &[Value], ids: &mut u32) -> Value {
    let mut content = normalize_blocks(blocks, Within::ListItem, ids);
    let starts_ok = content.first().is_some_and(|b| {
        matches!(
            b.get("type").and_then(Value::as_str),
            Some("paragraph" | "codeBlock")
        )
    });
    if !starts_ok {
        content.insert(0, json!({ "type": "paragraph", "content": [] }));
    }
    json!({ "type": "listItem", "content": content })
}

/// The items of a task list, nested ones included: done, and their inline content.
fn task_items(list: &Value) -> Vec<(bool, Vec<Value>)> {
    let mut out = Vec::new();
    for item in children(list) {
        if item.get("type").and_then(Value::as_str) == Some("taskList") {
            out.extend(task_items(item));
        } else {
            let done = attr(item, "state").and_then(Value::as_str) == Some("DONE");
            out.push((done, clean_inline(children(item), None)));
        }
    }
    out
}

fn task_list_node(list: &Value, ids: &mut u32) -> Option<Value> {
    *ids += 1;
    let list_id = format!("tasks-{ids}");
    let mut items = Vec::new();
    for item in children(list) {
        if item.get("type").and_then(Value::as_str) == Some("taskList") {
            items.extend(task_list_node(item, ids));
            continue;
        }
        *ids += 1;
        let state = if attr(item, "state").and_then(Value::as_str) == Some("DONE") {
            "DONE"
        } else {
            "TODO"
        };
        let mut node = json!({ "type": "taskItem", "attrs": { "localId": format!("task-{ids}"), "state": state } });
        let inline = clean_inline(children(item), None);
        if !inline.is_empty() {
            node["content"] = Value::Array(inline);
        }
        items.push(node);
    }
    (!items.is_empty())
        .then(|| json!({ "type": "taskList", "attrs": { "localId": list_id }, "content": items }))
}

/// Inline content as Jira takes it, with `extra` added to every text's marks.
fn clean_inline(nodes: &[Value], extra: Option<&Value>) -> Vec<Value> {
    let mut out = Vec::new();
    for node in nodes {
        match node.get("type").and_then(Value::as_str).unwrap_or("") {
            "text" => {
                let text: String = node
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .chars()
                    .filter(|c| !c.is_control() || *c == '\t')
                    .collect();
                if text.is_empty() {
                    continue;
                }
                let marks: Vec<Value> = node
                    .get("marks")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .chain(extra)
                    .cloned()
                    .collect();
                out.push(text_node(&text, &clean_marks(marks)));
            }
            "hardBreak" => out.push(json!({ "type": "hardBreak" })),
            _ => out.extend(clean_inline(children(node), extra)),
        }
    }
    // Line breaks around nothing (a line of control characters only) go too.
    let is_break = |n: &Value| n.get("type").and_then(Value::as_str) == Some("hardBreak");
    while out.first().is_some_and(is_break) {
        out.remove(0);
    }
    while out.last().is_some_and(is_break) {
        out.pop();
    }
    merge_texts(out)
}

/// Each mark once (the outermost); with `code`, only `link` besides.
fn clean_marks(marks: Vec<Value>) -> Vec<Value> {
    let kind = |m: &Value| {
        m.get("type")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned()
    };
    let mut seen = Vec::new();
    let mut out: Vec<Value> = marks
        .into_iter()
        .filter(|m| {
            let k = kind(m);
            let fresh = !seen.contains(&k);
            seen.push(k);
            fresh
        })
        .collect();
    if out.iter().any(|m| kind(m) == "code") {
        out.retain(|m| matches!(kind(m).as_str(), "code" | "link"));
    }
    out
}

fn indent_of(line: &str) -> usize {
    line.chars().take_while(|c| *c == ' ').count()
}

fn is_rule(line: &str) -> bool {
    let t: String = line.trim().chars().filter(|c| !c.is_whitespace()).collect();
    t.len() >= 3
        && (t.chars().all(|c| c == '-')
            || t.chars().all(|c| c == '*')
            || t.chars().all(|c| c == '_'))
}

/// A setext underline (`===` or `---`, nothing else on the line): the heading level it
/// gives the paragraph above it.
fn setext(line: &str) -> Option<u64> {
    if indent_of(line) > 3 {
        return None;
    }
    let t = line.trim();
    let first = t.chars().next()?;
    if !matches!(first, '=' | '-') || !t.chars().all(|c| c == first) {
        return None;
    }
    Some(if first == '=' { 1 } else { 2 })
}

fn heading(line: &str) -> Option<(usize, &str)> {
    let t = line.trim_start();
    let level = t.chars().take_while(|c| *c == '#').count();
    if !(1..=6).contains(&level) {
        return None;
    }
    let rest = &t[level..];
    if rest.is_empty() {
        return Some((level, ""));
    }
    rest.strip_prefix(' ')
        .map(|r| (level, r.trim_end_matches('#').trim()))
}

/// A list item's marker: `(ordered start, task state, text)`.
fn list_item(line: &str) -> Option<(Option<u64>, Option<bool>, &str)> {
    let t = line.trim_start();
    let (ordered, rest) = if let Some(r) = t
        .strip_prefix("- ")
        .or_else(|| t.strip_prefix("* "))
        .or_else(|| t.strip_prefix("+ "))
    {
        (None, r)
    } else {
        let digits = t.chars().take_while(char::is_ascii_digit).count();
        if digits == 0 || digits > 9 {
            return None;
        }
        let r = t[digits..]
            .strip_prefix(". ")
            .or_else(|| t[digits..].strip_prefix(") "))?;
        (Some(t[..digits].parse().ok()?), r)
    };
    if ordered.is_none() {
        if let Some(r) = rest.strip_prefix("[ ] ") {
            return Some((None, Some(false), r));
        }
        if let Some(r) = rest
            .strip_prefix("[x] ")
            .or_else(|| rest.strip_prefix("[X] "))
        {
            return Some((None, Some(true), r));
        }
    }
    Some((ordered, None, rest))
}

fn starts_block(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with("```")
        || t.starts_with("~~~")
        || heading(line).is_some()
        || t.starts_with('>')
        || is_rule(line)
        || list_item(line).is_some()
}

fn parse_blocks(lines: &[&str]) -> Vec<Value> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        let t = line.trim_start();
        if t.trim().is_empty() {
            i += 1;
            continue;
        }
        // Fenced code.
        if let Some(fence) = ["```", "~~~"].into_iter().find(|f| t.starts_with(f)) {
            let lang = t[3..].trim();
            let mut body = Vec::new();
            i += 1;
            while i < lines.len() && !lines[i].trim_start().starts_with(fence) {
                body.push(lines[i]);
                i += 1;
            }
            i += 1;
            let mut node = json!({ "type": "codeBlock" });
            if !lang.is_empty() {
                node["attrs"] = json!({ "language": lang });
            }
            let text = body.join("\n");
            if !text.is_empty() {
                node["content"] = json!([{ "type": "text", "text": text }]);
            }
            out.push(node);
            continue;
        }
        if let Some((level, text)) = heading(line) {
            let mut node = json!({ "type": "heading", "attrs": { "level": level } });
            let inline = parse_inline(text);
            if !inline.is_empty() {
                node["content"] = Value::Array(inline);
            }
            out.push(node);
            i += 1;
            continue;
        }
        if is_rule(line) {
            out.push(json!({ "type": "rule" }));
            i += 1;
            continue;
        }
        if t.starts_with('>') {
            let mut inner = Vec::new();
            while i < lines.len() && lines[i].trim_start().starts_with('>') {
                let l = lines[i].trim_start()[1..]
                    .strip_prefix(' ')
                    .unwrap_or(&lines[i].trim_start()[1..]);
                inner.push(l);
                i += 1;
            }
            let content = parse_blocks(&inner);
            if !content.is_empty() {
                out.push(json!({ "type": "blockquote", "content": content }));
            }
            continue;
        }
        if list_item(line).is_some() {
            let (node, next) = parse_list(lines, i, indent_of(line));
            out.push(node);
            i = next;
            continue;
        }
        // A paragraph: lines up to a blank one or another block; line breaks kept.
        let mut para = vec![line.trim()];
        i += 1;
        while i < lines.len()
            && !lines[i].trim().is_empty()
            && setext(lines[i]).is_none()
            && !starts_block(lines[i])
        {
            para.push(lines[i].trim());
            i += 1;
        }
        // Underlined by `===` or `---`: a heading, as the editor's preview shows it.
        if let Some(level) = lines.get(i).and_then(|l| setext(l)) {
            let text: Vec<&str> = para
                .iter()
                .map(|l| l.strip_suffix('\\').unwrap_or(l).trim_end())
                .collect();
            let mut node = json!({ "type": "heading", "attrs": { "level": level } });
            let inline = parse_inline(&text.join(" "));
            if !inline.is_empty() {
                node["content"] = Value::Array(inline);
            }
            out.push(node);
            i += 1;
            continue;
        }
        let mut content = Vec::new();
        for (n, l) in para.iter().enumerate() {
            if n > 0 {
                content.push(json!({ "type": "hardBreak" }));
            }
            let l = l.strip_suffix('\\').unwrap_or(l);
            content.extend(parse_inline(l));
        }
        out.push(json!({ "type": "paragraph", "content": content }));
    }
    out
}

/// A list starting at `start` with items at `indent`; returns it and the next line.
fn parse_list(lines: &[&str], start: usize, indent: usize) -> (Value, usize) {
    let (ordered, task, _) = list_item(lines[start]).expect("a list item");
    let kind = match (ordered, task) {
        (_, Some(_)) => "taskList",
        (Some(_), None) => "orderedList",
        (None, None) => "bulletList",
    };
    let mut items = Vec::new();
    let mut i = start;
    while i < lines.len() {
        let line = lines[i];
        if line.trim().is_empty() {
            // A blank line ends the list unless an item or its continuation follows.
            let next = lines[i + 1..]
                .iter()
                .position(|l| !l.trim().is_empty())
                .map(|p| i + 1 + p);
            match next {
                Some(n)
                    if indent_of(lines[n]) > indent
                        || (indent_of(lines[n]) == indent && list_item(lines[n]).is_some()) =>
                {
                    i = n;
                    continue;
                }
                _ => break,
            }
        }
        // `- - -` is a rule, not an item.
        if indent_of(line) < indent || is_rule(line) {
            break;
        }
        let Some((o, t, text)) = list_item(line).filter(|_| indent_of(line) == indent) else {
            break;
        };
        // Another kind of list at the same level starts a new list.
        let same = match kind {
            "taskList" => t.is_some(),
            "orderedList" => o.is_some(),
            _ => o.is_none() && t.is_none(),
        };
        if !same {
            break;
        }
        i += 1;
        // Its own lines: continuations and nested blocks, indented deeper.
        let mut body = vec![text.to_owned()];
        let content_indent = indent + 2;
        while i < lines.len() {
            let l = lines[i];
            if l.trim().is_empty() {
                let next = lines[i + 1..]
                    .iter()
                    .position(|x| !x.trim().is_empty())
                    .map(|p| i + 1 + p);
                match next {
                    Some(n) if indent_of(lines[n]) >= content_indent => {
                        body.push(String::new());
                        i += 1;
                        continue;
                    }
                    _ => break,
                }
            }
            if indent_of(l) < content_indent && (list_item(l).is_some() || indent_of(l) <= indent) {
                break;
            }
            let cut = indent_of(l).min(content_indent);
            body.push(l[cut..].to_owned());
            i += 1;
        }
        let refs: Vec<&str> = body.iter().map(String::as_str).collect();
        let blocks = parse_blocks(&refs);
        let item = if kind == "taskList" {
            // A task item holds one line of text: `- [ ] ---` is the text `---`.
            let inline: Vec<Value> = blocks
                .first()
                .filter(|b| b.get("type").and_then(Value::as_str) == Some("paragraph"))
                .map_or_else(|| parse_inline(text), |b| children(b).to_vec());
            let mut item = Map::new();
            item.insert("type".into(), json!("taskItem"));
            item.insert(
                "attrs".into(),
                json!({ "localId": format!("t{}", items.len() + 1), "state": if t == Some(true) { "DONE" } else { "TODO" } }),
            );
            if !inline.is_empty() {
                item.insert("content".into(), Value::Array(inline));
            }
            Value::Object(item)
        } else {
            let blocks = if blocks.is_empty() {
                vec![json!({ "type": "paragraph", "content": [] })]
            } else {
                blocks
            };
            json!({ "type": "listItem", "content": blocks })
        };
        items.push(item);
    }
    let mut node = json!({ "type": kind, "content": items });
    if kind == "taskList" {
        node["attrs"] = json!({ "localId": "tasks" });
    }
    if let Some(n) = ordered.filter(|n| *n != 1) {
        node["attrs"] = json!({ "order": n });
    }
    (node, i)
}

/// Inline markdown: code spans, links, `**strong**`, `*em*`/`_em_`, `~~strike~~`,
/// `<autolinks>` and backslash escapes.
fn parse_inline(text: &str) -> Vec<Value> {
    let mut out = Vec::new();
    inline_into(text, &[], &mut out);
    merge_texts(out)
}

fn text_node(text: &str, marks: &[Value]) -> Value {
    let mut node = json!({ "type": "text", "text": text });
    if !marks.is_empty() {
        node["marks"] = Value::Array(marks.to_vec());
    }
    node
}

fn with_mark(marks: &[Value], mark: Value) -> Vec<Value> {
    let mut m = marks.to_vec();
    m.push(mark);
    m
}

fn inline_into(text: &str, marks: &[Value], out: &mut Vec<Value>) {
    let chars: Vec<char> = text.chars().collect();
    let mut plain = String::new();
    let flush = |plain: &mut String, out: &mut Vec<Value>| {
        if !plain.is_empty() {
            out.push(text_node(plain, marks));
            plain.clear();
        }
    };
    let rest = |from: usize| -> String { chars[from..].iter().collect() };
    let mut i = 0;
    'scan: while i < chars.len() {
        let c = chars[i];
        // Escapes.
        if c == '\\' && i + 1 < chars.len() && chars[i + 1].is_ascii_punctuation() {
            plain.push(chars[i + 1]);
            i += 2;
            continue 'scan;
        }
        // Code spans.
        if c == '`' {
            let ticks = chars[i..].iter().take_while(|c| **c == '`').count();
            let fence: String = "`".repeat(ticks);
            let after = rest(i + ticks);
            if let Some(end) = after.find(&fence) {
                flush(&mut plain, out);
                let code = after[..end].trim_matches(' ');
                if !code.is_empty() {
                    out.push(text_node(
                        code,
                        &with_mark(marks, json!({ "type": "code" })),
                    ));
                }
                i += ticks + after[..end].chars().count() + ticks;
                continue;
            }
        }
        // Links: [text](url).
        if c == '['
            && let Some(close) = find_close(&chars, i)
            && chars.get(close + 1) == Some(&'(')
            && let Some(paren) = chars[close + 2..].iter().position(|c| *c == ')')
        {
            let label: String = chars[i + 1..close].iter().collect();
            let href: String = chars[close + 2..close + 2 + paren].iter().collect();
            let href = href.trim();
            if !href.is_empty() && !href.contains(' ') {
                flush(&mut plain, out);
                let link = json!({ "type": "link", "attrs": { "href": href } });
                inline_into(&label, &with_mark(marks, link), out);
                i = close + 2 + paren + 1;
                continue;
            }
        }
        // Autolinks: <https://…>.
        if c == '<' {
            let after = rest(i + 1);
            if let Some(end) = after.find('>') {
                let url = &after[..end];
                if (url.starts_with("http://")
                    || url.starts_with("https://")
                    || url.starts_with("mailto:"))
                    && !url.contains(' ')
                {
                    flush(&mut plain, out);
                    let link = json!({ "type": "link", "attrs": { "href": url } });
                    out.push(text_node(url, &with_mark(marks, link)));
                    i += 1 + url.chars().count() + 1;
                    continue;
                }
            }
        }
        // Strong, strike, emphasis.
        for (delim, mark) in [
            ("**", "strong"),
            ("__", "strong"),
            ("~~", "strike"),
            ("*", "em"),
            ("_", "em"),
        ] {
            let d: Vec<char> = delim.chars().collect();
            if !chars[i..].starts_with(&d) {
                continue;
            }
            let start = i + d.len();
            // Not `_` inside a word (snake_case), nor a delimiter followed by a space.
            let inside_word = delim.starts_with('_') && i > 0 && chars[i - 1].is_alphanumeric();
            if inside_word || chars.get(start).is_none_or(|c| c.is_whitespace()) {
                break;
            }
            if let Some(end) = find_delim(&chars, start, &d) {
                flush(&mut plain, out);
                let inner: String = chars[start..end].iter().collect();
                inline_into(&inner, &with_mark(marks, json!({ "type": mark })), out);
                i = end + d.len();
                continue 'scan;
            }
            break;
        }
        plain.push(c);
        i += 1;
    }
    flush(&mut plain, out);
}

/// The `]` closing the `[` at `open`, with nesting.
fn find_close(chars: &[char], open: usize) -> Option<usize> {
    let mut depth = 0;
    let mut i = open;
    while i < chars.len() {
        match chars[i] {
            '\\' => i += 1,
            '[' => depth += 1,
            ']' => {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
            }
            _ => {}
        }
        i += 1;
    }
    None
}

/// The closing delimiter after `from`, not preceded by whitespace.
fn find_delim(chars: &[char], from: usize, d: &[char]) -> Option<usize> {
    let mut i = from + 1;
    while i + d.len() <= chars.len() {
        if chars[i] == '\\' {
            i += 2;
            continue;
        }
        if chars[i..].starts_with(d) && !chars[i - 1].is_whitespace() {
            // `**` is not an `*` emphasis end.
            if d == ['*'] && chars.get(i + 1) == Some(&'*') {
                i += 2;
                continue;
            }
            return Some(i);
        }
        i += 1;
    }
    None
}

/// Joins neighbouring text nodes with the same marks.
fn merge_texts(nodes: Vec<Value>) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for node in nodes {
        if let Some(last) = out.last_mut()
            && last.get("type") == Some(&json!("text"))
            && node.get("type") == Some(&json!("text"))
            && last.get("marks") == node.get("marks")
        {
            let joined = format!(
                "{}{}",
                last["text"].as_str().unwrap_or(""),
                node["text"].as_str().unwrap_or("")
            );
            last["text"] = json!(joined);
            continue;
        }
        out.push(node);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn round(md: &str) -> String {
        to_markdown(&from_markdown(md).unwrap_or(Value::Null))
    }

    #[test]
    fn markdown_survives_a_round_trip() {
        for md in [
            "Plain text.",
            "# Title\n\nSome **bold**, *em*, ~~gone~~ and `code`.",
            "A [link](https://example.com) and <https://example.org>.",
            "- one\n- two\n  - nested\n- three",
            "1. first\n2. second",
            "- [ ] open\n- [x] done",
            "```sql\nSELECT 1;\n```",
            "> quoted\n> twice",
            "Before\n\n---\n\nAfter",
            "Line one\nLine two",
            "snake_case_name stays",
        ] {
            assert_eq!(round(md), md, "{md}");
        }
    }

    #[test]
    fn empty_is_none() {
        assert_eq!(from_markdown(""), None);
        assert_eq!(from_markdown("\u{7}\n\u{0}"), None);
        assert_eq!(from_markdown("\n\n  \n"), None);
        assert_eq!(to_markdown(&Value::Null), "");
    }

    #[test]
    fn knows_what_markdown_carries_whole() {
        let plain = from_markdown("# Plan\n\n- **one** [link](https://x.y)\n- `two`").unwrap();
        assert!(is_lossless(&plain));
        let p = |inline: Value| {
            json!({ "type": "doc", "version": 1, "content": [
                { "type": "paragraph", "content": [inline] }
            ]})
        };
        assert!(!is_lossless(&p(
            json!({ "type": "mention", "attrs": { "id": "1", "text": "@Ann" } })
        )));
        assert!(!is_lossless(&p(
            json!({ "type": "text", "text": "u", "marks": [{ "type": "underline" }] })
        )));
        let media = json!({ "type": "doc", "version": 1, "content": [
            { "type": "mediaSingle", "content": [{ "type": "media", "attrs": { "id": "x" } }] }
        ]});
        assert!(!is_lossless(&media));
    }

    #[test]
    fn reads_jira_only_nodes_as_text() {
        let doc = json!({ "type": "doc", "version": 1, "content": [
            { "type": "paragraph", "content": [
                { "type": "text", "text": "Ask " },
                { "type": "mention", "attrs": { "id": "1", "text": "@Ada" } },
                { "type": "text", "text": " about " },
                { "type": "inlineCard", "attrs": { "url": "https://x.atlassian.net/browse/DATA-1" } }
            ]},
            { "type": "panel", "attrs": { "panelType": "info" }, "content": [
                { "type": "paragraph", "content": [{ "type": "text", "text": "Heads up" }] }
            ]},
            { "type": "table", "content": [
                { "type": "tableRow", "content": [
                    { "type": "tableHeader", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "A" }] }] },
                    { "type": "tableHeader", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "B" }] }] }
                ]},
                { "type": "tableRow", "content": [
                    { "type": "tableCell", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "1" }] }] },
                    { "type": "tableCell", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "2" }] }] }
                ]}
            ]}
        ]});
        assert_eq!(
            to_markdown(&doc),
            "Ask @Ada about <https://x.atlassian.net/browse/DATA-1>\n\n> Heads up\n\n\
             | A | B |\n| --- | --- |\n| 1 | 2 |"
        );
    }

    /// What Jira's ADF schema refuses, written out from it apart from [`normalize`]: the
    /// blocks each container takes, a list item's first block, mark combinations, empty
    /// text, and `localId`s used twice. Returns the first problem.
    fn refusal(doc: &Value) -> Option<String> {
        fn kind(n: &Value) -> &str {
            n.get("type").and_then(Value::as_str).unwrap_or("?")
        }
        fn check(n: &Value, ids: &mut Vec<String>) -> Result<(), String> {
            let k = kind(n);
            let allowed: &[&str] = match k {
                "doc" => &[
                    "paragraph",
                    "heading",
                    "bulletList",
                    "orderedList",
                    "taskList",
                    "codeBlock",
                    "blockquote",
                    "rule",
                ],
                "listItem" => &[
                    "paragraph",
                    "bulletList",
                    "orderedList",
                    "taskList",
                    "codeBlock",
                ],
                "blockquote" => &["paragraph", "bulletList", "orderedList", "codeBlock"],
                "bulletList" | "orderedList" => &["listItem"],
                "taskList" => &["taskItem", "taskList"],
                "paragraph" | "heading" | "taskItem" => &["text", "hardBreak"],
                "codeBlock" => &["text"],
                "text" | "hardBreak" | "rule" => &[],
                _ => return Err(format!("unknown node {k}")),
            };
            let content = children(n);
            if let Some(bad) = content.iter().find(|c| !allowed.contains(&kind(c))) {
                return Err(format!("{} in {k}", kind(bad)));
            }
            if matches!(
                k,
                "bulletList" | "orderedList" | "taskList" | "listItem" | "blockquote"
            ) && content.is_empty()
            {
                return Err(format!("empty {k}"));
            }
            if k == "listItem" && !matches!(kind(&content[0]), "paragraph" | "codeBlock") {
                return Err(format!("listItem starting with {}", kind(&content[0])));
            }
            if matches!(k, "taskList" | "taskItem") {
                let id = attr(n, "localId").and_then(Value::as_str).unwrap_or("");
                if id.is_empty() || ids.iter().any(|i| i == id) {
                    return Err(format!("{k} localId {id:?} missing or used twice"));
                }
                ids.push(id.to_owned());
            }
            if k == "text" {
                let text = n.get("text").and_then(Value::as_str).unwrap_or("");
                if text.is_empty() {
                    return Err("empty text".into());
                }
                let marks: Vec<&str> = n
                    .get("marks")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .map(kind)
                    .collect();
                for (i, m) in marks.iter().enumerate() {
                    if marks[..i].contains(m) {
                        return Err(format!("mark {m} twice on {text:?}"));
                    }
                }
                if marks.contains(&"code") && marks.iter().any(|m| !matches!(*m, "code" | "link")) {
                    return Err(format!("code with {marks:?} on {text:?}"));
                }
            }
            content.iter().try_for_each(|c| check(c, ids))
        }
        check(doc, &mut Vec::new()).err()
    }

    /// Markdown that nests what ADF does not, or marks Jira refuses together.
    const AWKWARD: &[&str] = &[
        "- item\n  ---",
        "- item\n\n  ***\n\n  after",
        "1. ---",
        "* ---",
        "+ - - -",
        "- a\n- - -\n- b",
        "- Title\n  -----",
        "- Title\n  =====",
        "> quote\n> ---",
        "> Title\n> ---",
        "> # Heading\n> text",
        "> > nested\n> > twice",
        "- > quoted in a list",
        "- # heading in a list",
        "- - nested first",
        "- \n  - sub",
        "1. \n   1. sub",
        "- [ ] ---",
        "- [ ] # not a heading",
        "> - [ ] task\n> - [x] done",
        "- [ ] one\n\n- [ ] two",
        "- [ ] a\n\n---\n\n- [ ] b",
        "- item\n  - [ ] sub task",
        "**`code`**",
        "~~*`code`*~~",
        "[**`x`**](https://example.com)",
        "**a **b** c**",
        "[a [b](https://b.c)](https://a.b)",
        "# **Bold** heading",
        "Title\n---\nmore",
        "Title\n===",
        "Two\nlines\n---",
        "Thanks\n-- \nAlex",
        "---\ntitle: front matter\n---",
        "| A | B |\n| --- | --- |\n| 1 | 2 |",
        "a\u{0}b\u{7}c\rd",
        "- \u{7}",
        "```\nkeep\ttabs\u{0}\n```",
        "> ```\n> code in a quote\n> ```",
        "- ```\n  code first in an item\n  ```",
        "> 1. ---\n> 2. # h",
        "- a\n  > - [ ] deep\n  >   ---",
    ];

    #[test]
    fn jira_takes_whatever_markdown_holds() {
        for md in AWKWARD {
            let doc = from_markdown(md).expect("not empty");
            assert_eq!(refusal(&doc), None, "{md:?} → {doc}");
        }
    }

    #[test]
    fn what_jira_was_sent_reads_back_the_same() {
        // Sent, read back from Jira and sent again: the same document, so a sync never
        // changes the description back and forth.
        for md in AWKWARD {
            let doc = from_markdown(md).expect("not empty");
            let again = from_markdown(&to_markdown(&doc)).expect("not empty");
            assert_eq!(again, doc, "{md:?} → {}", to_markdown(&doc));
        }
    }

    #[test]
    fn nested_blocks_keep_their_text() {
        let text = |md: &str| to_markdown(&from_markdown(md).unwrap());
        assert_eq!(text("- item\n\n  ---"), "- item\n  \n  ———");
        assert_eq!(text("- item\n  ---"), "- **item**");
        assert_eq!(text("1. ---"), "1. ———");
        assert_eq!(text("> quote\n>\n> ---"), "> quote\n>\n> ———");
        assert_eq!(text("- # Heading"), "- **Heading**");
        assert_eq!(text("> Title\n> ---"), "> **Title**");
        assert_eq!(text("> > deep"), "> deep");
        assert_eq!(
            text("> - [ ] open\n> - [x] done"),
            "> - \\[ \\] open\n> - \\[x\\] done"
        );
        assert_eq!(text("- [ ] ---"), "- [ ] ---");
        assert_eq!(text("**`code`**"), "`code`");
        assert_eq!(text("- \n  - sub"), "- \n  - sub");
    }

    #[test]
    fn underlined_lines_are_headings() {
        let text = |md: &str| to_markdown(&from_markdown(md).unwrap());
        assert_eq!(text("Title\n---\nmore"), "## Title\n\nmore");
        assert_eq!(text("Title\n==="), "# Title");
        assert_eq!(text("Two\nlines\n--"), "## Two lines");
        assert_eq!(text("Before\n\n---\n\nAfter"), "Before\n\n---\n\nAfter");
        assert_eq!(text("- a\n- - -\n- b"), "- a\n\n---\n\n- b");
    }

    #[test]
    fn builds_the_adf_jira_expects() {
        let doc = from_markdown("Hi **there**").unwrap();
        assert_eq!(
            doc,
            json!({ "type": "doc", "version": 1, "content": [
                { "type": "paragraph", "content": [
                    { "type": "text", "text": "Hi " },
                    { "type": "text", "text": "there", "marks": [{ "type": "strong" }] }
                ]}
            ]})
        );
    }
}
