use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::Path;

/// The parts of a quest template the story needs. The file is 35 MB, mostly translations.
#[derive(Deserialize)]
pub struct Quest {
    conditions: Option<Conditions>,
    localization: Option<Texts>,
}

#[derive(Deserialize)]
struct Conditions {
    #[serde(rename = "AvailableForFinish")]
    finish: Option<Vec<Condition>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Condition {
    id: String,
    target: Option<Value>,
    visibility_conditions: Option<Vec<Visibility>>,
    is_finisher: Option<bool>,
}

#[derive(Deserialize)]
struct Visibility {
    target: Option<Value>,
}

#[derive(Deserialize)]
struct Texts {
    en: Option<HashMap<String, Value>>,
}

impl Quest {
    fn finish(&self) -> &[Condition] {
        self.conditions.as_ref().and_then(|c| c.finish.as_deref()).unwrap_or_default()
    }

    fn text(&self, id: &str) -> Option<&str> {
        let en = self.localization.as_ref()?.en.as_ref()?;
        en.get(id)?.as_str().map(str::trim).filter(|t| !t.is_empty())
    }
}

impl Condition {
    fn step(&self) -> Option<&str> {
        self.target.as_ref()?.as_str()
    }
}

pub type Quests = HashMap<String, Quest>;

/// The story chapters and the hidden quests that are their steps.
pub fn load(root: &Path) -> Quests {
    let path = root.join("SPT_Data/database/templates/quests.json");
    let mut all: Quests = std::fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let keep: HashSet<String> = crate::escapes::CHAPTERS
        .iter()
        .filter_map(|id| all.get(*id))
        .flat_map(|q| q.finish().iter().filter_map(|c| c.step().map(String::from)))
        .chain(crate::escapes::CHAPTERS.iter().map(|id| id.to_string()))
        .collect();
    all.retain(|id, _| keep.contains(id));
    all
}

/// Progress text of a running chapter, and the objective to do next.
pub fn progress(quests: &Quests, chapter: &str, profile: Option<&Value>) -> Option<(String, String)> {
    let mine: HashMap<&str, &Value> = profile?
        .as_array()?
        .iter()
        .filter_map(|q| Some((q.get("qid")?.as_str()?, q)))
        .collect();
    let status = |id: &str| mine.get(id).and_then(|q| q.get("status")?.as_i64()).unwrap_or(0);
    let completed = |id: &str| -> HashSet<&str> {
        mine.get(id)
            .and_then(|q| q.get("completedConditions")?.as_array())
            .map(|a| a.iter().filter_map(|v| v.as_str()).collect())
            .unwrap_or_default()
    };

    let steps = quests.get(chapter)?.finish();
    if steps.is_empty() {
        return None;
    }
    // the chapter's own list lags behind, so a finished step counts by its status too
    let ticked = completed(chapter);
    let done = steps
        .iter()
        .filter(|c| ticked.contains(c.id.as_str()) || c.step().is_some_and(|s| status(s) == 4))
        .count();
    // a chapter with several endings never needs all of its steps
    let text = if steps.iter().filter(|c| c.is_finisher == Some(true)).count() > 1 {
        format!("{done} step{} done", if done == 1 { "" } else { "s" })
    } else {
        format!("{done} of {}", steps.len())
    };

    let next = steps.iter().filter_map(|c| c.step()).filter(|s| status(s) == 2).find_map(|s| {
        let quest = quests.get(s)?;
        let ticked = completed(s);
        let shown = |c: &Condition| {
            let needs = c.visibility_conditions.as_deref().unwrap_or_default();
            needs
                .iter()
                .all(|v| v.target.as_ref().and_then(|t| t.as_str()).is_some_and(|t| ticked.contains(t)))
        };
        quest
            .finish()
            .iter()
            .filter(|c| !ticked.contains(c.id.as_str()) && shown(c))
            .find_map(|c| quest.text(&c.id))
    });
    Some((text, next.unwrap_or_default().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn quests(finishers: usize) -> Quests {
        let step = |n: usize| json!({ "id": format!("c{n}"), "target": format!("s{n}"), "isFinisher": n > 3 - finishers });
        serde_json::from_value(json!({
            "ch": { "conditions": { "AvailableForFinish": [step(1), step(2), step(3)] } },
            "s1": {},
            "s2": {
                "conditions": { "AvailableForFinish": [
                    { "id": "a" },
                    { "id": "b", "visibilityConditions": [{ "target": "c" }] },
                    { "id": "c", "visibilityConditions": [{ "target": "a" }] },
                ] },
                "localization": { "en": { "a": "First", "b": "Hidden", "c": "Next" } },
            },
        }))
        .unwrap()
    }

    #[test]
    fn counts_finished_steps_and_finds_the_next_objective() {
        // s1 is finished although the chapter hasn't ticked it yet
        let profile = json!([
            { "qid": "ch", "status": 2, "completedConditions": [] },
            { "qid": "s1", "status": 4 },
            { "qid": "s2", "status": 2, "completedConditions": ["a"] },
        ]);
        let run = |finishers| progress(&quests(finishers), "ch", Some(&profile)).unwrap();
        assert_eq!(run(1), ("1 of 3".into(), "Next".into()));
        assert_eq!(run(2).0, "1 step done");
        assert_eq!(progress(&quests(1), "unknown", Some(&profile)), None);
    }
}
