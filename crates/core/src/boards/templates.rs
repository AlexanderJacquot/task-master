//! Boards made from a template (ADR 043, W9): the built-in ones (`templates/*.json`, which the
//! desktop's picker reads too) or a board of the user's own, copied with what is on it.

use std::collections::HashMap;

use serde::Deserialize;

use super::commands::{add_elements, check_ref, create_board, live_board};
use super::model::{
    BoardBackground, BoardElement, BoardTemplate, ElementKind, NewBoard, NewBoardElement,
};
use super::query;
use crate::clock::new_id;
use crate::commands::{NewAttachment, create_attachment};
use crate::error::{Error, Result};
use crate::model::Id;
use crate::ops::Batch;

/// A built-in template.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BuiltInTemplate {
    pub key: &'static str,
    pub name: String,
    /// What it is for, in a line.
    pub about: String,
}

/// In the order they are offered.
const BUILT_IN: [(&str, &str); 6] = [
    ("brainstorm", include_str!("templates/brainstorm.json")),
    (
        "retrospective",
        include_str!("templates/retrospective.json"),
    ),
    ("kanban", include_str!("templates/kanban.json")),
    ("mind_map", include_str!("templates/mind_map.json")),
    ("story_map", include_str!("templates/story_map.json")),
    ("week", include_str!("templates/week.json")),
];

#[derive(Deserialize)]
struct File {
    name: String,
    about: String,
    background: BoardBackground,
    /// Their ids are names within the file.
    elements: Vec<NewBoardElement>,
}

fn read(json: &str) -> Result<File> {
    serde_json::from_str(json).map_err(|e| Error::invalid(format!("a template is broken: {e}")))
}

/// The built-in templates.
pub fn built_in_templates() -> Result<Vec<BuiltInTemplate>> {
    BUILT_IN
        .iter()
        .map(|&(key, json)| {
            let File { name, about, .. } = read(json)?;
            Ok(BuiltInTemplate { key, name, about })
        })
        .collect()
}

/// A board with a template's elements, under ids of its own: one batch. A blank title is the
/// template's, an absent background too.
pub(crate) fn create_from_template(
    b: &mut Batch<'_, '_>,
    template: BoardTemplate,
    mut board: NewBoard,
) -> Result<()> {
    let id = crate::commands::client_id(board.id.take())?;
    board.id = Some(id.clone());
    let (name, background, elements, images) = match template {
        BoardTemplate::BuiltIn(key) => {
            let (_, json) = BUILT_IN
                .iter()
                .find(|(k, _)| *k == key)
                .ok_or_else(|| Error::invalid(format!("there is no template named '{key}'")))?;
            let file = read(json)?;
            (file.name, file.background, file.elements, Vec::new())
        }
        BoardTemplate::Board(from) => {
            let from = live_board(b, &from)?;
            let live = query::content(b.tx, &from.id)?.elements;
            let (elements, images) = copied(b, &from.id, &live, &id)?;
            (from.title, from.background, elements, images)
        }
    };
    if board.title.trim().is_empty() {
        board.title = name;
    }
    board.background.get_or_insert(background);
    create_board(b, board)?;
    for image in images {
        create_attachment(b, image)?;
    }
    if elements.is_empty() {
        return Ok(());
    }
    add_elements(b, &id, with_new_ids(elements))
}

/// A board's elements for another board, and the images they need there. What shows something
/// that is gone (a deleted task, a lost image) is copied as an empty sticky in its place, so
/// connectors keep their ends.
fn copied(
    b: &Batch<'_, '_>,
    from: &str,
    live: &[BoardElement],
    to: &str,
) -> Result<(Vec<NewBoardElement>, Vec<NewAttachment>)> {
    let mut images: HashMap<Id, NewAttachment> = HashMap::new();
    let mut out = Vec::with_capacity(live.len());
    for e in live {
        let mut new = NewBoardElement::from(e);
        if let Some(ref_id) = &e.ref_id
            && e.kind.has_ref()
        {
            match check_ref(b, from, e.kind, ref_id) {
                Ok(()) if e.kind == ElementKind::Image => {
                    if !images.contains_key(ref_id) {
                        let a = crate::query::attachment(b.tx, ref_id)?;
                        let copy = NewAttachment {
                            id: Some(new_id()),
                            board_id: Some(to.to_owned()),
                            hash: a.hash,
                            name: a.name,
                            mime: Some(a.mime),
                            size: a.size,
                            task_id: None,
                            meeting_id: None,
                            note_id: None,
                        };
                        images.insert(ref_id.clone(), copy);
                    }
                    new.ref_id = images.get(ref_id).and_then(|a| a.id.clone());
                }
                Ok(()) => {}
                Err(Error::NotFound { .. }) => {
                    new.kind = ElementKind::Sticky;
                    new.ref_id = None;
                    new.style = None;
                    new.stroke_width = None;
                }
                Err(e) => return Err(e),
            }
        }
        out.push(new);
    }
    let mut images: Vec<NewAttachment> = images.into_values().collect();
    images.sort_by(|a, b| a.id.cmp(&b.id));
    Ok((out, images))
}

/// The same elements under new ids, pointing at each other.
fn with_new_ids(mut elements: Vec<NewBoardElement>) -> Vec<NewBoardElement> {
    let ids: HashMap<Id, Id> = elements
        .iter()
        .filter_map(|e| Some((e.id.clone()?, new_id())))
        .collect();
    let renamed = |id: &Id| ids.get(id).unwrap_or(id).clone();
    for e in &mut elements {
        e.id = e.id.as_ref().map(renamed);
        e.frame_id = e.frame_id.as_ref().map(renamed);
        for end in [&mut e.from, &mut e.to].into_iter().flatten() {
            end.id = renamed(&end.id);
        }
    }
    elements
}
