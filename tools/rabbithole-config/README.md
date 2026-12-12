# RabbitHole native configuration wizard

Launch `../../rabbithole-config.sh`; see [operator guide](../../docs/CONFIGRABBITHOLE.md).
The egui frame/theme and embedded brand assets are adapted from
`/development/lbi/tools/targetbuilder`; this tool has no runtime dependency on
that checkout. Font licensing is included under `assets/`.

`src/main.rs` owns transient form/navigation state and a background stdio worker.
`src/theme.rs` holds the TargetBuilder theme. The Python standard-library bridge
`../../scripts/rabbithole_config_backend.py` reuses relay validation/protocols,
private file storage and the optional editor exchange. JSON requests/response
travel only over child stdin/stdout. Saved keys are not returned to the GUI.

Build: `cargo build --locked --manifest-path tools/rabbithole-config/Cargo.toml`.
Backend tests: `PYTHONPATH=scripts python3 -m unittest scripts.test_rabbithole_config_backend`.
