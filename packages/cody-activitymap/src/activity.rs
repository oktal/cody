//! Redacted live-session data shared by the frame protocol and renderer.
use serde::Deserialize;

pub const NODES: [&str; 8] = [
    "You",
    "Model",
    "Files",
    "Shell",
    "Network",
    "Skills",
    "Compaction",
    "Other tools",
];

/// An activity category with a stable numeric ID in collector payloads.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(try_from = "usize")]
#[repr(usize)]
pub enum Node {
    You = 0,
    Model = 1,
    Files = 2,
    Shell = 3,
    Network = 4,
    Skills = 5,
    Compaction = 6,
    OtherTools = 7,
}

impl Node {
    pub const ALL: [Self; 8] = [
        Self::You,
        Self::Model,
        Self::Files,
        Self::Shell,
        Self::Network,
        Self::Skills,
        Self::Compaction,
        Self::OtherTools,
    ];

    pub fn index(self) -> usize {
        self as usize
    }

    pub fn label(self) -> &'static str {
        NODES[self.index()]
    }
}

impl TryFrom<usize> for Node {
    type Error = &'static str;

    fn try_from(id: usize) -> Result<Self, Self::Error> {
        Self::ALL.get(id).copied().ok_or("unknown activity node")
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Running,
    Done,
    Error,
    Blocked,
    Cancelled,
    Unknown,
}

impl Outcome {
    pub fn label(self) -> &'static str {
        match self {
            Self::Running => "RUN",
            Self::Done => "OK",
            Self::Error => "ERR",
            Self::Blocked => "BLOCK",
            Self::Cancelled => "CANCEL",
            Self::Unknown => "UNKNOWN",
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LiveEvent {
    pub id: u64,
    pub node: Node,
    pub label: String,
    pub parent: Option<u64>,
    pub start: f64,
    pub end: Option<f64>,
    pub outcome: Outcome,
    pub duration_ms: Option<f64>,
    pub historical: bool,
}

impl LiveEvent {
    pub fn state(&self) -> Outcome {
        self.outcome
    }

    pub fn duration(&self, now: f64) -> f64 {
        self.duration_ms
            .map_or((self.end.unwrap_or(now) - self.start).max(0.0), |ms| {
                ms / 1000.0
            })
    }

    pub fn actor(&self) -> &'static str {
        if self.parent.is_some() {
            "nested tool"
        } else {
            "session"
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Usage {
    pub input: Option<f64>,
    pub output: Option<f64>,
    pub cache_read: Option<f64>,
    pub cache_write: Option<f64>,
    pub cost: Option<f64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LiveSnapshot {
    pub id: String,
    pub title: String,
    pub model: Option<String>,
    pub thinking: Option<String>,
    pub context_tokens: Option<f64>,
    pub context_window: Option<f64>,
    pub context_percent: Option<f64>,
    pub usage: Usage,
    pub state: String,
    pub now: f64,
    pub counts: [u64; 8],
    pub events: Vec<LiveEvent>,
}

fn clean(s: &str) -> bool {
    s.chars().count() <= 120
        && !s.chars().any(|c| {
            c.is_control()
                || ('\u{202a}'..='\u{202e}').contains(&c)
                || ('\u{2066}'..='\u{2069}').contains(&c)
        })
}

impl LiveSnapshot {
    pub fn valid(&self) -> bool {
        let number = |n: Option<f64>| n.is_none_or(|v| v.is_finite() && v >= 0.0);
        clean(&self.id)
            && clean(&self.title)
            && self.model.as_ref().is_none_or(|s| clean(s))
            && self.thinking.as_ref().is_none_or(|s| clean(s))
            && [
                "IDLE",
                "WORKING",
                "WAITING FOR YOU",
                "COMPACTING",
                "CLOSED",
                "ERROR",
            ]
            .contains(&self.state.as_str())
            && self.now.is_finite()
            && self.now >= 0.0
            && [
                self.context_tokens,
                self.context_window,
                self.context_percent,
                self.usage.input,
                self.usage.output,
                self.usage.cache_read,
                self.usage.cache_write,
                self.usage.cost,
            ]
            .iter()
            .all(|v| number(*v))
            && self.events.len() <= 384
            && self.events.iter().all(|e| {
                clean(&e.label)
                    && number(Some(e.start))
                    && number(e.end)
                    && number(e.duration_ms)
                    && e.start <= self.now
                    && e.end.is_none_or(|end| end >= e.start && end <= self.now)
                    && (e.end.is_none() == (e.outcome == Outcome::Running))
            })
    }

    pub fn running(&self, node: Option<Node>) -> usize {
        self.events
            .iter()
            .filter(|e| e.outcome == Outcome::Running && node.is_none_or(|n| e.node == n))
            .count()
    }
}

#[cfg(test)]
pub fn fixture() -> LiveSnapshot {
    serde_json::from_value(serde_json::json!({
        "id": "test-session", "title": "Test session", "model": null,
        "thinking": null, "contextTokens": null, "contextWindow": null, "contextPercent": null,
        "usage": { "input": null, "output": null, "cacheRead": null, "cacheWrite": null, "cost": null },
        "state": "WORKING", "now": 3.0, "counts": [0,0,1,1,0,0,0,0],
        "events": [
            { "id": 1, "node": 2, "label": "read", "parent": null, "start": 0.0,
              "end": null, "outcome": "running", "durationMs": null, "historical": false },
            { "id": 2, "node": 3, "label": "bash", "parent": 1, "start": 1.0,
              "end": 2.0, "outcome": "error", "durationMs": 73.0, "historical": false }
        ]
    })).unwrap()
}
