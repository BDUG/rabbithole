# Target brief: saved checkpoints for a browser game

Implement a small, player-facing checkpoint feature in the existing Node.js
browser game. A player should be able to save the current run locally, reload
the page, and resume from that checkpoint. Follow the target repository's
existing game loop, state model, persistence helpers, and UI conventions.

The saved value must contain only the minimum game state needed to resume. Do
not store credentials, remote data, or executable content. Keep gameplay usable
when browser storage is unavailable or contains an invalid checkpoint, and
explain the recovery behavior in the interface.

Before editing, inspect the target repository and retrieve this brief and the
acceptance contract with `rag_search_qdrant`. If the target project has a
conflicting design or lacks the relevant game state, stop and report the gap
instead of inventing a compatible schema.
