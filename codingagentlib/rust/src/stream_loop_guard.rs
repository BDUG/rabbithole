//! Bounded repeated-token-cycle detector for incremental model text streams.
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::fmt;

pub const FORMAT: &str = "codingagentlib/stream-loop-guard/v1";
const MAX_TOKENS: usize = 96;
const MAX_TOKEN_CHARS: usize = 256;

#[derive(Debug)]
pub struct StreamLoopDetected(pub Value);

impl fmt::Display for StreamLoopDetected {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "Repeated content loop detected in streamed model response"
        )
    }
}

impl std::error::Error for StreamLoopDetected {}

#[derive(Default)]
pub struct StreamLoopGuard {
    tokens: VecDeque<String>,
    pending: String,
    finding: Option<Value>,
}

impl StreamLoopGuard {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push(&mut self, chunk: &str) -> Option<&Value> {
        if self.finding.is_some() {
            return self.finding.as_ref();
        }
        for ch in chunk.chars() {
            if ch.is_ascii_alphanumeric() || ch == '_' {
                if self.pending.len() < MAX_TOKEN_CHARS {
                    self.pending.push(ch.to_ascii_lowercase());
                }
            } else {
                self.flush();
                if self.finding.is_some() {
                    break;
                }
            }
        }
        self.finding.as_ref()
    }

    pub fn finish(&mut self) -> Option<&Value> {
        self.flush();
        self.finding.as_ref()
    }

    fn flush(&mut self) {
        if self.pending.is_empty() || self.finding.is_some() {
            return;
        }
        self.tokens.push_back(std::mem::take(&mut self.pending));
        if self.tokens.len() > MAX_TOKENS {
            self.tokens.pop_front();
        }
        let tokens: Vec<&str> = self.tokens.iter().map(String::as_str).collect();
        let count = tokens.len();
        for period in 1..=24.min(count / 3) {
            let repetitions = if period <= 2 {
                12
            } else if period == 3 {
                4
            } else {
                3
            };
            if period * repetitions > count {
                continue;
            }
            let pattern = &tokens[count - period..];
            let matches = (1..repetitions).all(|repeat| {
                let start = count - (repeat + 1) * period;
                tokens[start..start + period] == *pattern
            });
            if matches {
                self.finding = Some(json!({
                    "format": FORMAT,
                    "periodTokens": period,
                    "repetitions": repetitions,
                    "pattern": pattern
                }));
                return;
            }
        }
    }
}
