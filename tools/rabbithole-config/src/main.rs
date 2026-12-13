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
const TABS: [&str; 9] = [
    "Files & relay",
    "Provider",
    "Model parameters",
    "Connection tests",
    "Save & editor",
    "Relay process",
    "Local Inference",
    "Backup & Restore",
    "Runtime Profiles",
];
const TAB_HELP: [&str; 9] = [
    "Choose files and relay address",
    "Choose provider and credentials",
    "Set output behavior",
    "Validate and test connections",
    "Save changes or apply to VS Code",
    "Start or stop the relay",
    "Run the local model stack",
    "Inspect, create, or restore archives",
    "Choose which approved programs and services a profile starts",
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
                ext.eq_ignore_ascii_case("zip") || ext.eq_ignore_ascii_case("rho") || ext.eq_ignore_ascii_case("age")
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
            PathTarget::Archive => "Choose a .zip, .rho, or .age file name.",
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
fn runtime_profile_id_is_valid(id: &str) -> bool {
    let bytes = id.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 63
        && (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes.iter().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'-')
}
fn managed_profile_id_is_valid(kind: &str, id: &str) -> bool {
    if kind != "agentConfiguration" {
        return matches!(kind, "resource" | "recipe") && runtime_profile_id_is_valid(id);
    }
    let bytes = id.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 80
        && (bytes[0].is_ascii_alphabetic() || bytes[0].is_ascii_digit())
        && bytes.iter().all(|byte| {
            byte.is_ascii_alphanumeric() || matches!(*byte, b'.' | b'_' | b'-')
        })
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
                PathTarget::Archive => "Choose an archive or enter a new .zip, .rho, or .age file name.",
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
    archive_age_recipient: String,
    archive_age_identity: String,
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
    pending_profile_navigation: Option<PendingProfileNavigation>,
    confirm_provider_delete: Option<(String, String)>,
    confirm_delete: Option<(String, String, String, bool)>,
    confirm_profile_replace: Option<(String, String, String)>,
    last_operation: String,
    service_status: [String; 2],
    service_pid: [String; 2],
    service_log: [String; 2],
    runtime_profiles: Vec<Value>,
    runtime_profiles_loaded: bool,
    runtime_selected: usize,
    runtime_draft_baseline: Option<Value>,
    managed_profiles: Vec<Value>,
    managed_profiles_loaded: bool,
    managed_selected: usize,
    managed_profile_kind: String,
    managed_profile_document: String,
    managed_draft_baseline: Option<Value>,
    runtime_id: String,
    runtime_name: String,
    runtime_description: String,
    runtime_vscode: bool,
    runtime_relay: bool,
    runtime_local: bool,
    runtime_surrealdb: bool,
    runtime_surreal_status: String,
    surreal_username: String,
    surreal_password: String,
    status: String,
    busy: Option<Receiver<Value>>,
    logo: egui::TextureHandle,
}

#[derive(Clone)]
enum ManagedNavigation {
    Kind(String),
    Select(usize),
    New,
    Refresh,
}
#[derive(Clone)]
enum RuntimeNavigation {
    Select(usize),
    New,
}
#[derive(Clone)]
enum PendingProfileNavigation {
    Managed(ManagedNavigation),
    Runtime(RuntimeNavigation),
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
    fn select_runtime_profile(&mut self, index: usize) {
        self.runtime_draft_baseline = None;
        self.runtime_selected = index.min(self.runtime_profiles.len().saturating_sub(1));
        let profile = self.runtime_profiles.get(self.runtime_selected).cloned().unwrap_or(Value::Null);
        self.runtime_id = profile["id"].as_str().unwrap_or_default().into();
        self.runtime_name = profile["name"].as_str().unwrap_or_default().into();
        self.runtime_description = profile["description"].as_str().unwrap_or_default().into();
        let programs = profile["programs"].as_array().cloned().unwrap_or_default();
        let services = profile["services"].as_array().cloned().unwrap_or_default();
        self.runtime_vscode = programs.iter().any(|id| id == "vscode");
        self.runtime_relay = services.iter().any(|id| id == "relay");
        self.runtime_local = services.iter().any(|id| id == "local");
        self.runtime_surrealdb = services.iter().any(|id| id == "surrealdb");
    }

    fn runtime_profile_value(&self) -> Value {
        let mut programs = Vec::new();
        let mut services = Vec::new();
        if self.runtime_vscode { programs.push("vscode"); }
        if self.runtime_relay { services.push("relay"); }
        if self.runtime_local { services.push("local"); }
        if self.runtime_surrealdb { services.push("surrealdb"); }
        json!({
            "format": "rabbithole-runtime-profile/v1",
            "id": self.runtime_id.trim(),
            "name": self.runtime_name.trim(),
            "description": self.runtime_description.trim(),
            "programs": programs,
            "services": services
        })
    }

    fn selected_runtime_profile_id(&self) -> Option<&str> {
        self.runtime_profiles
            .get(self.runtime_selected)
            .and_then(|profile| profile["id"].as_str())
    }

    fn runtime_profile_matches_selection(&self) -> bool {
        let Some(profile) = self.runtime_profiles.get(self.runtime_selected) else {
            return false;
        };
        let mut current = self.runtime_profile_value();
        let mut saved = profile.clone();
        for field in ["programs", "services"] {
            if let Some(items) = current[field].as_array_mut() {
                items.sort_by_key(|item| item.as_str().unwrap_or_default().to_owned());
            }
            if let Some(items) = saved[field].as_array_mut() {
                items.sort_by_key(|item| item.as_str().unwrap_or_default().to_owned());
            }
        }
        current == saved
    }

    fn runtime_profile_is_dirty(&self) -> bool {
        if self.selected_runtime_profile_id().is_some() {
            return !self.runtime_profile_matches_selection();
        }
        if let Some(baseline) = &self.runtime_draft_baseline {
            return self.runtime_profile_value() != *baseline;
        }
        !self.runtime_id.is_empty()
            || !self.runtime_name.is_empty()
            || !self.runtime_description.is_empty()
            || self.runtime_vscode
            || self.runtime_relay
            || self.runtime_local
            || self.runtime_surrealdb
    }

    fn apply_runtime_navigation(&mut self, navigation: RuntimeNavigation) {
        match navigation {
            RuntimeNavigation::Select(index) => self.select_runtime_profile(index),
            RuntimeNavigation::New => self.new_runtime_profile(),
        }
    }

    fn select_managed_profile(&mut self, index: usize) {
        self.managed_draft_baseline = None;
        self.managed_selected = index.min(self.managed_profiles.len().saturating_sub(1));
        if let Some(item) = self.managed_profiles.get(self.managed_selected) {
            self.managed_profile_kind = item["kind"].as_str().unwrap_or("resource").to_owned();
            self.managed_profile_document = serde_json::to_string_pretty(&item["profile"]).unwrap_or_default();
        }
    }

    fn managed_profile_matches_selection(&self) -> bool {
        self.managed_profiles.get(self.managed_selected)
            .filter(|item| item["kind"] == self.managed_profile_kind)
            .and_then(|item| serde_json::from_str::<Value>(&self.managed_profile_document).ok().map(|document| document == item["profile"]))
            .unwrap_or(false)
    }

    fn managed_profile_is_dirty(&self) -> bool {
        if self.managed_profile_matches_selection() {
            return false;
        }
        if let Some(baseline) = &self.managed_draft_baseline {
            return serde_json::from_str::<Value>(&self.managed_profile_document).ok().as_ref()
                != Some(baseline);
        }
        !self.managed_profile_document.trim().is_empty()
    }

    fn start_managed_profile_draft(&mut self) {
        self.managed_selected = usize::MAX;
        self.managed_profile_document = self.managed_profile_template(&self.managed_profile_kind);
        self.managed_draft_baseline = serde_json::from_str(&self.managed_profile_document).ok();
    }

    fn apply_managed_navigation(&mut self, navigation: ManagedNavigation, ctx: &egui::Context) {
        match navigation {
            ManagedNavigation::Kind(kind) => {
                self.managed_profile_kind = kind;
                if let Some(index) = self.managed_profiles.iter().position(|item| item["kind"] == self.managed_profile_kind) {
                    self.select_managed_profile(index);
                } else {
                    self.start_managed_profile_draft();
                }
            }
            ManagedNavigation::Select(index) => self.select_managed_profile(index),
            ManagedNavigation::New => self.start_managed_profile_draft(),
            ManagedNavigation::Refresh => self.run("profiles-list", None, ctx),
        }
    }

    fn managed_profile_template(&self, kind: &str) -> String {
        let (base_id, mut value) = match kind {
            "agentConfiguration" => ("new-agent", json!({
                "format": "rabbithole-agent-profile/v1",
                "id": "new-agent",
                "name": "New Agent Configuration",
                "description": "",
                "ontology": {"terms": []},
                "workflow": {"name": "", "description": "", "stages": [], "transitions": []},
                "constraints": [],
                "resources": {"skills": [], "workflows": [], "agents": [], "tools": []},
                "runDefaults": {"allowEdits": true, "allowCommands": true},
                "worktreeManagement": {"backend": "inherit"}
            })),
            "recipe" => ("new-recipe", json!({
                "format": "rabbithole-profile-recipe/v1",
                "id": "new-recipe",
                "name": "New recipe",
                "description": "",
                "profiles": {"resource": "", "workflow": "", "agentConfiguration": "", "runtime": ""},
                "mcpServers": []
            })),
            _ => ("new-resources", json!({
                "format": "rabbithole-resource-profile/v1",
                "id": "new-resources",
                "name": "New Resource Profile",
                "skills": [],
                "agents": [],
                "workflows": []
            })),
        };
        let mut id = base_id.to_owned();
        let mut suffix = 2;
        while self.managed_profiles.iter().any(|item| {
            item["kind"] == kind
                && item["profile"]["id"]
                    .as_str()
                    .is_some_and(|existing| existing.eq_ignore_ascii_case(&id))
        }) {
            id = format!("{base_id}-{suffix}");
            suffix += 1;
        }
        value["id"] = Value::String(id);
        serde_json::to_string_pretty(&value).unwrap_or_default()
    }

    fn recipe_references_available(&self, recipe: &Value) -> bool {
        let profiles = &recipe["profiles"];
        let resource_id = profiles["resource"].as_str().unwrap_or_default();
        let workflow_id = profiles["workflow"].as_str().unwrap_or_default();
        let agent_id = profiles["agentConfiguration"].as_str().unwrap_or_default();
        let runtime_id = profiles["runtime"].as_str().unwrap_or_default();
        let has_workflow = self.managed_profiles.iter().any(|item| {
            item["kind"] == "resource"
                && item["profile"]["id"] == resource_id
                && item["profile"]["workflows"]
                    .as_array()
                    .is_some_and(|workflows| workflows.iter().any(|workflow| workflow["id"] == workflow_id))
        });
        has_workflow
            && self.managed_profiles.iter().any(|item| {
                item["kind"] == "agentConfiguration" && item["profile"]["id"] == agent_id
            })
            && self.runtime_profiles.iter().any(|profile| profile["id"] == runtime_id)
    }

    fn new_runtime_profile(&mut self) {
        let mut id = "new-profile".to_owned();
        let mut suffix = 2;
        while self.runtime_profiles.iter().any(|item| item["id"] == id) {
            id = format!("new-profile-{suffix}");
            suffix += 1;
        }
        self.runtime_id = id;
        self.runtime_name = "New runtime profile".into();
        self.runtime_description.clear();
        self.runtime_vscode = false;
        self.runtime_relay = false;
        self.runtime_local = false;
        self.runtime_surrealdb = false;
        self.runtime_selected = usize::MAX;
        self.runtime_draft_baseline = Some(self.runtime_profile_value());
    }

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
            "{}|{}|{}|{}|{}|{}",
            self.archive_path,
            self.archive_editor,
            self.archive_browser_origin.trim(),
            self.archive_browser_open,
            self.archive_workspace,
            self.archive_age_identity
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
            archive_age_recipient: String::new(),
            archive_age_identity: String::new(),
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
            pending_profile_navigation: None,
            confirm_provider_delete: None,
            confirm_delete: None,
            confirm_profile_replace: None,
            last_operation: String::new(),
            service_status: ["Unknown".into(), "Unknown".into()],
            service_pid: [String::new(), String::new()],
            service_log: [String::new(), String::new()],
            runtime_profiles: vec![],
            runtime_profiles_loaded: false,
            runtime_selected: 0,
            runtime_draft_baseline: None,
            managed_profiles: vec![],
            managed_profiles_loaded: false,
            managed_selected: 0,
            managed_profile_kind: "resource".into(),
            managed_profile_document: String::new(),
            managed_draft_baseline: None,
            runtime_id: String::new(),
            runtime_name: String::new(),
            runtime_description: String::new(),
            runtime_vscode: false,
            runtime_relay: false,
            runtime_local: false,
            runtime_surrealdb: false,
            runtime_surreal_status: "Unknown".into(),
            surreal_username: String::new(),
            surreal_password: String::new(),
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
        if self.busy.is_some() {
            self.last_operation = "Another operation was ignored; the current operation continues.".into();
            return;
        }
        if action == "load" || action == "profiles-list" {
            self.runtime_profiles_loaded = false;
        }
        if action == "profiles-list" {
            self.managed_profiles_loaded = false;
        }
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
            request["ageRecipient"] = json!(self.archive_age_recipient.trim());
            request["ageIdentity"] = json!(self.archive_age_identity.trim());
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
        if action == "profile-save" {
            request["systemProfile"] = self.runtime_profile_value();
        }
        if action == "managed-profile-save" || action == "recipe-save" {
            let document = serde_json::from_str::<Value>(&self.managed_profile_document).unwrap_or(Value::Null);
            request[if action == "recipe-save" { "recipeDocument" } else { "profileDocument" }] = document;
            request["profileKind"] = json!(self.managed_profile_kind);
        }
        if action == "managed-profile-delete" || action == "recipe-delete" {
            let selected_id = self.managed_profiles.get(self.managed_selected)
                .filter(|item| item["kind"] == self.managed_profile_kind)
                .and_then(|item| item["profile"]["id"].as_str());
            request["profileId"] = selected_id.map(|id| json!(id)).unwrap_or(Value::Null);
            request["profileKind"] = json!(self.managed_profile_kind);
        }
        if action == "recipe-mcp-start" {
            let selected_id = self.managed_profiles.get(self.managed_selected)
                .filter(|item| item["kind"] == "recipe")
                .and_then(|item| item["profile"]["id"].as_str());
            request["profileId"] = selected_id.map(|id| json!(id)).unwrap_or(Value::Null);
        }
        if matches!(action, "profile-start" | "profile-stop" | "profile-delete") {
            let selected_id = self.selected_runtime_profile_id();
            request["profileId"] = selected_id.map(|id| json!(id)).unwrap_or(Value::Null);
        }
        if action == "surrealdb-provision-user" {
            request["username"] = json!(self.surreal_username.trim());
            request["password"] = json!(self.surreal_password.clone());
            self.surreal_password.clear();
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
            "profiles-list" => "Refreshing profile library…".into(),
            "profile-save" => "Saving runtime profile…".into(),
            "profile-delete" => "Removing runtime profile…".into(),
            "profile-start" => "Starting selected profile services and programs…".into(),
            "profile-stop" => "Stopping services owned by selected profile…".into(),
            "managed-profile-save" => "Saving profile…".into(),
            "managed-profile-delete" => "Removing profile…".into(),
            "recipe-save" => "Saving recipe…".into(),
            "recipe-delete" => "Removing recipe…".into(),
            "recipe-mcp-start" => "Connecting recipe MCP servers…".into(),
            "surrealdb-provision-user" => "Creating an individual SurrealDB session token…".into(),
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
                if service == "surrealdb" {
                    self.runtime_surreal_status = reply["status"].as_str().unwrap_or("unknown").into();
                } else {
                    let i = usize::from(service == "local");
                    self.service_status[i] = reply["status"].as_str().unwrap_or("unknown").into();
                    self.service_pid[i] = reply["pid"]
                        .as_u64()
                        .map(|p| p.to_string())
                        .unwrap_or_default();
                    self.service_log[i] = reply["log"].as_str().unwrap_or_default().into();
                }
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
            if let Some(profiles) = reply["systemProfiles"].as_array() {
                self.runtime_profiles_loaded = true;
                let preserve_runtime_edits = (self.runtime_profile_is_dirty()
                    || self.runtime_selected == usize::MAX)
                    && reply["action"] != "profile-save"
                    && reply["action"] != "profile-delete";
                let current_runtime_id = self.selected_runtime_profile_id().map(str::to_owned);
                self.runtime_profiles = profiles.clone();
                if preserve_runtime_edits {
                    self.runtime_selected = current_runtime_id
                        .and_then(|id| self.runtime_profiles.iter().position(|item| item["id"] == id))
                        .unwrap_or(usize::MAX);
                } else {
                    let target_id = reply["systemProfile"]["id"].as_str().map(str::to_owned).unwrap_or_else(|| self.runtime_id.clone());
                    let index = self.runtime_profiles.iter().position(|item| item["id"] == target_id).unwrap_or(0);
                    self.select_runtime_profile(index);
                }
            }
            if reply["resourceProfiles"].is_array()
                && reply["agentConfigurationProfiles"].is_array()
                && reply["recipes"].is_array()
            {
                self.managed_profiles_loaded = true;
                let preserve_managed_edits = reply["action"] == "profiles-list"
                    && (self.managed_profile_is_dirty()
                        || (self.managed_selected == usize::MAX
                            && !self.managed_profile_document.trim().is_empty()));
                let current_selection = self.managed_profiles.get(self.managed_selected).and_then(|item| {
                    let kind = item["kind"].as_str()?;
                    let id = item["profile"]["id"].as_str()?;
                    Some((kind.to_owned(), id.to_owned()))
                });
                let mut entries = Vec::new();
                for (kind, key) in [("resource", "resourceProfiles"), ("agentConfiguration", "agentConfigurationProfiles"), ("recipe", "recipes")] {
                    if let Some(items) = reply[key].as_array() {
                        for profile in items { entries.push(json!({"kind":kind,"profile":profile})); }
                    }
                }
                self.managed_profiles = entries;
                if preserve_managed_edits {
                    self.managed_selected = current_selection
                        .and_then(|(kind, id)| self.managed_profiles.iter().position(|item| {
                            item["kind"] == kind && item["profile"]["id"] == id
                        }))
                        .unwrap_or(usize::MAX);
                } else {
                    let current_id = serde_json::from_str::<Value>(&self.managed_profile_document)
                        .ok()
                        .and_then(|value| value["id"].as_str().map(str::to_owned));
                    let selected = current_id
                        .and_then(|id| {
                            self.managed_profiles.iter().position(|item| {
                                item["profile"]["id"] == id && item["kind"] == self.managed_profile_kind
                            })
                        })
                        .or_else(|| {
                            self.managed_profiles
                                .iter()
                                .position(|item| item["kind"] == self.managed_profile_kind)
                        });
                    if let Some(index) = selected {
                        self.select_managed_profile(index);
                    } else {
                        self.start_managed_profile_draft();
                    }
                }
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
            let default_status = if reply["action"] == "profiles-list" && self.managed_profiles_loaded {
                "Profile library refreshed."
            } else if reply["action"] == "profiles-list" {
                "Profile library response was incomplete. Refresh again before saving."
            } else {
                "Loaded saved profiles. Changes stay in memory until Save."
            };
            self.status = reply["message"].as_str().unwrap_or(default_status).into();
            if reply["apiToken"].as_str().is_some() {
                ctx.copy_text(reply["apiToken"].as_str().unwrap_or_default().to_owned());
                self.status = "A user-scoped SurrealDB token was copied to the clipboard. Paste it into that user’s VS Code SecretStorage.".into();
            }
            if reply["action"] == "profile-start"
                && reply["servicesRequested"].as_array().is_some_and(|items| items.iter().any(|id| id == "surrealdb"))
            {
                self.runtime_surreal_status = if reply["servicesReady"].as_array().is_some_and(|items| items.iter().any(|id| id == "surrealdb")) {
                    "running".into()
                } else {
                    "starting".into()
                };
            }
            if reply["action"] == "profile-start" {
                let requested = reply["servicesRequested"].as_array().cloned().unwrap_or_default();
                let ready = reply["servicesReady"].as_array().cloned().unwrap_or_default();
                if requested.iter().any(|id| id == "relay") {
                    self.service_status[0] = if ready.iter().any(|id| id == "relay") { "running" } else { "starting" }.into();
                }
                if requested.iter().any(|id| id == "local") {
                    self.service_status[1] = if ready.iter().any(|id| id == "local") { "running" } else { "starting" }.into();
                }
            }
            self.last_operation.clear();
            if reply["ok"] == false {
                self.status = format!("Failed: {}", self.status);
            } else if reply["action"] == "load" && !self.managed_profiles_loaded {
                self.run("profiles-list", None, ctx);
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
                            let selected_label = format!(
                                "{} · {} · {} · {}",
                                selected_profile["name"].as_str().unwrap_or("Provider"),
                                selected_profile["provider"].as_str().unwrap_or("custom"),
                                selected_profile["model"].as_str().unwrap_or("model"),
                                selected_profile["id"].as_str().unwrap_or("unknown ID"),
                            );
                            egui::ComboBox::from_label("Provider profile").selected_text(selected_label).show_ui(ui, |ui| {
                                for (i,p) in self.profiles.iter().enumerate() {
                                    let label = format!(
                                        "{} · {} · {} · {}",
                                        p["name"].as_str().unwrap_or("Provider"),
                                        p["provider"].as_str().unwrap_or("custom"),
                                        p["model"].as_str().unwrap_or("model"),
                                        p["id"].as_str().unwrap_or("unknown ID"),
                                    );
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
                            let selected_profile_name = p["name"]
                                .as_str()
                                .unwrap_or("selected provider profile")
                                .to_owned();
                            let selected_profile_id = p["id"]
                                .as_str()
                                .unwrap_or("unknown ID")
                                .to_owned();
                            ui.add_enabled_ui(self.profiles.len() > 1, |ui| {
                                if ui.button("Remove this profile").clicked() {
                                    self.confirm_provider_delete = Some((selected_profile_name, selected_profile_id));
                                }
                            });
                            if self.profiles.len() == 1 {
                                ui.weak("Keep at least one provider profile; add another before removing this one.");
                            }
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
                            ui.label("Back up or restore RabbitHole and suite configuration. Use age recipients and identities to encrypt archives.");
                            if path_field(ui, "Archive file (.zip, .rho, or .age)", &mut self.archive_path) {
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
                                field(ui, "Age recipient (optional; creates encrypted .age archive)", &mut self.archive_age_recipient);
                                if !self.archive_browser_origin.trim().is_empty() {
                                    ui.checkbox(&mut self.archive_browser_open, "Open browser helper for this origin");
                                }
                                ui.weak(if self.archive_age_recipient.trim().is_empty() { "Without an age recipient, this backup contains plaintext secrets. Save it outside your served workspace." } else { "Encrypted with age. Keep the matching private identity separate from the archive." });
                            } else if self.archive_action == "restore" {
                                ui.checkbox(&mut self.archive_editor, "Restore VS Code settings and SecretStorage");
                                field(ui, "Browser origin to restore (optional)", &mut self.archive_browser_origin);
                                field(ui, "Age identity file (for .age archives)", &mut self.archive_age_identity);
                                if !self.archive_browser_origin.trim().is_empty() {
                                    ui.checkbox(&mut self.archive_browser_open, "Open browser helper for this origin");
                                }
                            } else {
                                field(ui, "Age identity file (for .age archives)", &mut self.archive_age_identity);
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
                        8 => {
                            ui.label("Runtime profiles live as JSON under the repository root profiles/ folder. Restored profiles remain inert until you choose Start profile.");
                            if !self.runtime_profiles_loaded {
                                ui.colored_label(
                                    egui::Color32::from_rgb(170, 96, 22),
                                    "Refresh profiles before saving, starting, or deleting; the saved runtime list is not current.",
                                );
                            }
                            ui.horizontal_wrapped(|ui| {
                                let selected_name = self.runtime_profiles.get(self.runtime_selected)
                                    .map(|item| format!(
                                        "{} · {}",
                                        item["name"].as_str().unwrap_or("Unnamed profile"),
                                        item["id"].as_str().unwrap_or("unknown ID"),
                                    ))
                                    .unwrap_or_else(|| "Unsaved profile".into());
                                let mut navigation = None;
                                egui::ComboBox::from_label("Profile")
                                    .selected_text(selected_name)
                                    .show_ui(ui, |ui| {
                                        for (index, item) in self.runtime_profiles.iter().enumerate() {
                                            let label = format!(
                                                "{} · {}",
                                                item["name"].as_str().unwrap_or("Unnamed profile"),
                                                item["id"].as_str().unwrap_or("unknown ID"),
                                            );
                                            if ui.selectable_label(index == self.runtime_selected, label).clicked()
                                                && index != self.runtime_selected
                                            {
                                                navigation = Some(RuntimeNavigation::Select(index));
                                            }
                                        }
                                    });
                                if let Some(navigation) = navigation.take() {
                                    if self.runtime_profile_is_dirty() {
                                        self.pending_profile_navigation = Some(PendingProfileNavigation::Runtime(navigation));
                                    } else {
                                        self.apply_runtime_navigation(navigation);
                                    }
                                }
                                if ui.button("Refresh profiles").clicked() { self.run("profiles-list", None, ctx); }
                                if ui.button("New profile").clicked() {
                                    let navigation = RuntimeNavigation::New;
                                    if self.runtime_profile_is_dirty() {
                                        self.pending_profile_navigation = Some(PendingProfileNavigation::Runtime(navigation));
                                    } else {
                                        self.apply_runtime_navigation(navigation);
                                    }
                                }
                            });
                            field(ui, "Profile file ID", &mut self.runtime_id);
                            field(ui, "Display name", &mut self.runtime_name);
                            ui.label("Description");
                            ui.add(egui::TextEdit::multiline(&mut self.runtime_description).desired_rows(2).desired_width(f32::INFINITY));
                            ui.separator();
                            ui.heading("Programs to open");
                            ui.checkbox(&mut self.runtime_vscode, "Open the current workspace in VS Code");
                            ui.weak("The VS Code executable comes from Save & editor. Program and service IDs are fixed by the host; profile JSON cannot supply shell commands.");
                            ui.separator();
                            ui.heading("Services to start");
                            ui.checkbox(&mut self.runtime_relay, "RabbitHole relay");
                            ui.checkbox(&mut self.runtime_surrealdb, "SurrealDB 4.1.0 (Docker, loopback port 8001)");
                            ui.checkbox(&mut self.runtime_local, "Local Inference (includes its own relay)");
                            if self.runtime_relay && self.runtime_local {
                                ui.colored_label(egui::Color32::from_rgb(170, 48, 54), "Choose Relay or Local Inference; both claim the same relay port.");
                            }
                            ui.label("Selected services start concurrently. The SurrealDB schema is deployed after its health check succeeds.");
                            ui.weak("Save profile edits before starting; Start loads the saved profile from disk.");
                            let has_saved_selection = self.runtime_profiles_loaded
                                && self.selected_runtime_profile_id().is_some();
                            let selected_runtime_id = self.selected_runtime_profile_id().map(str::to_owned);
                            let target_runtime_id = self.runtime_id.trim().to_owned();
                            let runtime_id_valid = runtime_profile_id_is_valid(&target_runtime_id);
                            let runtime_name_valid = !self.runtime_name.trim().is_empty()
                                && self.runtime_name.chars().count() <= 100;
                            let runtime_description_valid = self.runtime_description.chars().count() <= 500;
                            let runtime_services_valid = !(self.runtime_relay && self.runtime_local);
                            let runtime_id_collision = self.runtime_profiles.iter()
                                .find(|profile| {
                                    let existing_id = profile["id"].as_str().unwrap_or_default();
                                    existing_id == target_runtime_id.as_str()
                                        && Some(existing_id) != selected_runtime_id.as_deref()
                                })
                                .map(|profile| profile["name"].as_str().unwrap_or("runtime profile").to_owned());
                            let runtime_target_exists = self.runtime_profiles.iter()
                                .any(|profile| profile["id"].as_str() == Some(target_runtime_id.as_str()));
                            let runtime_has_recipe_reference = self.selected_runtime_profile_id()
                                .is_some_and(|profile_id| self.managed_profiles.iter().any(|item| {
                                    item["kind"] == "recipe"
                                        && item["profile"]["profiles"]["runtime"].as_str() == Some(profile_id)
                                }));
                            if !runtime_id_valid {
                                ui.colored_label(
                                    egui::Color32::from_rgb(170, 48, 54),
                                    "Use a lowercase ID starting with a letter or digit, followed by up to 62 lowercase letters, digits, or hyphens.",
                                );
                            }
                            if !runtime_name_valid {
                                ui.colored_label(
                                    egui::Color32::from_rgb(170, 48, 54),
                                    "Enter a display name of 1–100 characters.",
                                );
                            }
                            if !runtime_description_valid {
                                ui.colored_label(
                                    egui::Color32::from_rgb(170, 48, 54),
                                    "Keep the description at 500 characters or fewer.",
                                );
                            }
                            if runtime_id_valid
                                && selected_runtime_id.as_ref().is_some_and(|id| id != &target_runtime_id)
                                && !runtime_target_exists
                            {
                                ui.weak("Saving with a different ID creates a separate profile; the current saved profile remains.");
                            }
                            if has_saved_selection && !self.runtime_profile_matches_selection() {
                                ui.colored_label(
                                    egui::Color32::from_rgb(170, 96, 24),
                                    "This profile has unsaved edits. Save it before starting.",
                                );
                            }
                            ui.horizontal_wrapped(|ui| {
                                if ui.add_enabled(
                                    runtime_id_valid
                                        && runtime_name_valid
                                        && runtime_description_valid
                                        && runtime_services_valid
                                        && self.runtime_profiles_loaded,
                                    egui::Button::new("Save runtime profile"),
                                ).clicked() {
                                    if let Some(name) = runtime_id_collision.clone() {
                                        self.confirm_profile_replace = Some((
                                            "profile-save".into(),
                                            name,
                                            target_runtime_id.clone(),
                                        ));
                                    } else {
                                        self.run("profile-save", None, ctx);
                                    }
                                }
                                if ui
                                    .add_enabled(
                                        has_saved_selection && self.runtime_profile_matches_selection(),
                                        egui::Button::new("Start profile"),
                                    )
                                    .clicked()
                                {
                                    self.run("profile-start", None, ctx);
                                }
                                if ui
                                    .add_enabled(
                                        has_saved_selection && self.runtime_profiles_loaded,
                                        egui::Button::new("Stop profile-owned services"),
                                    )
                                    .clicked()
                                {
                                    self.run("profile-stop", None, ctx);
                                }
                                if ui
                                    .add_enabled(
                                        has_saved_selection
                                            && self.runtime_profiles_loaded
                                            && self.managed_profiles_loaded
                                            && !runtime_has_recipe_reference,
                                        egui::Button::new("Delete runtime profile"),
                                    )
                                    .clicked()
                                {
                                    let selected_profile = self.runtime_profiles.get(self.runtime_selected);
                                    let name = selected_profile
                                        .and_then(|profile| profile["name"].as_str())
                                        .unwrap_or("selected runtime profile")
                                        .to_owned();
                                    let id = selected_profile
                                        .and_then(|profile| profile["id"].as_str())
                                        .unwrap_or("unknown ID")
                                        .to_owned();
                                    self.confirm_delete = Some((
                                        "profile-delete".into(),
                                        name,
                                        id,
                                        !self.runtime_profile_matches_selection(),
                                    ));
                                }
                            });
                            if runtime_has_recipe_reference {
                                ui.weak("Update or delete recipes that reference this runtime profile first.");
                            } else if !self.runtime_profiles_loaded || !self.managed_profiles_loaded {
                                ui.weak("Refresh profiles before deleting; runtime and recipe dependency data is not current.");
                            }
                            ui.separator();
                            ui.heading("SurrealDB shared workspace users");
                            ui.label(format!("Local service status: {}", self.runtime_surreal_status));
                            field(ui, "Database user name", &mut self.surreal_username);
                            ui.label("Database user password (16–256 characters; remember it to renew the 30-day token)");
                            ui.add(egui::TextEdit::singleline(&mut self.surreal_password).password(true).desired_width(f32::INFINITY));
                            ui.horizontal_wrapped(|ui| {
                                if ui.add_enabled(self.runtime_surreal_status == "running", egui::Button::new("Create or renew user token and copy it")).clicked() {
                                    self.run("surrealdb-provision-user", None, ctx);
                                }
                                if ui.button("Check SurrealDB status").clicked() { self.run("status", Some("surrealdb"), ctx); }
                            });
                            ui.weak(concat!(
                                "Each collaborator gets a separate database user token. Tokens last 30 days; use the same ",
                                "username and password to renew one. Paste each token into RabbitHole’s Shared Database ",
                                "setup; it is stored in that VS Code user’s SecretStorage. Database users share this ",
                                "selected database’s workspace records."
                            ));
                            ui.separator();
                            ui.heading("Profile library and recipes");
                            ui.label(concat!(
                                "Manage resource profiles, Agent Configuration profiles, and recipes as JSON documents. ",
                                "Recipes select a workflow from a saved resource profile. Saving a recipe does not ",
                                "start its services."
                            ));
                            if !self.managed_profiles_loaded {
                                ui.colored_label(
                                    egui::Color32::from_rgb(170, 96, 22),
                                    "Refresh the profile library before saving so existing IDs and recipe references can be checked.",
                                );
                            }
                            ui.horizontal_wrapped(|ui| {
                                let mut navigation = None;
                                let previous_kind = self.managed_profile_kind.clone();
                                let kind_label = match self.managed_profile_kind.as_str() {
                                    "agentConfiguration" => "Agent Configuration profile",
                                    "recipe" => "Recipe",
                                    _ => "Resource profile",
                                };
                                egui::ComboBox::from_label("Document type")
                                    .selected_text(kind_label)
                                    .show_ui(ui, |ui| {
                                        ui.selectable_value(&mut self.managed_profile_kind, "resource".into(), "Resource profile");
                                        ui.selectable_value(&mut self.managed_profile_kind, "agentConfiguration".into(), "Agent Configuration profile");
                                        ui.selectable_value(&mut self.managed_profile_kind, "recipe".into(), "Recipe");
                                    });
                                if previous_kind != self.managed_profile_kind {
                                    navigation = Some(ManagedNavigation::Kind(self.managed_profile_kind.clone()));
                                    self.managed_profile_kind = previous_kind;
                                }
                                let choices: Vec<usize> = self.managed_profiles.iter()
                                    .enumerate()
                                    .filter(|(_, item)| item["kind"] == self.managed_profile_kind)
                                    .map(|(index, _)| index)
                                    .collect();
                                let current = self.managed_profiles.get(self.managed_selected)
                                    .filter(|item| item["kind"] == self.managed_profile_kind)
                                    .map(|item| format!(
                                        "{} · {}",
                                        item["profile"]["name"].as_str().unwrap_or("Unnamed"),
                                        item["profile"]["id"].as_str().unwrap_or("unknown ID"),
                                    ))
                                    .unwrap_or_else(|| "New document".into());
                                let mut selected = None;
                                egui::ComboBox::from_label("Saved document")
                                    .selected_text(current)
                                    .show_ui(ui, |ui| {
                                        for index in &choices {
                                            let item = &self.managed_profiles[*index];
                                            let name = item["profile"]["name"].as_str().unwrap_or("Unnamed");
                                            let id = item["profile"]["id"].as_str().unwrap_or("unknown ID");
                                            let label = format!("{name} · {id}");
                                            if ui.selectable_label(*index == self.managed_selected, label).clicked()
                                                && *index != self.managed_selected
                                            {
                                                selected = Some(*index);
                                            }
                                        }
                                    });
                                if let Some(index) = selected { navigation = Some(ManagedNavigation::Select(index)); }
                                if ui.button("Refresh library").clicked() { navigation = Some(ManagedNavigation::Refresh); }
                                if ui.button("New document").clicked() {
                                    navigation = Some(ManagedNavigation::New);
                                }
                                if let Some(navigation) = navigation {
                                    if self.managed_profile_is_dirty()
                                        && !matches!(&navigation, ManagedNavigation::Refresh)
                                    {
                                        self.pending_profile_navigation = Some(PendingProfileNavigation::Managed(navigation));
                                    } else {
                                        self.apply_managed_navigation(navigation, ctx);
                                    }
                                }
                            });
                            let document_state = if self.managed_profiles.get(self.managed_selected)
                                .is_some_and(|item| item["kind"] == self.managed_profile_kind)
                            {
                                if self.managed_profile_matches_selection() {
                                    "Saved document · no unsaved changes"
                                } else {
                                    "Saved document · unsaved changes"
                                }
                            } else {
                                "New document · not saved"
                            };
                            ui.weak(document_state);
                            ui.add(egui::TextEdit::multiline(&mut self.managed_profile_document).desired_rows(12).desired_width(f32::INFINITY).code_editor());
                            let managed_document = serde_json::from_str::<Value>(
                                &self.managed_profile_document,
                            )
                            .ok()
                            .filter(|document| document.is_object());
                            let managed_document_valid = managed_document.is_some();
                            let expected_format = match self.managed_profile_kind.as_str() {
                                "agentConfiguration" => "rabbithole-agent-profile/v1",
                                "recipe" => "rabbithole-profile-recipe/v1",
                                _ => "rabbithole-resource-profile/v1",
                            };
                            let managed_profile_format_valid = managed_document.as_ref()
                                .is_some_and(|document| document["format"] == expected_format);
                            let managed_profile_id = managed_document.as_ref()
                                .and_then(|document| document["id"].as_str().map(str::to_owned));
                            let managed_profile_id_valid = managed_profile_id.as_deref()
                                .is_some_and(|id| managed_profile_id_is_valid(&self.managed_profile_kind, id));
                            let managed_profile_name_valid = managed_document.as_ref()
                                .and_then(|document| document["name"].as_str())
                                .is_some_and(|name| !name.trim().is_empty() && name.chars().count() <= 120);
                            let selected_managed_id = self.managed_profiles.get(self.managed_selected)
                                .filter(|item| item["kind"] == self.managed_profile_kind)
                                .and_then(|item| item["profile"]["id"].as_str().map(str::to_owned));
                            let managed_id_case_conflict = managed_profile_id.as_ref().is_some_and(|target_id| {
                                self.managed_profiles.iter().any(|item| {
                                    item["kind"] == self.managed_profile_kind
                                        && item["profile"]["id"].as_str().is_some_and(|existing_id| {
                                            existing_id.eq_ignore_ascii_case(target_id)
                                                && existing_id != target_id.as_str()
                                        })
                                })
                            });
                            let managed_id_collision = managed_profile_id.as_ref().and_then(|target_id| {
                                self.managed_profiles.iter()
                                    .find(|item| {
                                        item["kind"] == self.managed_profile_kind
                                            && item["profile"]["id"].as_str() == Some(target_id.as_str())
                                            && selected_managed_id.as_deref() != Some(target_id.as_str())
                                    })
                                    .map(|item| item["profile"]["name"].as_str().unwrap_or("saved profile").to_owned())
                            });
                            let managed_target_exists = managed_profile_id.as_ref().is_some_and(|target_id| {
                                self.managed_profiles.iter().any(|item| {
                                    item["kind"] == self.managed_profile_kind
                                        && item["profile"]["id"].as_str().is_some_and(|existing_id| {
                                            existing_id.eq_ignore_ascii_case(target_id)
                                        })
                                })
                            });
                            if selected_managed_id.as_ref().zip(managed_profile_id.as_ref())
                                .is_some_and(|(selected_id, target_id)| selected_id != target_id)
                                && !managed_target_exists
                            {
                                ui.weak("Saving with a different ID creates a separate document; the current saved document remains.");
                            }
                            let recipe_references_valid = self.managed_profile_kind != "recipe"
                                || managed_document.as_ref()
                                    .is_some_and(|recipe| self.recipe_references_available(recipe));
                            let recipe_mcp_servers_valid = self.managed_profile_kind != "recipe"
                                || managed_document.as_ref().is_some_and(|recipe| {
                                    recipe.get("mcpServers").is_none_or(|servers| {
                                        servers.as_array().is_some_and(|servers| {
                                            servers.len() <= 2
                                                && servers.iter().all(|server| server.as_str().is_some_and(|id| {
                                                    matches!(id, "suite-code-hosting" | "suite-task-trackers")
                                                }))
                                                && servers.iter().enumerate().all(|(index, server)| {
                                                    !servers[..index].contains(server)
                                                })
                                        })
                                    })
                                });
                            if !managed_document_valid {
                                ui.colored_label(
                                    egui::Color32::from_rgb(170, 48, 54),
                                    "Enter a valid JSON object before saving.",
                                );
                            }
                            if !managed_profile_format_valid {
                                ui.colored_label(
                                    egui::Color32::from_rgb(170, 48, 54),
                                    format!("Set the format to {expected_format} for this document type."),
                                );
                            }
                            if !managed_profile_id_valid {
                                ui.colored_label(
                                    egui::Color32::from_rgb(170, 48, 54),
                                    "Enter an ID that matches the selected document type before saving.",
                                );
                            }
                            if !managed_profile_name_valid {
                                ui.colored_label(
                                    egui::Color32::from_rgb(170, 48, 54),
                                    "Enter a display name of 1–120 characters.",
                                );
                            }
                            if managed_id_case_conflict {
                                ui.colored_label(
                                    egui::Color32::from_rgb(170, 48, 54),
                                    "This ID differs only by letter case from another saved document.",
                                );
                            }
                            if self.managed_profile_kind == "recipe" && !recipe_references_valid {
                                ui.weak("Choose a saved resource workflow, Agent Configuration profile, and runtime profile below.");
                            }
                            if self.managed_profile_kind == "recipe" && !recipe_mcp_servers_valid {
                                ui.colored_label(
                                    egui::Color32::from_rgb(170, 48, 54),
                                    "Use each supported first-party MCP server ID at most once.",
                                );
                            }
                            ui.horizontal_wrapped(|ui| {
                                if ui
                                    .add_enabled(
                                        managed_document_valid
                                            && self.managed_profiles_loaded
                                            && managed_profile_id_valid
                                            && managed_profile_name_valid
                                            && managed_profile_format_valid
                                            && recipe_references_valid
                                            && recipe_mcp_servers_valid
                                            && !managed_id_case_conflict,
                                        egui::Button::new("Save profile or recipe"),
                                    )
                                    .clicked()
                                {
                                    let action = if self.managed_profile_kind == "recipe" {
                                        "recipe-save"
                                    } else {
                                        "managed-profile-save"
                                    };
                                    if let (Some(name), Some(id)) = (
                                        managed_id_collision.clone(),
                                        managed_profile_id.clone(),
                                    ) {
                                        self.confirm_profile_replace = Some((action.into(), name, id));
                                    } else {
                                        self.run(action, None, ctx);
                                    }
                                }
                                let has_saved_selection = self.managed_profiles.get(self.managed_selected)
                                    .is_some_and(|item| item["kind"] == self.managed_profile_kind);
                                let deletable_document_id = self.managed_profiles.get(self.managed_selected)
                                    .filter(|item| item["kind"] == self.managed_profile_kind)
                                    .and_then(|item| item["profile"]["id"].as_str());
                                let managed_profile_has_recipe_reference = deletable_document_id.is_some_and(|profile_id| {
                                    self.managed_profile_kind != "recipe"
                                        && self.managed_profiles.iter().any(|item| {
                                            item["kind"] == "recipe"
                                                && match self.managed_profile_kind.as_str() {
                                                    "resource" => item["profile"]["profiles"]["resource"].as_str() == Some(profile_id),
                                                    "agentConfiguration" => item["profile"]["profiles"]["agentConfiguration"].as_str() == Some(profile_id),
                                                    _ => false,
                                                }
                                        })
                                });
                                if ui.add_enabled(
                                    has_saved_selection && !managed_profile_has_recipe_reference,
                                    egui::Button::new("Delete selected"),
                                ).clicked() {
                                    let name = self.managed_profiles
                                        .get(self.managed_selected)
                                        .filter(|item| item["kind"] == self.managed_profile_kind)
                                        .and_then(|item| item["profile"]["name"].as_str())
                                        .unwrap_or("selected document")
                                        .to_owned();
                                    let id = self.managed_profiles
                                        .get(self.managed_selected)
                                        .filter(|item| item["kind"] == self.managed_profile_kind)
                                        .and_then(|item| item["profile"]["id"].as_str())
                                        .unwrap_or("unknown ID")
                                        .to_owned();
                                    let action = if self.managed_profile_kind == "recipe" {
                                        "recipe-delete"
                                    } else {
                                        "managed-profile-delete"
                                    };
                                    self.confirm_delete = Some((
                                        action.into(),
                                        name,
                                        id,
                                        !self.managed_profile_matches_selection(),
                                    ));
                                }
                                if managed_profile_has_recipe_reference {
                                    ui.weak("Update or delete recipes that reference this profile first.");
                                }
                            });
                            if self.managed_profile_kind == "recipe" {
                                if let Ok(mut document) = serde_json::from_str::<Value>(&self.managed_profile_document) {
                                    ui.separator();
                                    ui.label("Recipe profiles");
                                    if document["profiles"].is_object() {
                                        let mut changed = false;
                                        let mut resource_id = document["profiles"]["resource"]
                                            .as_str()
                                            .unwrap_or_default()
                                            .to_owned();
                                        let current_resource_label = self.managed_profiles.iter()
                                            .find(|item| item["kind"] == "resource" && item["profile"]["id"] == resource_id)
                                            .map(|item| format!(
                                                "{} · {}",
                                                item["profile"]["name"].as_str().unwrap_or("Unnamed resource profile"),
                                                resource_id,
                                            ))
                                            .unwrap_or_else(|| "Choose resource profile".into());
                                        egui::ComboBox::from_label("Resource profile")
                                            .selected_text(current_resource_label)
                                            .show_ui(ui, |ui| {
                                                for item in self.managed_profiles.iter().filter(|item| item["kind"] == "resource") {
                                                    if let (Some(id), Some(name)) = (item["profile"]["id"].as_str(), item["profile"]["name"].as_str()) {
                                                        let label = format!("{name} · {id}");
                                                        changed |= ui.selectable_value(&mut resource_id, id.to_owned(), label).changed();
                                                    }
                                                }
                                            });

                                        let workflows: Vec<(String, String)> = self.managed_profiles.iter()
                                            .find(|item| item["kind"] == "resource" && item["profile"]["id"] == resource_id)
                                            .and_then(|item| item["profile"]["workflows"].as_array())
                                            .into_iter()
                                            .flatten()
                                            .filter_map(|workflow| {
                                                Some((
                                                    workflow["id"].as_str()?.to_owned(),
                                                    workflow["description"]
                                                        .as_str()
                                                        .unwrap_or_default()
                                                        .to_owned(),
                                                ))
                                            })
                                            .collect();
                                        let mut workflow_id = document["profiles"]["workflow"]
                                            .as_str()
                                            .unwrap_or_default()
                                            .to_owned();
                                        let workflow_available = workflows.iter().any(|(id, _)| id == &workflow_id);
                                        let workflow_label = workflows.iter()
                                            .find(|(id, _)| id == &workflow_id)
                                            .map(|(id, description)| {
                                                if description.is_empty() {
                                                    id.clone()
                                                } else {
                                                    format!("{id} · {description}")
                                                }
                                            })
                                            .unwrap_or_else(|| "Choose workflow".into());
                                        egui::ComboBox::from_label("Workflow")
                                            .selected_text(workflow_label)
                                            .show_ui(ui, |ui| {
                                                for (id, description) in &workflows {
                                                    let label = if description.is_empty() { id.clone() } else { format!("{id} · {description}") };
                                                    changed |= ui.selectable_value(&mut workflow_id, id.clone(), label).changed();
                                                }
                                            });
                                        let workflow_available = workflows.iter().any(|(id, _)| id == &workflow_id);
                                        if !workflow_id.is_empty() && !workflow_available {
                                            ui.colored_label(
                                                egui::Color32::from_rgb(170, 96, 22),
                                                "The current workflow is not in this resource profile. Choose a replacement.",
                                            );
                                        }

                                        let mut agent_id = document["profiles"]["agentConfiguration"]
                                            .as_str()
                                            .unwrap_or_default()
                                            .to_owned();
                                        let agent_label = self.managed_profiles.iter()
                                            .find(|item| item["kind"] == "agentConfiguration" && item["profile"]["id"] == agent_id)
                                            .map(|item| format!(
                                                "{} · {}",
                                                item["profile"]["name"].as_str().unwrap_or("Unnamed Agent Configuration profile"),
                                                agent_id,
                                            ))
                                            .unwrap_or_else(|| "Choose Agent Configuration profile".into());
                                        egui::ComboBox::from_label("Agent Configuration profile")
                                            .selected_text(agent_label)
                                            .show_ui(ui, |ui| {
                                                for item in self.managed_profiles.iter().filter(|item| item["kind"] == "agentConfiguration") {
                                                    if let (Some(id), Some(name)) = (item["profile"]["id"].as_str(), item["profile"]["name"].as_str()) {
                                                        let label = format!("{name} · {id}");
                                                        changed |= ui.selectable_value(&mut agent_id, id.to_owned(), label).changed();
                                                    }
                                                }
                                            });

                                        let mut runtime_id = document["profiles"]["runtime"]
                                            .as_str()
                                            .unwrap_or_default()
                                            .to_owned();
                                        let runtime_label = self.runtime_profiles.iter()
                                            .find(|profile| profile["id"] == runtime_id)
                                            .map(|profile| format!(
                                                "{} · {}",
                                                profile["name"].as_str().unwrap_or("Unnamed runtime profile"),
                                                runtime_id,
                                            ))
                                            .unwrap_or_else(|| "Choose runtime profile".into());
                                        egui::ComboBox::from_label("Runtime profile")
                                            .selected_text(runtime_label)
                                            .show_ui(ui, |ui| {
                                                for profile in &self.runtime_profiles {
                                                    if let (Some(id), Some(name)) = (profile["id"].as_str(), profile["name"].as_str()) {
                                                        let label = format!("{name} · {id}");
                                                        changed |= ui.selectable_value(&mut runtime_id, id.to_owned(), label).changed();
                                                    }
                                                }
                                            });

                                        if changed {
                                            document["profiles"]["resource"] = Value::String(resource_id);
                                            document["profiles"]["workflow"] = Value::String(workflow_id);
                                            document["profiles"]["agentConfiguration"] = Value::String(agent_id);
                                            document["profiles"]["runtime"] = Value::String(runtime_id);
                                            self.managed_profile_document = serde_json::to_string_pretty(&document)
                                                .unwrap_or(self.managed_profile_document.clone());
                                        }
                                    } else {
                                        ui.weak("Set the recipe profiles field to an object before using these selectors.");
                                    }
                                }
                                let has_resources = self.managed_profiles.iter().any(|item| {
                                    item["kind"] == "resource"
                                        && item["profile"]["workflows"]
                                            .as_array()
                                            .is_some_and(|workflows| !workflows.is_empty())
                                });
                                if !has_resources { ui.weak("Save a resource profile with at least one workflow to use it in a recipe."); }
                                let has_agent_profiles = self.managed_profiles.iter()
                                    .any(|item| item["kind"] == "agentConfiguration");
                                if !has_agent_profiles { ui.weak("Save an Agent Configuration profile to use it in a recipe."); }
                                if self.runtime_profiles.is_empty() { ui.weak("Save a runtime profile to use it in a recipe."); }
                                ui.separator();
                                ui.label("First-party MCP servers");
                                if let Some(mut document) = serde_json::from_str::<Value>(&self.managed_profile_document)
                                    .ok()
                                    .filter(|document| document.is_object())
                                {
                                    let current = document["mcpServers"].as_array().cloned().unwrap_or_default();
                                    let mut code_hosting = current.iter().any(|id| id == "suite-code-hosting");
                                    let mut task_trackers = current.iter().any(|id| id == "suite-task-trackers");
                                    let mut changed = ui.checkbox(&mut code_hosting, "Read-only code hosting (GitHub.com / GitLab.com)").changed();
                                    changed |= ui.checkbox(&mut task_trackers, "Task trackers (provider token per tool call)").changed();
                                    if changed {
                                        let mut selected = Vec::new();
                                        if code_hosting { selected.push(Value::String("suite-code-hosting".into())); }
                                        if task_trackers { selected.push(Value::String("suite-task-trackers".into())); }
                                        document["mcpServers"] = Value::Array(selected);
                                        self.managed_profile_document = serde_json::to_string_pretty(&document)
                                            .unwrap_or(self.managed_profile_document.clone());
                                    }
                                }
                                let recipe_has_mcp = self.managed_profile_kind == "recipe"
                                    && self.managed_profile_matches_selection()
                                    && serde_json::from_str::<Value>(&self.managed_profile_document).ok()
                                        .and_then(|recipe| recipe["mcpServers"].as_array().cloned())
                                        .is_some_and(|servers| !servers.is_empty());
                                ui.horizontal_wrapped(|ui| {
                                    if ui.add_enabled(recipe_has_mcp, egui::Button::new("Start recipe MCP servers")).clicked() {
                                        self.run("recipe-mcp-start", None, ctx);
                                    }
                                });
                                ui.weak(concat!(
                                    "Recipe MCP IDs are restricted to first-party servers. Their local binaries must be built first; ",
                                    "connection metadata and credentials stay in VS Code SecretStorage. Stdio servers run as your ",
                                    "operating-system user when the extension discovers tools or handles a tool call."
                                ));
                            }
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
        if let Some(pending_navigation) = self.pending_profile_navigation.clone() {
            let mut discard = false;
            let mut keep = false;
            let (title, description) = match &pending_navigation {
                PendingProfileNavigation::Managed(_) => (
                    "Discard unsaved document edits?",
                    "Continuing will replace the profile or recipe JSON currently in the editor.",
                ),
                PendingProfileNavigation::Runtime(_) => (
                    "Discard unsaved runtime profile changes?",
                    "Continuing will replace the runtime profile currently shown in the editor.",
                ),
            };
            egui::Modal::new(egui::Id::new("confirm-profile-navigation")).show(ctx, |ui| {
                ui.heading(title);
                ui.label(description);
                ui.horizontal(|ui| {
                    if ui.button("Keep editing").clicked() { keep = true; }
                    if ui.button("Discard and continue").clicked() { discard = true; }
                });
            });
            if keep {
                self.pending_profile_navigation = None;
            } else if discard {
                if let Some(navigation) = self.pending_profile_navigation.take() {
                    match navigation {
                        PendingProfileNavigation::Managed(navigation) => {
                            self.apply_managed_navigation(navigation, ctx);
                        }
                        PendingProfileNavigation::Runtime(navigation) => {
                            self.apply_runtime_navigation(navigation);
                        }
                    }
                }
            }
        }
        if let Some((action, name, id)) = self.confirm_profile_replace.clone() {
            let mut replace = false;
            let mut cancel = false;
            let profile_type = match action.as_str() {
                "profile-save" => "runtime profile",
                "recipe-save" => "recipe",
                _ => "profile",
            };
            let replacement_effect = if action == "recipe-save" {
                "Saving will replace the existing recipe file."
            } else {
                "Saving will replace that file's contents. Recipes that reference this ID will continue to use the replacement."
            };
            egui::Modal::new(egui::Id::new("confirm-profile-replace")).show(ctx, |ui| {
                ui.heading(format!("Replace saved {profile_type} ‘{name}’?"));
                ui.label(format!("The ID {id} is already used by another saved document."));
                ui.colored_label(egui::Color32::from_rgb(170, 96, 24), replacement_effect);
                ui.horizontal(|ui| {
                    if ui.button("Cancel").clicked() { cancel = true; }
                    if ui.button("Replace existing file").clicked() { replace = true; }
                });
            });
            if cancel {
                self.confirm_profile_replace = None;
            } else if replace {
                self.confirm_profile_replace = None;
                self.run(&action, None, ctx);
            }
        }
        if let Some((name, id)) = self.confirm_provider_delete.clone() {
            let mut remove = false;
            let mut cancel = false;
            egui::Modal::new(egui::Id::new("confirm-provider-profile-removal")).show(ctx, |ui| {
                ui.heading(format!("Remove provider profile ‘{name}’ ({id})?"));
                ui.label("This removes the profile and its key from the unsaved configuration draft.");
                ui.weak("Save the configuration afterward to persist the removal.");
                ui.horizontal(|ui| {
                    if ui.button("Cancel").clicked() { cancel = true; }
                    if ui.button("Remove from draft").clicked() { remove = true; }
                });
            });
            if cancel {
                self.confirm_provider_delete = None;
            } else if remove {
                self.confirm_provider_delete = None;
                if let Some(index) = self.profiles.iter().position(|profile| profile["id"] == id) {
                    self.profiles.remove(index);
                    self.selected = self.selected.min(self.profiles.len().saturating_sub(1));
                    self.keep_key = self.profiles[self.selected]["hasKey"].as_bool().unwrap_or(false);
                    self.key.clear();
                    self.status = "Provider profile removed from the draft. Save the configuration to persist it.".into();
                }
            }
        }
        if let Some((action, name, id, has_unsaved_edits)) = self.confirm_delete.clone() {
            let mut confirmed = false;
            let mut canceled = false;
            let profile_type = match action.as_str() {
                "profile-delete" => "runtime profile",
                "recipe-delete" => "recipe",
                _ => "profile",
            };
            egui::Modal::new(egui::Id::new("confirm-delete-profile")).show(ctx, |ui| {
                ui.heading(if has_unsaved_edits {
                    format!("Delete {profile_type} ‘{name}’ ({id}) and discard unsaved edits?")
                } else {
                    format!("Delete {profile_type} ‘{name}’ ({id})?")
                });
                ui.label("This permanently removes the saved file from the repository profiles folder.");
                if has_unsaved_edits {
                    ui.colored_label(
                        egui::Color32::from_rgb(170, 96, 24),
                        "The unsaved changes in the editor will also be discarded.",
                    );
                }
                ui.horizontal(|ui| {
                    if ui.button("Cancel").clicked() {
                        canceled = true;
                    }
                    if ui.button("Delete permanently").clicked() {
                        confirmed = true;
                    }
                });
            });
            if canceled {
                self.confirm_delete = None;
            } else if confirmed {
                self.confirm_delete = None;
                self.run(&action, None, ctx);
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
        assert!(PathTarget::Archive.accepts(Path::new("backup.age")));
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
