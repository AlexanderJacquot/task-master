//! Member pictures (ADR 047): a hash on the member, written like the rest of a member,
//! kept by the server's reconcile, and counted as in use by the file store.

use std::path::PathBuf;

use taskmaster_core::*;

const ADA: &str = "01a1fe00-0000-7000-8000-00000000ada0";
const BOB: &str = "01a1fe00-0000-7000-8000-00000000b0b0";

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("taskmaster-pictures-{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn team(dir: &TempDir) -> Store {
    let mut store = Store::open_in_memory()
        .unwrap()
        .with_files(dir.0.join("files"));
    store.set_author(Some(ADA.into()));
    for (id, name) in [(ADA, "Ada"), (BOB, "Bob")] {
        add_member(&mut store, id, name);
    }
    store
}

fn add_member(s: &mut Store, id: &str, name: &str) {
    s.execute(Command::CreateMember {
        member: NewMember {
            id: id.into(),
            name: name.into(),
            ..NewMember::default()
        },
    })
    .unwrap();
}

fn set_picture(s: &mut Store, id: &str, picture: Option<&str>) -> Result<Changes> {
    s.execute(Command::UpdateMember {
        id: id.into(),
        changes: vec![MemberChange::Picture(picture.map(str::to_owned))],
    })
}

fn picture_of(s: &Store, id: &str) -> Option<String> {
    s.members()
        .unwrap()
        .into_iter()
        .find(|m| m.id == id)
        .unwrap()
        .picture
}

#[test]
fn a_picture_is_set_removed_and_must_be_a_hash() {
    let dir = TempDir::new();
    let mut s = team(&dir);
    assert_eq!(picture_of(&s, ADA), None);

    let hash = s.files().unwrap().put_bytes(b"RIFF....WEBP").unwrap().hash;
    let changes = set_picture(&mut s, ADA, Some(&hash)).unwrap();
    assert_eq!(changes.members[0].picture.as_deref(), Some(hash.as_str()));
    assert_eq!(picture_of(&s, ADA), Some(hash.clone()));

    let err = set_picture(&mut s, ADA, Some("../../etc/passwd")).unwrap_err();
    assert_eq!(err.kind(), "invalid");
    assert_eq!(picture_of(&s, ADA), Some(hash));

    set_picture(&mut s, ADA, None).unwrap();
    assert_eq!(picture_of(&s, ADA), None);
}

#[test]
fn renaming_a_member_keeps_their_picture() {
    // The server's reconcile writes a renamed user as CreateMember with no picture.
    let dir = TempDir::new();
    let mut s = team(&dir);
    let hash = s.files().unwrap().put_bytes(b"picture").unwrap().hash;
    set_picture(&mut s, BOB, Some(&hash)).unwrap();
    add_member(&mut s, BOB, "Robert");
    let bob = s
        .members()
        .unwrap()
        .into_iter()
        .find(|m| m.id == BOB)
        .unwrap();
    assert_eq!(bob.name, "Robert");
    assert_eq!(bob.picture, Some(hash.clone()));

    // A removed member who comes back has it too.
    s.execute(Command::DeleteMember { id: BOB.into() }).unwrap();
    add_member(&mut s, BOB, "Robert");
    assert_eq!(picture_of(&s, BOB), Some(hash));
}

#[test]
fn a_picture_travels_to_other_replicas() {
    let dir = TempDir::new();
    let mut s = team(&dir);
    let hash = s.files().unwrap().put_bytes(b"picture").unwrap().hash;
    set_picture(&mut s, ADA, Some(&hash)).unwrap();
    let page = s.ops_after(0, 100).unwrap();

    let other_dir = TempDir::new();
    let mut other = Store::open_in_memory()
        .unwrap()
        .with_files(other_dir.0.join("files"));
    other.set_author(Some(BOB.into()));
    other.apply_remote(page.ops, Some(page.last_seq)).unwrap();
    assert_eq!(picture_of(&other, ADA), Some(hash.clone()));
    // Its content is not here yet: sync downloads it, and until then it is not served.
    assert_eq!(other.missing_files().unwrap(), std::slice::from_ref(&hash));
    assert!(other.member_picture_path(&hash).is_err());
    other.files().unwrap().put_bytes(b"picture").unwrap();
    assert!(other.missing_files().unwrap().is_empty());
    assert!(other.member_picture_path(&hash).is_ok());
}

#[test]
fn a_live_members_picture_is_in_use_and_only_it_is_served() {
    let dir = TempDir::new();
    let mut s = team(&dir);
    let files = s.files().unwrap();
    let picture = files.put_bytes(b"picture").unwrap().hash;
    let other = files.put_bytes(b"some other file").unwrap().hash;
    set_picture(&mut s, ADA, Some(&picture)).unwrap();

    assert!(s.file_in_use(&picture).unwrap());
    let report = s.purge_files(std::slice::from_ref(&picture)).unwrap();
    assert_eq!(report.in_use, 1);
    assert!(s.files().unwrap().contains(&picture));
    // A file nobody's picture names is never served as one.
    assert!(s.member_picture_path(&picture).is_ok());
    assert!(s.member_picture_path(&other).is_err());

    // A removed member's picture is no longer in use, and no longer served.
    s.execute(Command::DeleteMember { id: ADA.into() }).unwrap();
    assert!(!s.file_in_use(&picture).unwrap());
    assert!(s.member_picture_path(&picture).is_err());
}

#[test]
fn a_picture_change_is_undone_like_any_edit() {
    let dir = TempDir::new();
    let mut s = team(&dir);
    let hash = s.files().unwrap().put_bytes(b"picture").unwrap().hash;
    set_picture(&mut s, ADA, Some(&hash)).unwrap();
    s.undo().unwrap();
    assert_eq!(picture_of(&s, ADA), None);
}
