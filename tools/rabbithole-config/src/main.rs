mod theme;
use eframe::egui;
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    rc::Rc,
    sync::mpsc::{self, Receiver},
};
use theme::*;

const STEPS: [&str; 5] = [
    "Files & relay",
    "Provider",
    "Model parameters",
    "Connection tests",
    "Save & editor",
];
const TABS: [&str; 8] = [
    "Files & relay",
    "Provider",
    "Model parameters",
    "Connection tests",
    "Save & editor",
    "Relay process",
    "Local Inference",
    "Backup & Restore",
];
const TAB_HELP: [&str; 8] = [
    "Choose files and relay address",
    "Choose provider and credentials",
    "Set output behavior",
    "Validate and test connections",
    "Save changes or apply to VS Code",
    "Start or stop the relay",
    "Run the local model stack",
    "Inspect, create, or restore archives",
];
#[derive(Clone, Copy, PartialEq, Eq)]
enum PathTarget {
    ProviderConfig,
    HostingConfig,
    Archive,
    Workspace,
}
impl PathTarget {
    fn title(self) -> &'static str {
        match self {
            Self::ProviderConfig => "Choose provider configuration file",
            Self::HostingConfig => "Choose model-hosting configuration file",
            Self::Archive => "Choose backup archive",
            Self::Workspace => "Choose workspace folder",
        }
    }
    fn accepts(self, path: &Path) -> bool {
        match self {
            Self::ProviderConfig | Self::HostingConfig => path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("json")),
            Self::Archive => path.extension().is_some_and(|ext| {
                ext.eq_ignore_ascii_case("zip") || ext.eq_ignore_ascii_case("rho")
            }),
            Self::Workspace => path.is_dir(),
        }
    }
}
struct PathPicker {
    target: PathTarget,
    directory: String,
    listing_directory: String,
    entries: Rc<Vec<(PathBuf, bool)>>,
    filename: String,
    error: String,
    select_button_rect: egui::Rect,
    first_folder_rect: Option<egui::Rect>,
}
enum PickerAction {
    Select(PathBuf),
    Cancel,
}
fn picker_entries(directory: &Path, target: PathTarget) -> Result<Vec<(PathBuf, bool)>, String> {
    let mut entries = Vec::new();
    for entry in
        fs::read_dir(directory).map_err(|error| format!("Cannot open this folder: {error}"))?
    {
        let entry = entry.map_err(|error| format!("Cannot read a folder entry: {error}"))?;
        let path = entry.path();
        let is_dir = entry
            .file_type()
            .map_err(|error| format!("Cannot inspect a folder entry: {error}"))?
            .is_dir()
            || path.is_dir();
        if is_dir || (target != PathTarget::Workspace && target.accepts(&path)) {
            entries.push((path, is_dir));
        }
    }
    entries.sort_by_key(|(path, is_dir)| {
        (
            !*is_dir,
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_lowercase(),
        )
    });
    Ok(entries)
}
fn picker_selection(
    target: PathTarget,
    directory: &Path,
    filename: &str,
) -> Result<PathBuf, String> {
    if target == PathTarget::Workspace {
        return if directory.is_dir() {
            Ok(directory.to_path_buf())
        } else {
            Err("Choose an existing folder.".into())
        };
    }
    let filename = Path::new(filename);
    if filename.components().count() != 1 {
        return Err("Enter a file name without a folder path.".into());
    }
    let candidate = directory.join(filename);
    if target.accepts(&candidate) {
        Ok(candidate)
    } else {
        Err(match target {
            PathTarget::ProviderConfig | PathTarget::HostingConfig => "Choose a .json file name.",
            PathTarget::Archive => "Choose a .zip or .rho file name.",
            PathTarget::Workspace => "Choose an existing folder.",
        }
        .into())
    }
}
fn profile_paths_match(
    config: &str,
    hosting: &str,
    loaded_config: &str,
    loaded_hosting: &str,
) -> bool {
    config == loaded_config && hosting == loaded_hosting
}
fn can_start_managed_relay(has_unsaved_changes: bool, status: &str) -> bool {
    !has_unsaved_changes && !matches!(status, "running" | "starting")
}
fn show_path_picker(ctx: &egui::Context, picker: &mut PathPicker) -> Option<PickerAction> {
    let target = picker.target;
    let directory = PathBuf::from(&picker.directory);
    if picker.listing_directory != picker.directory {
        picker.entries = match picker_entries(&directory, target) {
            Ok(entries) => Rc::new(entries),
            Err(error) => {
                picker.error = error;
                Rc::new(Vec::new())
            }
        };
        picker.listing_directory.clone_from(&picker.directory);
    }
    let entries = Rc::clone(&picker.entries);
    let mut navigate_to: Option<PathBuf> = None;
    let mut action = None;
    egui::Modal::new(egui::Id::new("path-picker")).show(ctx, |ui| {
        ui.set_min_width(540.0);
        ui.heading(target.title());
        ui.horizontal(|ui| {
            if ui.button("Up").clicked() {
                navigate_to = directory.parent().map(Path::to_path_buf);
            }
            if ui
                .add(egui::TextEdit::singleline(&mut picker.directory).desired_width(360.0))
                .changed()
            {
                picker.error.clear();
            }
            if ui.button("Open folder").clicked() {
                let typed = PathBuf::from(&picker.directory);
                if typed.is_dir() {
                    navigate_to = Some(typed);
                } else {
                    picker.error = "That folder does not exist or cannot be opened.".into();
                }
            }
        });
        if target != PathTarget::Workspace {
            ui.label(match target {
                PathTarget::ProviderConfig | PathTarget::HostingConfig => {
                    "Choose an existing JSON file or enter a new .json file name."
                }
                PathTarget::Archive => "Choose an archive or enter a new .zip or .rho file name.",
                PathTarget::Workspace => "",
            });
        }
        egui::ScrollArea::vertical()
            .max_height(300.0)
            .show(ui, |ui| {
                picker.first_folder_rect = None;
                for (path, is_dir) in entries.iter().take(250) {
                    let name = path.file_name().unwrap_or_default().to_string_lossy();
                    if *is_dir {
                        let response = ui.button(format!("Open folder: {name}/"));
                        if picker.first_folder_rect.is_none() {
                            picker.first_folder_rect = Some(response.rect);
                        }
                        if response.clicked() {
                            navigate_to = Some(path.clone());
                        }
                    } else if ui
                        .selectable_label(picker.filename == name, format!("{name}"))
                        .clicked()
                    {
                        picker.filename = name.to_string();
                    }
                }
                if entries.len() > 250 {
                    ui.weak("Showing the first 250 entries in this folder.");
                }
                if entries.is_empty() && picker.error.is_empty() {
                    ui.weak("No matching files or folders are available here.");
                }
            });
        if target == PathTarget::Workspace {
            ui.label(format!("Selected folder: {}", directory.display()));
        } else {
            ui.label("File name");
            if ui.text_edit_singleline(&mut picker.filename).changed() {
                picker.error.clear();
            }
        }
        if !picker.error.is_empty() {
            ui.colored_label(egui::Color32::from_rgb(170, 48, 54), &picker.error);
        }
        ui.horizontal(|ui| {
            if ui.button("Cancel").clicked() {
                action = Some(PickerAction::Cancel);
            }
            let response = ui.button(if target == PathTarget::Workspace {
                "Use this folder"
            } else {
                "Select file"
            });
            picker.select_button_rect = response.rect;
            if response.clicked() {
                if target == PathTarget::Workspace {
                    match picker_selection(target, &directory, "") {
                        Ok(path) => action = Some(PickerAction::Select(path)),
                        Err(error) => picker.error = error,
                    }
                } else {
                    match picker_selection(target, &directory, &picker.filename) {
                        Ok(path) => action = Some(PickerAction::Select(path)),
                        Err(error) => picker.error = error,
                    }
                }
            }
        });
    });
    if let Some(path) = navigate_to {
        picker.directory = path.display().to_string();
        picker.error.clear();
    }
    action
}
struct App {
    tab: usize,
    config: String,
    hosting: String,
    loaded_config_path: String,
    loaded_hosting_path: String,
    origin: String,
    profiles: Vec<Value>,
    selected: usize,
    key: String,
    keep_key: bool,
    clear_routes: bool,
    routes_configured: bool,
    code: String,
    editor_profile: String,
    editor_user: String,
    validation_snapshot: Value,
    validation_result: String,
    validation_error_snapshot: Value,
    validation_error: String,
    context_tokens: u32,
    threads: u32,
    request_timeout: u32,
    startup_timeout: u32,
    model_port: u32,
    archive_path: String,
    archive_action: String,
    archive_editor: bool,
    archive_workspace: String,
    archive_browser_origin: String,
    archive_browser_open: bool,
    archive_confirm_overwrite: bool,
    archive_output: String,
    archive_last_dry_run: bool,
    archive_plan_key: String,
    picker: Option<PathPicker>,
    saved_snapshot: Value,
    provider_test_snapshot: Value,
    provider_test_result: String,
    provider_test_error_snapshot: Value,
    provider_test_error: String,
    relay_test_snapshot: Value,
    relay_test_result: String,
    relay_test_error_snapshot: Value,
    relay_test_error: String,
    confirm_discard: bool,
    last_operation: String,
    service_status: [String; 2],
    service_pid: [String; 2],
    service_log: [String; 2],
    status: String,
    busy: Option<Receiver<Value>>,
    logo: egui::TextureHandle,
}
fn field(ui: &mut egui::Ui, label: &str, value: &mut String) {
    ui.label(label);
    ui.add(egui::TextEdit::singleline(value).desired_width(f32::INFINITY));
    ui.add_space(8.0);
}
fn path_field(ui: &mut egui::Ui, label: &str, value: &mut String) -> bool {
    ui.label(label);
    let mut browse = false;
    ui.horizontal(|ui| {
        let width = (ui.available_width() - 96.0).max(120.0);
        ui.add(egui::TextEdit::singleline(value).desired_width(width));
        browse = ui.button("Browse…").clicked();
    });
    ui.add_space(8.0);
    browse
}
fn navigation_item(
    ui: &mut egui::Ui,
    current: &mut usize,
    index: usize,
    label: &str,
    help: &str,
    _profiles_loaded: bool,
) {
    let text = if index < STEPS.len() {
        format!("{}  {label}", index + 1)
    } else {
        label.to_owned()
    };
    let response = ui.add(
        egui::Button::new(egui::RichText::new(text).color(if *current == index {
            WHITE
        } else {
            GRAPHITE
        }))
        .selected(*current == index)
        .min_size(egui::vec2(ui.available_width(), 30.0)),
    );
    let response = response.on_hover_text(help);
    if response.clicked() {
        *current = index;
    }
}
impl App {
    fn profiles_ready(&self) -> bool {
        !self.profiles.is_empty()
            && profile_paths_match(
                &self.config,
                &self.hosting,
                &self.loaded_config_path,
                &self.loaded_hosting_path,
            )
    }

    fn open_picker(&mut self, target: PathTarget, value: &str) {
        let default_name = match target {
            PathTarget::ProviderConfig => "providers.json",
            PathTarget::HostingConfig => "model-hosting.json",
            PathTarget::Archive => "rabbithole-backup.zip",
            PathTarget::Workspace => "",
        };
        let entered = if value.trim().is_empty() {
            default_name
        } else {
            value
        };
        let current = PathBuf::from(entered);
        let current = if current.is_absolute() {
            current
        } else {
            std::env::current_dir().unwrap_or_default().join(current)
        };
        let directory = if target == PathTarget::Workspace && current.is_dir() {
            current.clone()
        } else {
            current.parent().unwrap_or(Path::new("/")).to_path_buf()
        };
        let filename = if target == PathTarget::Workspace {
            String::new()
        } else {
            current
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_default()
        };
        self.picker = Some(PathPicker {
            target,
            directory: directory.display().to_string(),
            listing_directory: String::new(),
            entries: Rc::new(Vec::new()),
            filename,
            error: String::new(),
            select_button_rect: egui::Rect::NOTHING,
            first_folder_rect: None,
        });
    }

    fn add_profile(&mut self, provider: &str) {
        let (name, protocol, endpoint, model) = match provider {
            "openai" => (
                "OpenAI",
                "openai",
                "https://api.openai.com/v1/chat/completions",
                "gpt-4o-mini",
            ),
            "gemini" => (
                "Google Gemini",
                "gemini",
                "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                "gemini-2.5-flash",
            ),
            "litellm" => (
                "LiteLLM",
                "openai",
                "http://localhost:4000/v1/chat/completions",
                "gpt-4o-mini",
            ),
            "edenai" => (
                "Eden AI",
                "openai",
                "https://api.edenai.run/v3/llm/chat/completions",
                "openai/gpt-4o-mini",
            ),
            "openrouter" => (
                "OpenRouter",
                "openai",
                "https://openrouter.ai/api/v1/chat/completions",
                "openai/gpt-4o-mini",
            ),
            _ => return,
        };
        if self.profiles.len() >= 30 {
            return;
        }
        let base = provider.to_owned();
        let mut id = base.clone();
        let mut suffix = 2;
        while self.profiles.iter().any(|profile| profile["id"] == id) {
            id = format!("{base}-{suffix}");
            suffix += 1;
        }
        self.profiles.push(json!({
            "id": id, "provider": provider, "name": name, "protocol": protocol,
            "endpoint": endpoint, "model": model, "apiKey": "", "hasKey": false,
            "upstreamProvider": "openai", "maxTokens": 4096,
            "tokenLimitEnabled": true, "temperature": 0.2, "inputModalities": ["text"]
        }));
        self.selected = self.profiles.len() - 1;
        self.keep_key = false;
        self.key.clear();
    }
    fn configuration_snapshot(&self) -> Value {
        let request = self.request("snapshot");
        json!({
            "config": request["config"],
            "hosting": request["hosting"],
            "origin": request["origin"],
            "profiles": request["profiles"],
            "activeProfile": request["profile"]["id"],
            "keepKey": request["keepKey"],
            "clearRoutes": request["clearRoutes"]
        })
    }
    fn current_relay_test_snapshot(&self) -> Value {
        json!({"config": self.config, "hosting": self.hosting, "origin": self.origin})
    }
    fn load_profiles(&mut self, ctx: &egui::Context) {
        if !self.saved_snapshot.is_null() && self.configuration_snapshot() != self.saved_snapshot {
            self.confirm_discard = true;
        } else {
            self.run("load", None, ctx);
        }
    }
    fn current_archive_plan_key(&self) -> String {
        format!(
            "{}|{}|{}|{}|{}",
            self.archive_path,
            self.archive_editor,
            self.archive_browser_origin.trim(),
            self.archive_browser_open,
            self.archive_workspace
        )
    }
    fn new(cc: &eframe::CreationContext<'_>) -> Self {
        configure_ui(&cc.egui_ctx);
        let logo = cc.egui_ctx.load_texture(
            "TLAL OS",
            egui::ColorImage::from_rgba_unmultiplied(
                [256, 256],
                include_bytes!("../assets/logo.rgba"),
            ),
            egui::TextureOptions::LINEAR,
        );
        let mut app = Self {
            tab: 0,
            config: String::new(),
            hosting: String::new(),
            loaded_config_path: String::new(),
            loaded_hosting_path: String::new(),
            origin: "http://127.0.0.1:8000".into(),
            profiles: vec![],
            selected: 0,
            key: String::new(),
            keep_key: false,
            clear_routes: false,
            routes_configured: false,
            code: "code".into(),
            editor_profile: String::new(),
            editor_user: String::new(),
            validation_snapshot: Value::Null,
            validation_result: String::new(),
            validation_error_snapshot: Value::Null,
            validation_error: String::new(),
            context_tokens: 256,
            threads: 4,
            request_timeout: 120,
            startup_timeout: 1800,
            model_port: 0,
            archive_path: String::new(),
            archive_action: "inspect".into(),
            archive_editor: false,
            archive_workspace: std::env::current_dir()
                .unwrap_or_default()
                .display()
                .to_string(),
            archive_browser_origin: String::new(),
            archive_browser_open: false,
            archive_confirm_overwrite: false,
            archive_output: String::new(),
            archive_last_dry_run: false,
            archive_plan_key: String::new(),
            picker: None,
            saved_snapshot: Value::Null,
            provider_test_snapshot: Value::Null,
            provider_test_result: String::new(),
            provider_test_error_snapshot: Value::Null,
            provider_test_error: String::new(),
            relay_test_snapshot: Value::Null,
            relay_test_result: String::new(),
            relay_test_error_snapshot: Value::Null,
            relay_test_error: String::new(),
            confirm_discard: false,
            last_operation: String::new(),
            service_status: ["Unknown".into(), "Unknown".into()],
            service_pid: [String::new(), String::new()],
            service_log: [String::new(), String::new()],
            status: "Loading saved configuration…".into(),
            busy: None,
            logo,
        };
        app.run("load", None, &cc.egui_ctx);
        app
    }
    fn request(&self, action: &str) -> Value {
        let mut profile = self
            .profiles
            .get(self.selected)
            .cloned()
            .unwrap_or(Value::Null);
        if profile.is_object() {
            profile["apiKey"] = json!(self.key);
            profile.as_object_mut().unwrap().remove("hasKey");
        }
        let profiles: Vec<Value> = self
            .profiles
            .iter()
            .enumerate()
            .map(|(index, item)| {
                let mut item = item.clone();
                if let Some(object) = item.as_object_mut() {
                    object.remove("hasKey");
                    if index == self.selected {
                        if self.keep_key {
                            object.remove("apiKey");
                        } else {
                            object.insert("apiKey".into(), json!(self.key));
                        }
                    }
                }
                item
            })
            .collect();
        json!({"action": action, "config": self.config, "hosting": self.hosting, "origin": self.origin,
            "profile": profile, "keepKey": self.keep_key, "clearRoutes": self.clear_routes,
            "profiles": profiles,
            "code": self.code, "editorProfile": self.editor_profile, "editorUser": self.editor_user,
            "contextTokens":self.context_tokens, "inferenceOutputTokens":self.profiles.get(self.selected).and_then(|p|p["maxTokens"].as_u64()).unwrap_or(64).min((self.context_tokens-1) as u64),
            "threads":self.threads, "requestTimeout":self.request_timeout, "startupTimeout":self.startup_timeout,
            "modelPort":self.model_port, "workspace":std::env::current_dir().unwrap_or_default()})
    }
    fn run(&mut self, action: &str, service: Option<&str>, ctx: &egui::Context) {
        match action {
            "validate" => {
                self.validation_result.clear();
                self.validation_error.clear();
                self.validation_error_snapshot = Value::Null;
            }
            "test-provider" => {
                self.provider_test_result.clear();
                self.provider_test_error.clear();
                self.provider_test_error_snapshot = Value::Null;
            }
            "test-relay" => {
                self.relay_test_result.clear();
                self.relay_test_error.clear();
                self.relay_test_error_snapshot = Value::Null;
            }
            _ => {}
        }
        let mut request = self.request(action);
        if action == "archive" {
            if self.archive_action == "restore" {
                if service == Some("dry-run") {
                    self.archive_last_dry_run = false;
                    self.archive_confirm_overwrite = false;
                    self.archive_plan_key = self.current_archive_plan_key();
                } else if service.is_none() {
                    let current = self.current_archive_plan_key();
                    if current != self.archive_plan_key {
                        self.archive_last_dry_run = false;
                        self.archive_confirm_overwrite = false;
                    }
                }
            }
            request["archiveAction"] = json!(self.archive_action);
            request["archivePath"] = json!(self.archive_path);
            request["workspace"] = json!(self.archive_workspace);
            request["includeEditor"] = json!(self.archive_editor);
            request["browserOrigins"] = json!(if self.archive_browser_origin.trim().is_empty() {
                Vec::<String>::new()
            } else {
                vec![self.archive_browser_origin.trim().to_owned()]
            });
            request["browserOpen"] = json!(self.archive_browser_open);
            request["confirmOverwrite"] = json!(self.archive_confirm_overwrite);
            request["dryRun"] =
                json!(self.archive_action == "restore" && service == Some("dry-run"));
        }
        if let Some(service) = service {
            request["service"] = json!(service);
        }
        self.last_operation = match action {
            "archive" if self.archive_action == "collect" => "Creating backup…".into(),
            "archive" if self.archive_action == "inspect" => "Inspecting archive…".into(),
            "archive" => if service == Some("dry-run") {
                "Checking restore plan…"
            } else {
                "Restoring configuration…"
            }
            .into(),
            "test-provider" => "Testing provider connection…".into(),
            "test-relay" => "Testing running relay…".into(),
            "validate" => "Validating form…".into(),
            "save" => "Saving relay configuration…".into(),
            "apply-editor" => "Applying VS Code settings…".into(),
            "start" => "Starting service…".into(),
            "stop" => "Stopping service…".into(),
            "status" => "Checking service status…".into(),
            "load" => "Loading configuration…".into(),
            _ => "Working…".into(),
        };
        let root = std::env::var("RABBITHOLE_CONFIG_ROOT")
            .unwrap_or_else(|_| format!("{}/../..", env!("CARGO_MANIFEST_DIR")));
        let (tx, rx) = mpsc::channel();
        let ctx = ctx.clone();
        self.status = format!("Running {action}…");
        self.busy = Some(rx);
        std::thread::spawn(move || {
            let result = (|| -> Result<Value, Box<dyn std::error::Error>> {
                let mut child = Command::new(std::env::var("PYTHON").unwrap_or("python3".into()))
                    .arg(format!("{root}/scripts/rabbithole_config_backend.py"))
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .spawn()?;
                child
                    .stdin
                    .take()
                    .ok_or("Missing bridge stdin")?
                    .write_all(serde_json::to_string(&request)?.as_bytes())?;
                let output = child.wait_with_output()?;
                Ok(serde_json::from_slice(&output.stdout)?)
            })();
            let _ = tx.send(result.unwrap_or_else(|_| json!({"ok":false,"message":"Configuration bridge failed. Check Python 3 and the repository installation."})));
            ctx.request_repaint();
        });
    }
}
impl eframe::App for App {
    fn update(&mut self, ctx: &egui::Context, _: &mut eframe::Frame) {
        if let Some(reply) = self.busy.as_ref().and_then(|rx| rx.try_recv().ok()) {
            self.busy = None;
            if let Some(service) = reply["service"].as_str().or_else(|| reply["kind"].as_str()) {
                let i = usize::from(service == "local");
                self.service_status[i] = reply["status"].as_str().unwrap_or("unknown").into();
                self.service_pid[i] = reply["pid"]
                    .as_u64()
                    .map(|p| p.to_string())
                    .unwrap_or_default();
                self.service_log[i] = reply["log"].as_str().unwrap_or_default().into();
            }
            if let Some(output) = reply["output"].as_str() {
                self.archive_output = output.to_owned();
            }
            if reply["archiveAction"] == "restore" && reply["dryRun"] == true {
                self.archive_last_dry_run = true;
                self.archive_confirm_overwrite = false;
            }
            if reply["ok"] == false {
                if reply["action"] == "validate" {
                    self.validation_snapshot = Value::Null;
                    self.validation_error = reply["message"]
                        .as_str()
                        .unwrap_or("Configuration validation failed.")
                        .into();
                    self.validation_error_snapshot = self.configuration_snapshot();
                } else if reply["action"] == "test-provider" {
                    self.provider_test_snapshot = Value::Null;
                    self.provider_test_result.clear();
                    self.provider_test_error = reply["message"]
                        .as_str()
                        .unwrap_or("Provider test failed.")
                        .into();
                    self.provider_test_error_snapshot = self.configuration_snapshot();
                } else if reply["action"] == "test-relay" {
                    self.relay_test_result.clear();
                    self.relay_test_error = reply["message"]
                        .as_str()
                        .unwrap_or("Relay test failed.")
                        .into();
                    self.relay_test_error_snapshot = self.current_relay_test_snapshot();
                }
                self.status = format!(
                    "Failed: {}",
                    reply["message"].as_str().unwrap_or("operation failed")
                );
                self.last_operation.clear();
                return;
            }
            if let Some(profiles) = reply["profiles"].as_array() {
                self.profiles = profiles.clone();
                self.selected = self
                    .profiles
                    .iter()
                    .position(|p| p["id"] == reply["active"])
                    .unwrap_or(0);
                self.keep_key = self.profiles[self.selected]["hasKey"]
                    .as_bool()
                    .unwrap_or(false);
                self.key.clear();
                self.config = reply["config"].as_str().unwrap_or_default().into();
                self.hosting = reply["hosting"].as_str().unwrap_or_default().into();
                self.loaded_config_path = self.config.clone();
                self.loaded_hosting_path = self.hosting.clone();
                self.routes_configured = reply["routesConfigured"] == true;
                self.clear_routes = false;
                self.saved_snapshot = self.configuration_snapshot();
                self.provider_test_snapshot = Value::Null;
                self.provider_test_result.clear();
                self.provider_test_error_snapshot = Value::Null;
                self.provider_test_error.clear();
                self.validation_snapshot = Value::Null;
                self.validation_result.clear();
                self.validation_error_snapshot = Value::Null;
                self.validation_error.clear();
                self.relay_test_snapshot = Value::Null;
                self.relay_test_result.clear();
                self.relay_test_error_snapshot = Value::Null;
                self.relay_test_error.clear();
            }
            if reply["configurationSaved"] == true {
                self.saved_snapshot = self.configuration_snapshot();
                self.routes_configured = reply["routesConfigured"] == true;
            }
            if reply["action"] == "test-provider" {
                self.provider_test_snapshot = self.configuration_snapshot();
                self.provider_test_result =
                    reply["message"].as_str().unwrap_or_default().to_owned();
                self.provider_test_error_snapshot = Value::Null;
                self.provider_test_error.clear();
            }
            if reply["action"] == "validate" {
                self.validation_snapshot = self.configuration_snapshot();
                self.validation_result = reply["message"].as_str().unwrap_or_default().to_owned();
                self.validation_error_snapshot = Value::Null;
                self.validation_error.clear();
            }
            if reply["action"] == "test-relay" {
                self.relay_test_snapshot = self.current_relay_test_snapshot();
                self.relay_test_result = reply["message"].as_str().unwrap_or_default().to_owned();
                self.relay_test_error_snapshot = Value::Null;
                self.relay_test_error.clear();
            }
            self.status = reply["message"]
                .as_str()
                .unwrap_or("Loaded saved profiles. Changes stay in memory until Save.")
                .into();
            self.last_operation.clear();
            if reply["ok"] == false {
                self.status = format!("Failed: {}", self.status);
            }
        }
        if self.archive_last_dry_run && self.current_archive_plan_key() != self.archive_plan_key {
            self.archive_last_dry_run = false;
            self.archive_confirm_overwrite = false;
        }
        egui::TopBottomPanel::top("header")
            .frame(
                egui::Frame::new()
                    .fill(WHITE)
                    .inner_margin(egui::Margin::symmetric(24, 16)),
            )
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    ui.heading("RabbitHole Configuration");
                    ui.colored_label(BLUE, "Standalone");
                });
                ui.weak("Configure step by step · Test connections · Apply when ready");
            });
        let has_unsaved_relay_changes =
            !self.saved_snapshot.is_null() && self.configuration_snapshot() != self.saved_snapshot;
        egui::TopBottomPanel::bottom("status")
            .frame(egui::Frame::new().fill(WHITE).inner_margin(16.0))
            .show(ctx, |ui| {
                if self.busy.is_some() {
                    ui.spinner();
                    ui.label(if self.last_operation.is_empty() {
                        "Working…"
                    } else {
                        &self.last_operation
                    });
                } else {
                    ui.horizontal_wrapped(|ui| {
                        ui.label(&self.status);
                        if has_unsaved_relay_changes {
                            ui.colored_label(
                                egui::Color32::from_rgb(170, 92, 22),
                                "Unsaved relay changes · validate, then save",
                            );
                        }
                    });
                }
            });
        egui::SidePanel::left("navigation")
            .exact_width(216.0)
            .resizable(false)
            .frame(
                egui::Frame::new()
                    .fill(WHITE)
                    .inner_margin(egui::Margin::symmetric(12, 12)),
            )
            .show(ctx, |ui| {
                ui.image((self.logo.id(), egui::vec2(68.0, 68.0)));
                ui.add_space(6.0);
                ui.weak("Configure RabbitHole");
                egui::ScrollArea::vertical().show(ui, |ui| {
                    ui.weak("SETUP");
                    for i in 0..STEPS.len() {
                        navigation_item(
                            ui,
                            &mut self.tab,
                            i,
                            TABS[i],
                            TAB_HELP[i],
                            !self.profiles.is_empty(),
                        );
                    }
                    ui.add_space(8.0);
                    ui.separator();
                    ui.add_space(6.0);
                    ui.weak("TOOLS");
                    for i in STEPS.len()..TABS.len() {
                        navigation_item(
                            ui,
                            &mut self.tab,
                            i,
                            TABS[i],
                            TAB_HELP[i],
                            !self.profiles.is_empty(),
                        );
                    }
                });
            });
        egui::CentralPanel::default().frame(egui::Frame::new().fill(BACKGROUND).inner_margin(28.0)).show(ctx, |ui| {
            egui::ScrollArea::vertical().show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.heading(TABS[self.tab]);
                    if self.tab < STEPS.len() {
                        ui.weak(format!("Step {} of {}", self.tab + 1, STEPS.len()));
                    } else {
                        ui.colored_label(BLUE, "Optional tool");
                    }
                });
                ui.weak(TAB_HELP[self.tab]);
                ui.add_space(16.0);
                ui.add_enabled_ui(self.busy.is_none(), |ui| {
                    match self.tab {
                        0 => {
                            ui.label("Choose where relay settings live and which local relay address to test. Missing provider files load as built-in presets and are not written until Save.");
                            if path_field(ui, "Provider configuration file", &mut self.config) {
                                self.open_picker(PathTarget::ProviderConfig, &self.config.clone());
                            }
                            if path_field(ui, "Model hosting configuration file", &mut self.hosting) {
                                self.open_picker(PathTarget::HostingConfig, &self.hosting.clone());
                            }
                            field(ui,"Relay origin (loopback HTTP)", &mut self.origin);
                            if !self.profiles.is_empty() && !self.profiles_ready() {
                                ui.colored_label(
                                    egui::Color32::from_rgb(170, 92, 22),
                                    "File paths changed. Load profiles from the selected files before testing or saving.",
                                );
                            }
                            if ui.button("Load profiles or built-in presets").clicked() { self.load_profiles(ctx); }
                            ui.weak("Loading discards unsaved form values. Custom files use the existing configuration archive flags.");
                        }
                        1 if !self.profiles_ready() => {
                            ui.label(if self.profiles.is_empty() {
                                "Load the provider configuration file before editing a profile."
                            } else {
                                "The selected file paths changed. Reload profiles before editing them."
                            });
                            if ui.button("Load profiles from selected files").clicked() {
                                self.load_profiles(ctx);
                            }
                        }
                        1 => {
                            ui.label(format!("{} of 30 provider profiles", self.profiles.len()));
                            let mut add_provider = "";
                            ui.add_enabled_ui(self.profiles.len() < 30, |ui| {
                                egui::ComboBox::from_label("Add provider profile")
                                    .selected_text("Choose a provider preset…")
                                    .show_ui(ui, |ui| {
                                        for (id, name) in [("openai", "OpenAI"), ("gemini", "Google Gemini"), ("litellm", "LiteLLM / local"), ("edenai", "Eden AI"), ("openrouter", "OpenRouter")] {
                                            if ui.selectable_label(false, name).clicked() { add_provider = id; }
                                        }
                                    });
                            });
                            if !add_provider.is_empty() {
                                self.add_profile(add_provider);
                            }
                            let before = self.selected;
                            let selected_profile = &self.profiles[self.selected];
                            let selected_label = format!("{} · {} · {}", selected_profile["name"].as_str().unwrap_or("Provider"), selected_profile["provider"].as_str().unwrap_or("custom"), selected_profile["model"].as_str().unwrap_or("model"));
                            egui::ComboBox::from_label("Provider profile").selected_text(selected_label).show_ui(ui, |ui| {
                                for (i,p) in self.profiles.iter().enumerate() {
                                    let label = format!("{} · {} · {}", p["name"].as_str().unwrap_or("Provider"), p["provider"].as_str().unwrap_or("custom"), p["model"].as_str().unwrap_or("model"));
                                    ui.selectable_value(&mut self.selected,i,label);
                                }
                            });
                            if before != self.selected {
                                self.key = self.profiles[self.selected]["apiKey"].as_str().unwrap_or_default().to_owned();
                                self.keep_key = self.key.is_empty() && self.profiles[self.selected]["hasKey"].as_bool().unwrap_or(false);
                            }
                            let p = &mut self.profiles[self.selected];
                            let mut name = p["name"].as_str().unwrap_or_default().to_owned();
                            field(ui, "Profile name", &mut name);
                            p["name"] = json!(name);
                            let mut endpoint = p["endpoint"].as_str().unwrap_or_default().to_owned();
                            let old = endpoint.clone();
                            ui.label("Full provider chat endpoint").on_hover_text("Use the complete chat endpoint URL required by this provider, including its API path.");
                            ui.add(egui::TextEdit::singleline(&mut endpoint).desired_width(f32::INFINITY));
                            ui.add_space(8.0);
                            if endpoint != old { self.keep_key=false; self.key.clear(); }
                            p["endpoint"] = json!(endpoint);
                            let mut model = p["model"].as_str().unwrap_or_default().to_owned();
                            field(ui,"Model ID", &mut model); p["model"] = json!(model);
                            let has_saved_key = p["hasKey"] == true;
                            if has_saved_key {
                                let before_keep = self.keep_key;
                                ui.checkbox(&mut self.keep_key,"Reuse saved API key for this destination");
                                if self.keep_key != before_keep && self.keep_key {
                                    self.key.clear();
                                    p.as_object_mut().unwrap().remove("apiKey");
                                }
                                if self.keep_key {
                                    ui.weak("The saved key is hidden and will be used for this destination.");
                                }
                            }
                            if !self.keep_key {
                                ui.label(if has_saved_key { "New API key (leave empty only for keyless providers)" } else { "API key (optional for LiteLLM / local OpenAI-compatible)" });
                                ui.add(egui::TextEdit::singleline(&mut self.key).password(true).desired_width(f32::INFINITY));
                                ui.add_space(8.0);
                                p["apiKey"] = json!(self.key);
                            }
                            let mut modalities = p["inputModalities"].as_array().cloned().unwrap_or_else(|| vec![json!("text")]);
                            ui.label("Input types advertised by this profile");
                            for (id, label) in [("image", "Images"), ("audio", "Audio"), ("video", "Video"), ("file", "Files")] {
                                let mut enabled = modalities.iter().any(|item| item == id);
                                if ui.checkbox(&mut enabled, label).changed() {
                                    modalities.retain(|item| item != id);
                                    if enabled { modalities.push(json!(id)); }
                                }
                            }
                            if !modalities.iter().any(|item| item == "text") { modalities.push(json!("text")); }
                            p["inputModalities"] = json!(modalities);
                            ui.add_enabled_ui(self.profiles.len() > 1, |ui| {
                                if ui.button("Remove this profile").clicked() {
                                    self.profiles.remove(self.selected);
                                    self.selected = self.selected.min(self.profiles.len() - 1);
                                    self.keep_key = self.profiles[self.selected]["hasKey"].as_bool().unwrap_or(false);
                                    self.key.clear();
                                }
                            });
                        }
                        2 if !self.profiles_ready() => {
                            ui.label(if self.profiles.is_empty() {
                                "Load provider profiles in step 1 to edit model parameters."
                            } else {
                                "The selected file paths changed. Reload profiles before editing them."
                            });
                            if ui.button("Load profiles from selected files").clicked() {
                                self.load_profiles(ctx);
                            }
                        }
                        2 => {
                            let p = &mut self.profiles[self.selected];
                            ui.label("These values apply to the selected provider profile.");
                            let mut tokens = p["maxTokens"].as_u64().unwrap_or(4096) as u32;
                            let mut temperature = p["temperature"].as_f64().unwrap_or(0.2);
                            let mut limit = p["tokenLimitEnabled"].as_bool().unwrap_or(true);
                            ui.checkbox(&mut limit,"Send output token limit");
                            ui.horizontal(|ui| { ui.label("Maximum output tokens"); ui.add(egui::DragValue::new(&mut tokens).range(1..=32768)); });
                            ui.horizontal(|ui| { ui.label("Temperature"); ui.add(egui::DragValue::new(&mut temperature).range(0.0..=2.0).speed(0.05)); });
                            p["maxTokens"]=json!(tokens); p["temperature"]=json!(temperature); p["tokenLimitEnabled"]=json!(limit);
                        }
                        3 => {
                            if !self.profiles_ready() {
                                ui.label(if self.profiles.is_empty() {
                                    "Load provider profiles before validating or testing a connection."
                                } else {
                                    "The selected file paths changed. Reload profiles before running connection tests."
                                });
                                if ui.button("Load profiles from selected files").clicked() {
                                    self.load_profiles(ctx);
                                }
                            } else {
                                ui.label("Inference tests send a small request and may incur provider usage charges. Nothing is saved.");
                                for (label,action) in [("Validate form (offline)","validate"),("Test provider with form values","test-provider"),("Test running relay inference","test-relay")] {
                                    if ui.button(label).clicked() { self.run(action,None,ctx); }
                                }
                                if !self.validation_result.is_empty() {
                                    if self.validation_snapshot == self.configuration_snapshot() {
                                        ui.colored_label(BLUE, &self.validation_result);
                                    } else {
                                        ui.weak("Form settings changed since validation. Validate again to check the current form.");
                                    }
                                }
                                if !self.validation_error.is_empty() {
                                    if self.validation_error_snapshot == self.configuration_snapshot() {
                                        ui.colored_label(egui::Color32::from_rgb(170, 48, 54), format!("Form validation failed: {}", self.validation_error));
                                    } else {
                                        ui.weak("Form settings changed since validation failed. Validate again to check the current form.");
                                    }
                                }
                                if !self.provider_test_result.is_empty() {
                                    if self.provider_test_snapshot == self.configuration_snapshot() {
                                        ui.colored_label(BLUE, format!("Provider test passed for the current form: {}", self.provider_test_result));
                                    } else {
                                        ui.weak("Provider settings changed since the last successful test. Run the provider test again.");
                                    }
                                }
                                if !self.provider_test_error.is_empty() {
                                    if self.provider_test_error_snapshot == self.configuration_snapshot() {
                                        ui.colored_label(egui::Color32::from_rgb(170, 48, 54), format!("Provider test failed: {}", self.provider_test_error));
                                    } else {
                                        ui.weak("Provider settings changed since the failed test. Run it again to check the current form.");
                                    }
                                }
                                if !self.relay_test_result.is_empty() {
                                    if self.relay_test_snapshot == self.current_relay_test_snapshot() {
                                        ui.colored_label(BLUE, &self.relay_test_result);
                                    } else {
                                        ui.weak("The relay origin or configuration paths changed since this test. Run the relay test again.");
                                    }
                                }
                                if !self.relay_test_error.is_empty() {
                                    if self.relay_test_error_snapshot == self.current_relay_test_snapshot() {
                                        ui.colored_label(egui::Color32::from_rgb(170, 48, 54), format!("Relay test failed: {}", self.relay_test_error));
                                    } else {
                                        ui.weak("The relay origin or configuration paths changed since the failed test. Run it again.");
                                    }
                                }
                                ui.weak("The relay test uses its currently loaded configuration and the editor chat route. It does not establish installed-editor connectivity.");
                            }
                        }
                        4 => {
                            if !self.profiles_ready() {
                                ui.label(if self.profiles.is_empty() {
                                    "Load provider profiles before saving or applying editor settings."
                                } else {
                                    "The selected file paths changed. Reload profiles before saving or applying editor settings."
                                });
                                if ui.button("Load profiles from selected files").clicked() {
                                    self.load_profiles(ctx);
                                }
                            } else {
                                ui.label("Saving writes all provider profiles and selects the current profile. Applying editor settings is a separate optional action.");
                                if self.routes_configured {
                                    ui.colored_label(egui::Color32::from_rgb(170, 92, 22), "Saved input-specific routes currently override the selected provider.");
                                } else {
                                    ui.colored_label(BLUE, "No saved input-specific routes currently override the selected provider.");
                                }
                                if self.routes_configured {
                                    ui.checkbox(&mut self.clear_routes,"Clear saved input model routes so the selected provider is used");
                                }
                                ui.label("The full provider list is saved; the local model catalogue is retained.");
                                if ui.add(egui::Button::new(egui::RichText::new("Save relay configuration & profiles").color(WHITE)).fill(MAROON)).clicked() { self.run("save",None,ctx); }
                                ui.separator(); ui.heading("Optional VS Code application");
                                field(ui,"VS Code executable", &mut self.code);
                                field(ui,"Editor profile (empty = active)", &mut self.editor_profile);
                                field(ui,"Editor user directory (empty = default)", &mut self.editor_user);
                                ui.label("Requires the installed RabbitHole bridge. Selects relay transport, clears model overrides and disables handoff. Editor permissions remain yours to configure.");
                                let relay_changes_saved = !self.saved_snapshot.is_null()
                                    && self.configuration_snapshot() == self.saved_snapshot;
                                if !relay_changes_saved {
                                    ui.weak("Save the current relay profile changes before applying editor settings.");
                                }
                                if ui.add_enabled(relay_changes_saved, egui::Button::new("Apply and verify editor settings")).clicked() { self.run("apply-editor",None,ctx); }
                            }
                        }
                        5 => {
                            ui.label("Manage the relay as a separate process. It continues running when this configurator closes.");
                            ui.label(format!("Status: {}   PID: {}", self.service_status[0], self.service_pid[0]));
                            ui.weak(&self.service_log[0]);
                            let can_start = !matches!(self.service_status[0].as_str(), "running" | "starting");
                            let can_stop = !matches!(self.service_status[0].as_str(), "Unknown" | "stopped");
                            ui.horizontal_wrapped(|ui| {
                                if ui.add_enabled(can_start, egui::Button::new("Start relay")).clicked() { self.run("start",Some("relay"),ctx); }
                                if ui.button("Check status").clicked() { self.run("status",Some("relay"),ctx); }
                                if ui.add_enabled(can_stop, egui::Button::new("Stop relay")).clicked() { self.run("stop",Some("relay"),ctx); }
                            });
                            ui.label("Uses provider/model-hosting files from Files & relay. Restart after changing configuration.");
                        }
                        6 => {
                            ui.label("Start Local Inference as an independent relay and Lighter model process. The first start can build Lighter and download model weights.");
                            ui.label(format!("Status: {}   PID: {}", self.service_status[1], self.service_pid[1]));
                            ui.weak(&self.service_log[1]);
                            let can_start = !matches!(self.service_status[1].as_str(), "running" | "starting");
                            let can_stop = !matches!(self.service_status[1].as_str(), "Unknown" | "stopped");
                            ui.horizontal_wrapped(|ui| {
                                ui.label("Model context tokens"); ui.add(egui::DragValue::new(&mut self.context_tokens).range(2..=262144));
                                ui.label("CPU threads"); ui.add(egui::DragValue::new(&mut self.threads).range(1..=128));
                            });
                            ui.horizontal_wrapped(|ui| {
                                ui.label("Request timeout (s)"); ui.add(egui::DragValue::new(&mut self.request_timeout).range(5..=1800));
                                ui.label("Startup deadline (s)"); ui.add(egui::DragValue::new(&mut self.startup_timeout).range(1..=1800));
                                ui.label("Model port (0 = automatic)"); ui.add(egui::DragValue::new(&mut self.model_port).range(0..=65535));
                            });
                            ui.horizontal_wrapped(|ui| {
                                if ui.add_enabled(can_start, egui::Button::new("Start Local Inference")).clicked() { self.run("start",Some("local"),ctx); }
                                if ui.button("Check status").clicked() { self.run("status",Some("local"),ctx); }
                                if ui.add_enabled(can_stop, egui::Button::new("Stop Local Inference")).clicked() { self.run("stop",Some("local"),ctx); }
                            });
                            ui.weak("Services continue after the configurator closes. Stop them here when finished.");
                        }
                        7 => {
                            ui.label("Back up or restore RabbitHole and suite configuration with the existing configmanager archive format.");
                            if path_field(ui, "Archive file (.zip or .rho)", &mut self.archive_path) {
                                self.open_picker(PathTarget::Archive, &self.archive_path.clone());
                            }
                            egui::ComboBox::from_label("Operation")
                                .selected_text(match self.archive_action.as_str() { "collect" => "Create backup", "restore" => "Restore backup", _ => "Inspect archive" })
                                .show_ui(ui, |ui| {
                                    ui.selectable_value(&mut self.archive_action, "collect".into(), "Create backup");
                                    ui.selectable_value(&mut self.archive_action, "inspect".into(), "Inspect archive");
                                    ui.selectable_value(&mut self.archive_action, "restore".into(), "Restore backup");
                                });
                            if self.archive_action == "collect" {
                                if path_field(ui, "Workspace root to back up", &mut self.archive_workspace) {
                                    self.open_picker(PathTarget::Workspace, &self.archive_workspace.clone());
                                }
                                ui.checkbox(&mut self.archive_editor, "Include VS Code settings and SecretStorage");
                                field(ui, "Browser origin to include (optional)", &mut self.archive_browser_origin);
                                if !self.archive_browser_origin.trim().is_empty() {
                                    ui.checkbox(&mut self.archive_browser_open, "Open browser helper for this origin");
                                }
                                ui.weak("Backups include plaintext secrets. Save the archive outside your served workspace.");
                            } else if self.archive_action == "restore" {
                                ui.checkbox(&mut self.archive_editor, "Restore VS Code settings and SecretStorage");
                                field(ui, "Browser origin to restore (optional)", &mut self.archive_browser_origin);
                                if !self.archive_browser_origin.trim().is_empty() {
                                    ui.checkbox(&mut self.archive_browser_open, "Open browser helper for this origin");
                                }
                            } else {
                                ui.weak("Inspect reports archive contents and captured coverage without changing files.");
                            }
                            ui.horizontal(|ui| {
                                let can_run = self.archive_action != "restore" || (self.archive_confirm_overwrite && self.archive_last_dry_run);
                                if ui.add_enabled(can_run, egui::Button::new("Run selected operation")).clicked() { self.run("archive", None, ctx); }
                                if self.archive_action == "restore" && ui.button("Dry-run restore").clicked() { self.run("archive", Some("dry-run"), ctx); }
                            });
                            if self.archive_action == "restore" {
                                ui.checkbox(&mut self.archive_confirm_overwrite, "I reviewed the latest dry run and authorize replacing existing configuration files");
                                ui.label(if self.archive_last_dry_run { "Dry run completed. Review the output below before authorizing restore." } else { "Run a dry run before restore. It checks archive contents, mappings and bridge coverage without changing files." });
                            }
                            ui.separator();
                            ui.label("Archive operation output");
                            egui::ScrollArea::vertical().max_height(260.0).show(ui, |ui| {
                                ui.add(egui::TextEdit::multiline(&mut self.archive_output).desired_width(f32::INFINITY).desired_rows(10).interactive(false));
                            });
                        }
                        _ => { ui.label("Load configuration in step 1 first."); }
                    }
                    ui.add_space(24.0); ui.separator();
                    if self.tab < STEPS.len() {
                        ui.horizontal(|ui| {
                            if ui.add_enabled(self.tab>0,egui::Button::new("Previous step")).clicked() { self.tab-=1; }
                            if self.tab+1 < STEPS.len() && ui.button("Next step").clicked() { self.tab+=1; }
                        });
                        if self.tab + 1 == STEPS.len() {
                            ui.add_space(8.0);
                            ui.label(if has_unsaved_relay_changes {
                                "Save the current relay changes before starting the relay."
                            } else {
                                "Saving does not start the relay. Start it now to load the saved profiles."
                            });
                            let can_start = can_start_managed_relay(
                                has_unsaved_relay_changes,
                                &self.service_status[0],
                            );
                            ui.horizontal_wrapped(|ui| {
                                if ui.add_enabled(can_start, egui::Button::new("Start relay with saved settings")).clicked() {
                                    self.tab = 5;
                                    self.run("start", Some("relay"), ctx);
                                }
                                if ui.button("Open relay controls").clicked() {
                                    self.tab = 5;
                                }
                            });
                        }
                    }
                });
            });
        });
        if self.confirm_discard {
            let mut reload = false;
            let mut keep_editing = false;
            egui::Modal::new(egui::Id::new("confirm-discard-configuration")).show(ctx, |ui| {
                ui.heading("Discard edits and reload selected files?");
                ui.label("This reloads provider profiles and route status from the selected files, replacing current form edits and any new key entry.");
                ui.horizontal(|ui| {
                    if ui.button("Keep editing").clicked() {
                        keep_editing = true;
                    }
                    if ui.button("Discard and reload files").clicked() {
                        reload = true;
                    }
                });
            });
            if keep_editing {
                self.confirm_discard = false;
            } else if reload {
                self.confirm_discard = false;
                self.run("load", None, ctx);
            }
        }
        if let Some(picker) = self.picker.as_mut() {
            if let Some(action) = show_path_picker(ctx, picker) {
                match action {
                    PickerAction::Select(path) => {
                        let selected = path.display().to_string();
                        match picker.target {
                            PathTarget::ProviderConfig => self.config = selected,
                            PathTarget::HostingConfig => self.hosting = selected,
                            PathTarget::Archive => self.archive_path = selected,
                            PathTarget::Workspace => self.archive_workspace = selected,
                        }
                        self.picker = None;
                    }
                    PickerAction::Cancel => self.picker = None,
                }
            }
        }
    }
}
fn main() -> eframe::Result {
    eframe::run_native(
        "RabbitHole Configuration",
        eframe::NativeOptions {
            viewport: egui::ViewportBuilder::default()
                .with_inner_size([1100.0, 800.0])
                .with_min_inner_size([900.0, 680.0]),
            ..Default::default()
        },
        Box::new(|cc| Ok(Box::new(App::new(cc)))),
    )
}

#[cfg(test)]
mod path_picker_tests {
    use super::{
        can_start_managed_relay, picker_entries, picker_selection, profile_paths_match,
        show_path_picker, PathPicker, PathTarget, PickerAction,
    };
    use eframe::egui;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::rc::Rc;

    fn temporary_folder() -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "rabbithole-picker-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn run_picker_frame(
        ctx: &egui::Context,
        picker: &mut PathPicker,
        events: Vec<egui::Event>,
    ) -> Option<PickerAction> {
        let mut action = None;
        let input = egui::RawInput {
            screen_rect: Some(egui::Rect::from_min_size(
                egui::Pos2::ZERO,
                egui::vec2(900.0, 680.0),
            )),
            events,
            ..Default::default()
        };
        let _ = ctx.run(input, |ctx| action = show_path_picker(ctx, picker));
        action
    }

    #[test]
    fn picker_filters_config_and_archive_extensions_case_insensitively() {
        assert!(PathTarget::ProviderConfig.accepts(Path::new("providers.JSON")));
        assert!(PathTarget::HostingConfig.accepts(Path::new("hosting.json")));
        assert!(!PathTarget::ProviderConfig.accepts(Path::new("providers.zip")));
        assert!(PathTarget::Archive.accepts(Path::new("backup.ZIP")));
        assert!(PathTarget::Archive.accepts(Path::new("backup.rho")));
        assert!(!PathTarget::Archive.accepts(Path::new("backup.tar")));
    }

    #[test]
    fn editing_either_source_path_invalidates_the_loaded_profile_set() {
        assert!(profile_paths_match(
            "providers.json",
            "hosting.json",
            "providers.json",
            "hosting.json"
        ));
        assert!(!profile_paths_match(
            "other.json",
            "hosting.json",
            "providers.json",
            "hosting.json"
        ));
        assert!(!profile_paths_match(
            "providers.json",
            "other-hosting.json",
            "providers.json",
            "hosting.json"
        ));
    }

    #[test]
    fn managed_relay_start_requires_saved_settings_and_a_nonrunning_state() {
        assert!(can_start_managed_relay(false, "stopped"));
        assert!(can_start_managed_relay(false, "Unknown"));
        assert!(!can_start_managed_relay(true, "stopped"));
        assert!(!can_start_managed_relay(false, "running"));
        assert!(!can_start_managed_relay(false, "starting"));
    }

    #[test]
    fn workspace_picker_requires_an_existing_directory() {
        assert!(PathTarget::Workspace.accepts(Path::new(".")));
        assert!(!PathTarget::Workspace.accepts(Path::new("missing-workspace-file")));
    }

    #[test]
    fn directory_listing_uses_target_filters_and_keeps_folders_navigable() {
        let folder = temporary_folder();
        fs::create_dir(folder.join("folder")).unwrap();
        fs::write(folder.join("providers.json"), "{}").unwrap();
        fs::write(folder.join("backup.zip"), "").unwrap();
        fs::write(folder.join("notes.txt"), "").unwrap();

        let listed = picker_entries(&folder, PathTarget::ProviderConfig).unwrap();
        let names: Vec<_> = listed
            .iter()
            .map(|(path, _)| path.file_name().unwrap().to_string_lossy().to_string())
            .collect();
        assert_eq!(names, ["folder", "providers.json"]);
        assert!(listed[0].1);
        assert!(!picker_entries(&folder.join("missing"), PathTarget::Archive).is_ok());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn selection_accepts_new_supported_destinations_and_rejects_paths_in_filename() {
        let folder = temporary_folder();
        assert_eq!(
            picker_selection(PathTarget::ProviderConfig, &folder, "new.json").unwrap(),
            folder.join("new.json")
        );
        assert_eq!(
            picker_selection(PathTarget::Archive, &folder, "backup.rho").unwrap(),
            folder.join("backup.rho")
        );
        assert!(picker_selection(PathTarget::Archive, &folder, "../backup.zip").is_err());
        assert_eq!(
            picker_selection(PathTarget::Workspace, &folder, "").unwrap(),
            folder
        );
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn rendered_picker_navigates_and_selects_a_file() {
        let folder = temporary_folder();
        let child = folder.join("child");
        fs::create_dir(&child).unwrap();
        fs::write(child.join("providers.json"), "{}").unwrap();
        let mut picker = PathPicker {
            target: PathTarget::ProviderConfig,
            directory: folder.display().to_string(),
            listing_directory: String::new(),
            entries: Rc::new(Vec::new()),
            filename: "providers.json".into(),
            error: String::new(),
            select_button_rect: egui::Rect::NOTHING,
            first_folder_rect: None,
        };
        let ctx = egui::Context::default();
        let first_frame = ctx.run(
            egui::RawInput {
                screen_rect: Some(egui::Rect::from_min_size(
                    egui::Pos2::ZERO,
                    egui::vec2(900.0, 680.0),
                )),
                ..Default::default()
            },
            |ctx| {
                let _ = show_path_picker(ctx, &mut picker);
            },
        );
        assert!(
            !first_frame.shapes.is_empty(),
            "modal should render visible shapes"
        );
        let cached_entries = Rc::clone(&picker.entries);
        let _ = run_picker_frame(&ctx, &mut picker, Vec::new());
        assert!(
            Rc::ptr_eq(&cached_entries, &picker.entries),
            "same-folder frames should reuse the listing"
        );
        let screen = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(900.0, 680.0));
        assert!(
            screen.contains_rect(picker.select_button_rect),
            "Select button should fit the minimum window"
        );
        let folder_click = picker
            .first_folder_rect
            .expect("folder row is rendered")
            .center();
        let press = egui::Event::PointerButton {
            pos: folder_click,
            button: egui::PointerButton::Primary,
            pressed: true,
            modifiers: egui::Modifiers::default(),
        };
        let release = egui::Event::PointerButton {
            pos: folder_click,
            button: egui::PointerButton::Primary,
            pressed: false,
            modifiers: egui::Modifiers::default(),
        };
        assert!(run_picker_frame(
            &ctx,
            &mut picker,
            vec![egui::Event::PointerMoved(folder_click), press]
        )
        .is_none());
        assert!(run_picker_frame(
            &ctx,
            &mut picker,
            vec![egui::Event::PointerMoved(folder_click), release]
        )
        .is_none());
        assert_eq!(PathBuf::from(&picker.directory), child);

        let _ = run_picker_frame(&ctx, &mut picker, Vec::new());
        let select_at = picker.select_button_rect.center();
        let press = egui::Event::PointerButton {
            pos: select_at,
            button: egui::PointerButton::Primary,
            pressed: true,
            modifiers: egui::Modifiers::default(),
        };
        let release = egui::Event::PointerButton {
            pos: select_at,
            button: egui::PointerButton::Primary,
            pressed: false,
            modifiers: egui::Modifiers::default(),
        };
        let _ = run_picker_frame(
            &ctx,
            &mut picker,
            vec![egui::Event::PointerMoved(select_at), press],
        );
        let action = run_picker_frame(
            &ctx,
            &mut picker,
            vec![egui::Event::PointerMoved(select_at), release],
        );
        assert!(
            matches!(action, Some(PickerAction::Select(ref path)) if path == &child.join("providers.json"))
        );
        fs::remove_dir_all(folder).unwrap();
    }
}
