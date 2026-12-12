//! Ratatui workbench for the six RabbitHole VS Code webview areas.
//!
//! The UI delegates actions to the existing Node.js RabbitHole CLI. It does not
//! duplicate its provider, approval, storage, or workspace-operation logic.

use crossterm::event::{self, Event, KeyCode, KeyEvent, KeyEventKind, KeyModifiers};
use ratatui::layout::{Constraint, Direction, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span, Text};
use ratatui::widgets::{Block, Borders, Clear, List, ListItem, ListState, Paragraph, Wrap};
use std::env;
use std::io;
use std::path::PathBuf;
use std::process::{Command, ExitStatus};

const ACCENT: Color = Color::Rgb(103, 166, 255);
const MUTED: Color = Color::Rgb(145, 158, 180);
const SURFACE: Color = Color::Rgb(27, 34, 48);
const SELECTED: Color = Color::Rgb(42, 62, 91);

#[derive(Clone, Copy)]
enum InputKind {
    OneValue,
    Arguments,
}

#[derive(Clone, Copy)]
struct Action {
    title: &'static str,
    description: &'static str,
    command: &'static [&'static str],
    prompt: Option<&'static str>,
    input_kind: InputKind,
}

const CHAT_ACTIONS: &[Action] = &[
    Action {
        title: "Start a Build run",
        description: "Start a coding session with the CLI's normal permission review.",
        command: &["run", "--goal"],
        prompt: Some("Describe the goal"),
        input_kind: InputKind::OneValue,
    },
    Action {
        title: "Resume a session",
        description: "Resume a paused saved session. The CLI will request its normal approval.",
        command: &["resume"],
        prompt: Some("Session ID"),
        input_kind: InputKind::OneValue,
    },
    Action {
        title: "Browse saved sessions",
        description: "List sessions saved for this workspace.",
        command: &["sessions"],
        prompt: None,
        input_kind: InputKind::Arguments,
    },
    Action {
        title: "Review a saved session",
        description: "Ask the configured no-tools reviewer to inspect bounded session evidence.",
        command: &["review"],
        prompt: Some("Session ID"),
        input_kind: InputKind::OneValue,
    },
    Action {
        title: "Inspect changed-file receipt",
        description: "Show files changed by a particular native session.",
        command: &["changes"],
        prompt: Some("Session ID"),
        input_kind: InputKind::OneValue,
    },
    Action {
        title: "Inspect compact model history",
        description: "Preview the model-facing history for a saved session.",
        command: &["context"],
        prompt: Some("Session ID"),
        input_kind: InputKind::OneValue,
    },
    Action {
        title: "Inspect workspace tools",
        description: "Show tools available to the headless agent host.",
        command: &["tools"],
        prompt: None,
        input_kind: InputKind::Arguments,
    },
];

const RESOURCE_ACTIONS: &[Action] = &[
    Action {
        title: "Browse Agent Resources",
        description:
            "List workspace and global personas, skills, workflows, tools, and source locations.",
        command: &["resources", "list"],
        prompt: None,
        input_kind: InputKind::Arguments,
    },
    Action {
        title: "Browse agent personas",
        description: "List local persona files.",
        command: &["agents", "list"],
        prompt: None,
        input_kind: InputKind::Arguments,
    },
    Action {
        title: "Browse skills",
        description: "List local skill resources.",
        command: &["skills", "list"],
        prompt: None,
        input_kind: InputKind::Arguments,
    },
    Action {
        title: "Browse reusable tools",
        description: "List tools discoverable by the CLI host.",
        command: &["tools"],
        prompt: None,
        input_kind: InputKind::Arguments,
    },
    Action {
        title: "Browse workflows",
        description: "List native and n8n workflow resources.",
        command: &["workflows", "list"],
        prompt: None,
        input_kind: InputKind::Arguments,
    },
];

const WORKFLOW_ACTIONS: &[Action] = &[
    Action {
        title: "Open workflow catalog",
        description: "List saved native and n8n workflows before editing or running one.",
        command: &["workflows", "list"],
        prompt: None,
        input_kind: InputKind::Arguments,
    },
    Action {
        title: "Validate a workflow",
        description:
            "Check a saved graph and show structural errors, warnings, and dependency layers.",
        command: &["workflows", "validate"],
        prompt: Some("Workflow ID"),
        input_kind: InputKind::OneValue,
    },
    Action {
        title: "Draft a workflow prompt",
        description: "Create a reviewable prompt from a saved workflow.",
        command: &["workflows", "prompt"],
        prompt: Some("Workflow ID"),
        input_kind: InputKind::OneValue,
    },
    Action {
        title: "Run workflow through local relay",
        description:
            "Run a saved deterministic native workflow through the configured loopback relay.",
        command: &["workflows", "run-relay"],
        prompt: Some("Workflow ID and options, e.g. my-flow --input values.json"),
        input_kind: InputKind::Arguments,
    },
    Action {
        title: "Export a workflow",
        description: "Export a saved workflow to a new JSON file.",
        command: &["workflows", "export"],
        prompt: Some("Workflow ID and options, e.g. my-flow --output flow.json"),
        input_kind: InputKind::Arguments,
    },
];

const PROFILE_ACTIONS: &[Action] = &[
    Action {
        title: "Draft an Agent Profile",
        description:
            "Generate a tool-free profile draft using the Research & RAG route or primary provider.",
        command: &["profile", "draft", "--goal"],
        prompt: Some("Describe the profile intent"),
        input_kind: InputKind::OneValue,
    },
    Action {
        title: "Read a profile",
        description: "Inspect a portable Agent Profile JSON file.",
        command: &["profile", "read"],
        prompt: Some("Profile file path"),
        input_kind: InputKind::OneValue,
    },
    Action {
        title: "Validate a profile",
        description: "Validate a portable Agent Profile JSON file.",
        command: &["profile", "validate"],
        prompt: Some("Profile file path"),
        input_kind: InputKind::OneValue,
    },
    Action {
        title: "Create a blank profile",
        description: "Create a new profile file. Supply ID, quoted name, and --output PATH.",
        command: &["profile", "new"],
        prompt: Some(
            "Arguments, e.g. maintenance \"Repository maintenance\" --output maintenance.json",
        ),
        input_kind: InputKind::Arguments,
    },
    Action {
        title: "Edit a profile",
        description: "Apply a bounded JSON patch to a profile and write the result to a new file.",
        command: &["profile", "edit"],
        prompt: Some("Arguments, e.g. input.json patch.json --output revised.json"),
        input_kind: InputKind::Arguments,
    },
];

const MULTIPLEXER_ACTIONS: &[Action] = &[
    Action {
        title: "Open task board",
        description: "List board tasks, statuses, and the current revision.",
        command: &["multiplexer", "list"],
        prompt: None,
        input_kind: InputKind::Arguments,
    },
    Action {
        title: "Plan a team flow",
        description: "Draft an inert task flow for review; planning does not start task execution.",
        command: &["multiplexer", "plan"],
        prompt: Some("Arguments, e.g. --goal \"Implement the feature\" --output plan.json"),
        input_kind: InputKind::Arguments,
    },
    Action {
        title: "Run a task",
        description: "Run one queued task through the configured Multiplexer executor.",
        command: &["multiplexer", "run"],
        prompt: Some("Task ID and options"),
        input_kind: InputKind::Arguments,
    },
    Action {
        title: "Run ready queue",
        description:
            "Run eligible queued tasks. Include the current --expected-revision from the board.",
        command: &["multiplexer", "run-queue"],
        prompt: Some("Options, e.g. --expected-revision REVISION"),
        input_kind: InputKind::Arguments,
    },
    Action {
        title: "Inspect task worktrees",
        description: "List task worktree status and setup receipts.",
        command: &["multiplexer", "worktree", "list"],
        prompt: None,
        input_kind: InputKind::Arguments,
    },
    Action {
        title: "Review tracker sync",
        description:
            "Import or refresh external tracker issues as drafts after reviewing a source file.",
        command: &["multiplexer", "tracker", "sync"],
        prompt: Some("Options, e.g. --input tracker-source.json --expected-revision REVISION"),
        input_kind: InputKind::Arguments,
    },
];

const RAG_ACTIONS: &[Action] = &[
    Action { title: "Browse retrieval profiles", description: "List locally configured provider profiles. Credentials remain in the CLI's private RAG store.", command: &["rag", "profiles", "list"], prompt: None, input_kind: InputKind::Arguments },
    Action { title: "Browse staged sources", description: "List local documents staged for retrieval indexing.", command: &["rag", "sources", "list"], prompt: None, input_kind: InputKind::Arguments },
    Action { title: "Propose document chunks", description: "Create reviewable chunk proposals from staged sources.", command: &["rag", "sources", "propose"], prompt: None, input_kind: InputKind::Arguments },
    Action { title: "Browse indexing targets", description: "List configured target profiles.", command: &["rag", "targets", "list"], prompt: None, input_kind: InputKind::Arguments },
    Action { title: "Browse indexed records", description: "Inspect records for a configured RAG provider.", command: &["rag", "records", "list"], prompt: Some("Provider ID"), input_kind: InputKind::OneValue },
];

#[derive(Clone, Copy)]
struct View {
    title: &'static str,
    subtitle: &'static str,
    actions: &'static [Action],
}

const VIEWS: &[View] = &[
    View {
        title: "RabbitHole",
        subtitle: "Chat runs, saved sessions, review, and workspace tools",
        actions: CHAT_ACTIONS,
    },
    View {
        title: "Agent Resources",
        subtitle: "Personas, skills, workflows, reusable tools, and resource state",
        actions: RESOURCE_ACTIONS,
    },
    View {
        title: "Workflow Designer",
        subtitle: "Inspect, validate, edit, export, and run workflow graphs",
        actions: WORKFLOW_ACTIONS,
    },
    View {
        title: "Agent Profile",
        subtitle: "Portable ontology, workflow stages, constraints, and profile drafts",
        actions: PROFILE_ACTIONS,
    },
    View {
        title: "Agent Multiplexer",
        subtitle: "Task board, team planning, queues, worktrees, and tracker sync",
        actions: MULTIPLEXER_ACTIONS,
    },
    View {
        title: "RAG Integrations",
        subtitle: "Retrieval profiles, staged sources, chunk proposals, and targets",
        actions: RAG_ACTIONS,
    },
];

struct Config {
    workspace: PathBuf,
    cli: PathBuf,
    node: String,
}

struct App {
    config: Config,
    view: usize,
    action: usize,
    focus_actions: bool,
    input: Option<InputPrompt>,
    help: bool,
    status: String,
}

struct InputPrompt {
    action: Option<Action>,
    label: &'static str,
    value: String,
    kind: InputKind,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let config = parse_config()?;
    let mut app = App {
        config,
        view: 0,
        action: 0,
        focus_actions: false,
        input: None,
        help: false,
        status: String::from("Ready · actions run through the existing RabbitHole CLI"),
    };

    let mut terminal = ratatui::try_init()?;
    loop {
        terminal.draw(|frame| draw(frame, &app))?;
        if let Event::Key(key) = event::read()? {
            if key.kind != KeyEventKind::Press {
                continue;
            }
            if let Some(prompt) = &mut app.input {
                if handle_input(key, prompt) {
                    let prompt = app.input.take().expect("prompt is present");
                    match build_command(&prompt, &app.config) {
                        Ok(Some(mut command)) => {
                            ratatui::try_restore()?;
                            let result = command.status();
                            terminal = ratatui::try_init()?;
                            app.status = command_status(result);
                        }
                        Ok(None) => app.status = String::from("Command cancelled"),
                        Err(error) => app.status = error,
                    }
                }
                continue;
            }
            if handle_key(key, &mut app) {
                match launch_selected(&app) {
                    Launch::Prompt(prompt) => app.input = Some(prompt),
                    Launch::Run(mut command) => {
                        ratatui::try_restore()?;
                        let result = command.status();
                        terminal = ratatui::try_init()?;
                        app.status = command_status(result);
                    }
                    Launch::Error(error) => app.status = error,
                }
            }
            if app.status == "quit" {
                break;
            }
        }
    }
    ratatui::try_restore()?;
    Ok(())
}

enum Launch {
    Prompt(InputPrompt),
    Run(Command),
    Error(String),
}

fn parse_config() -> Result<Config, Box<dyn std::error::Error>> {
    let mut args = env::args().skip(1);
    let mut workspace = env::current_dir()?;
    let source_cli = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../vscode/src/cli.cjs");
    let mut cli = env::var_os("RABBITHOLE_CLI")
        .map(PathBuf::from)
        .unwrap_or(source_cli);
    let mut node = env::var("RABBITHOLE_NODE")
        .or_else(|_| env::var("NODE"))
        .unwrap_or_else(|_| "node".into());

    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--workspace" => workspace = args.next().ok_or("--workspace requires a path")?.into(),
            "--cli" => {
                cli = args
                    .next()
                    .ok_or("--cli requires a path to cli.cjs")?
                    .into()
            }
            "--node" => node = args.next().ok_or("--node requires an executable")?,
            "--help" | "-h" => {
                println!("rabbithole-tui [--workspace PATH] [--cli PATH] [--node EXECUTABLE]\n\nOpens a Ratatui workbench for RabbitHole's six VS Code views. Actions are delegated to the Node.js RabbitHole CLI.\n\nEnvironment: RABBITHOLE_CLI overrides the CLI path; RABBITHOLE_NODE or NODE selects Node.js.");
                std::process::exit(0);
            }
            _ => return Err(format!("Unknown option: {arg}").into()),
        }
    }

    let workspace = workspace.canonicalize()?;
    if !workspace.is_dir() {
        return Err(format!("Workspace is not a directory: {}", workspace.display()).into());
    }
    if !cli.is_absolute() {
        cli = env::current_dir()?.join(cli);
    }
    Ok(Config {
        workspace,
        cli,
        node,
    })
}

fn handle_key(key: KeyEvent, app: &mut App) -> bool {
    if key.modifiers.contains(KeyModifiers::CONTROL) && key.code == KeyCode::Char('c') {
        app.status = String::from("quit");
        return false;
    }
    if app.help && (key.code == KeyCode::Esc || key.code == KeyCode::Char('?')) {
        app.help = false;
        return false;
    }
    match key.code {
        KeyCode::Char('q') | KeyCode::Esc => app.status = String::from("quit"),
        KeyCode::Char('?') => app.help = !app.help,
        KeyCode::Char(':') => {
            app.input = Some(InputPrompt {
                action: None,
                label: "RabbitHole CLI arguments (no shell is used)",
                value: String::new(),
                kind: InputKind::Arguments,
            });
        }
        KeyCode::Tab | KeyCode::Right | KeyCode::Left => app.focus_actions = !app.focus_actions,
        KeyCode::Char(ch @ '1'..='6') => {
            app.view = (ch as usize) - ('1' as usize);
            app.action = 0;
            app.focus_actions = false;
        }
        KeyCode::Up | KeyCode::Char('k') => {
            if app.focus_actions {
                app.action = app.action.saturating_sub(1);
            } else {
                app.view = app.view.saturating_sub(1);
                app.action = 0;
            }
        }
        KeyCode::Down | KeyCode::Char('j') => {
            if app.focus_actions {
                app.action = (app.action + 1).min(VIEWS[app.view].actions.len());
            } else {
                app.view = (app.view + 1).min(VIEWS.len() - 1);
                app.action = 0;
            }
        }
        KeyCode::Enter => {
            if !app.focus_actions {
                app.focus_actions = true;
            } else {
                return true;
            }
        }
        _ => {}
    }
    false
}

fn handle_input(key: KeyEvent, prompt: &mut InputPrompt) -> bool {
    match key.code {
        KeyCode::Esc => {
            prompt.value.clear();
            true
        }
        KeyCode::Enter => true,
        KeyCode::Backspace => {
            prompt.value.pop();
            false
        }
        KeyCode::Char(ch) if !key.modifiers.contains(KeyModifiers::CONTROL) => {
            prompt.value.push(ch);
            false
        }
        _ => false,
    }
}

fn launch_selected(app: &App) -> Launch {
    if app.action == VIEWS[app.view].actions.len() {
        return Launch::Prompt(InputPrompt {
            action: None,
            label: "RabbitHole CLI arguments (for example: workflows list)",
            value: String::new(),
            kind: InputKind::Arguments,
        });
    }
    let action = VIEWS[app.view].actions[app.action];
    match action.prompt {
        Some(label) => Launch::Prompt(InputPrompt {
            action: Some(action),
            label,
            value: String::new(),
            kind: action.input_kind,
        }),
        None => match create_command(
            action.command.iter().copied().map(String::from).collect(),
            &app.config,
        ) {
            Ok(command) => Launch::Run(command),
            Err(error) => Launch::Error(error),
        },
    }
}

fn build_command(prompt: &InputPrompt, config: &Config) -> Result<Option<Command>, String> {
    let input = prompt.value.trim();
    if input.is_empty() {
        return Ok(None);
    }
    let mut args: Vec<String> = prompt
        .action
        .map(|action| {
            action
                .command
                .iter()
                .map(|arg| (*arg).to_string())
                .collect()
        })
        .unwrap_or_default();
    match prompt.kind {
        InputKind::OneValue => args.push(input.to_string()),
        InputKind::Arguments => args.extend(tokenize(input)?),
    }
    if args.is_empty() {
        return Err("Enter at least one RabbitHole CLI argument.".into());
    }
    create_command(args, config).map(Some)
}

fn create_command(args: Vec<String>, config: &Config) -> Result<Command, String> {
    if !config.cli.is_file() {
        return Err(format!(
            "RabbitHole CLI not found at {}. Set RABBITHOLE_CLI or pass --cli PATH.",
            config.cli.display()
        ));
    }
    let mut command = Command::new(&config.node);
    command
        .arg(&config.cli)
        .arg("--workspace")
        .arg(&config.workspace)
        .args(args);
    Ok(command)
}

/// Split a command argument line without invoking a shell or expanding programs.
fn tokenize(input: &str) -> Result<Vec<String>, String> {
    let mut args = Vec::new();
    let mut value = String::new();
    let mut quote = None;
    let mut escaped = false;
    let mut started = false;
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if escaped {
            value.push(ch);
            escaped = false;
            started = true;
        } else if ch == '\\' && quote != Some('\'') {
            let escapes_next = chars
                .peek()
                .is_some_and(|next| next.is_whitespace() || matches!(next, '\\' | '\'' | '"'));
            if escapes_next {
                escaped = true;
            } else {
                value.push(ch);
            }
            started = true;
        } else if let Some(delimiter) = quote {
            if ch == delimiter {
                quote = None;
            } else {
                value.push(ch);
            }
            started = true;
        } else if ch == '\'' || ch == '"' {
            quote = Some(ch);
            started = true;
        } else if ch.is_whitespace() {
            if started {
                args.push(std::mem::take(&mut value));
                started = false;
            }
        } else {
            value.push(ch);
            started = true;
        }
    }
    if quote.is_some() {
        return Err("Close the quoted argument before running the command.".into());
    }
    if started {
        args.push(value);
    }
    Ok(args)
}

fn command_status(result: io::Result<ExitStatus>) -> String {
    match result {
        Ok(status) if status.success() => {
            String::from("Command finished · use navigation to continue")
        }
        Ok(status) => format!("Command exited with {status} · use navigation to continue"),
        Err(error) => format!("Could not start RabbitHole CLI: {error}"),
    }
}

fn draw(frame: &mut ratatui::Frame<'_>, app: &App) {
    let area = frame.area();
    let layout = Layout::default()
        .direction(Direction::Vertical)
        .constraints([
            Constraint::Length(3),
            Constraint::Min(8),
            Constraint::Length(2),
        ])
        .split(area);
    draw_header(frame, layout[0], app);

    let columns = Layout::default()
        .direction(Direction::Horizontal)
        .constraints([Constraint::Percentage(27), Constraint::Percentage(73)])
        .split(layout[1]);
    draw_navigation(frame, columns[0], app);
    draw_content(frame, columns[1], app);
    draw_footer(frame, layout[2], app);

    if let Some(prompt) = &app.input {
        draw_prompt(frame, area, prompt);
    }
    if app.help {
        draw_help(frame, area);
    }
}

fn draw_header(frame: &mut ratatui::Frame<'_>, area: Rect, app: &App) {
    let line = Line::from(vec![
        Span::styled(
            "  RABBIT HOLE  ",
            Style::default()
                .fg(Color::Black)
                .bg(ACCENT)
                .add_modifier(Modifier::BOLD),
        ),
        Span::styled(
            "  Terminal workbench",
            Style::default()
                .fg(Color::White)
                .add_modifier(Modifier::BOLD),
        ),
        Span::styled(
            format!("   {}", app.config.workspace.display()),
            Style::default().fg(MUTED),
        ),
    ]);
    frame.render_widget(
        Paragraph::new(line).block(
            Block::default()
                .borders(Borders::BOTTOM)
                .border_style(Style::default().fg(SURFACE)),
        ),
        area,
    );
}

fn draw_navigation(frame: &mut ratatui::Frame<'_>, area: Rect, app: &App) {
    let items = VIEWS
        .iter()
        .enumerate()
        .map(|(index, view)| {
            let label = format!(
                "{}  {}",
                if index == app.view { "●" } else { "○" },
                view.title
            );
            ListItem::new(label).style(if index == app.view {
                Style::default()
                    .fg(Color::White)
                    .bg(SELECTED)
                    .add_modifier(Modifier::BOLD)
            } else {
                Style::default().fg(MUTED)
            })
        })
        .collect::<Vec<_>>();
    let mut state = ListState::default();
    state.select(Some(app.view));
    let border = if !app.focus_actions { ACCENT } else { SURFACE };
    frame.render_stateful_widget(
        List::new(items).block(
            Block::default()
                .title(" VIEWS · 1–6 ")
                .borders(Borders::ALL)
                .border_style(Style::default().fg(border)),
        ),
        area,
        &mut state,
    );
}

fn draw_content(frame: &mut ratatui::Frame<'_>, area: Rect, app: &App) {
    let layout = Layout::default()
        .direction(Direction::Vertical)
        .constraints([Constraint::Percentage(56), Constraint::Percentage(44)])
        .split(area);
    let view = VIEWS[app.view];
    let mut items = view
        .actions
        .iter()
        .map(|action| {
            ListItem::new(Line::from(vec![
                Span::styled("  ›  ", Style::default().fg(ACCENT)),
                Span::styled(action.title, Style::default().fg(Color::White)),
            ]))
        })
        .collect::<Vec<_>>();
    items.push(ListItem::new(Line::from(vec![
        Span::styled("  :  ", Style::default().fg(ACCENT)),
        Span::styled("Run any CLI command…", Style::default().fg(MUTED)),
    ])));
    let mut state = ListState::default();
    state.select(Some(app.action.min(items.len().saturating_sub(1))));
    let border = if app.focus_actions { ACCENT } else { SURFACE };
    let title = format!(" {} ", view.title);
    frame.render_stateful_widget(
        List::new(items)
            .highlight_style(
                Style::default()
                    .fg(Color::White)
                    .bg(SELECTED)
                    .add_modifier(Modifier::BOLD),
            )
            .highlight_symbol("▶ ")
            .block(
                Block::default()
                    .title(title)
                    .borders(Borders::ALL)
                    .border_style(Style::default().fg(border)),
            ),
        layout[0],
        &mut state,
    );

    let (description, preview) = if app.action == view.actions.len() {
        ("Enter a complete RabbitHole CLI argument list. Arguments are parsed locally and passed directly to Node.js; shell syntax and expansion are never run.".to_string(), "rabbithole --workspace <workspace> …".to_string())
    } else {
        let action = view.actions[app.action.min(view.actions.len().saturating_sub(1))];
        (action.description.to_string(), command_preview(action))
    };
    let detail = Text::from(vec![
        Line::from(Span::styled(
            view.subtitle,
            Style::default().fg(ACCENT).add_modifier(Modifier::BOLD),
        )),
        Line::from(""),
        Line::from(description),
        Line::from(""),
        Line::from(Span::styled(
            preview,
            Style::default().fg(Color::Rgb(191, 205, 226)),
        )),
        Line::from(""),
        Line::from(Span::styled(
            "Data and approvals are handled by the existing CLI.",
            Style::default().fg(MUTED),
        )),
    ]);
    frame.render_widget(
        Paragraph::new(detail).wrap(Wrap { trim: true }).block(
            Block::default()
                .title(" DETAILS ")
                .borders(Borders::ALL)
                .border_style(Style::default().fg(SURFACE)),
        ),
        layout[1],
    );
}

fn command_preview(action: Action) -> String {
    let mut parts = vec!["rabbithole", "--workspace", "<workspace>"];
    parts.extend(action.command.iter().copied());
    if action.prompt.is_some() {
        parts.push("<input>");
    }
    parts.join(" ")
}

fn draw_footer(frame: &mut ratatui::Frame<'_>, area: Rect, app: &App) {
    let keys = Line::from(vec![
        Span::styled(" ↑↓ ", Style::default().fg(Color::Black).bg(ACCENT)),
        Span::raw(" move   "),
        Span::styled(" Tab ", Style::default().fg(Color::Black).bg(ACCENT)),
        Span::raw(" switch panel   "),
        Span::styled(" Enter ", Style::default().fg(Color::Black).bg(ACCENT)),
        Span::raw(" open/run   "),
        Span::styled(" : ", Style::default().fg(Color::Black).bg(ACCENT)),
        Span::raw(" command   "),
        Span::styled(" ? ", Style::default().fg(Color::Black).bg(ACCENT)),
        Span::raw(" help   "),
        Span::styled(" q ", Style::default().fg(Color::Black).bg(ACCENT)),
        Span::raw(" quit"),
    ]);
    let status = Line::from(Span::styled(
        format!(" {}", app.status),
        Style::default().fg(MUTED),
    ));
    let split = Layout::default()
        .direction(Direction::Vertical)
        .constraints([Constraint::Length(1), Constraint::Length(1)])
        .split(area);
    frame.render_widget(Paragraph::new(keys), split[0]);
    frame.render_widget(Paragraph::new(status), split[1]);
}

fn draw_prompt(frame: &mut ratatui::Frame<'_>, area: Rect, prompt: &InputPrompt) {
    let popup = centered_rect(78, 20, area);
    frame.render_widget(Clear, popup);
    let layout = Layout::default()
        .direction(Direction::Vertical)
        .constraints([
            Constraint::Length(3),
            Constraint::Length(3),
            Constraint::Length(2),
        ])
        .margin(1)
        .split(popup);
    frame.render_widget(
        Block::default()
            .title(" RUN ACTION ")
            .borders(Borders::ALL)
            .border_style(Style::default().fg(ACCENT)),
        popup,
    );
    frame.render_widget(
        Paragraph::new(prompt.label)
            .style(Style::default().fg(Color::White))
            .wrap(Wrap { trim: true }),
        layout[0],
    );
    frame.render_widget(
        Paragraph::new(format!("{}▏", prompt.value))
            .style(Style::default().fg(Color::White).bg(SURFACE))
            .block(
                Block::default()
                    .borders(Borders::ALL)
                    .border_style(Style::default().fg(ACCENT)),
            ),
        layout[1],
    );
    frame.render_widget(
        Paragraph::new("Enter run · Esc cancel · quotes group arguments")
            .style(Style::default().fg(MUTED)),
        layout[2],
    );
}

fn draw_help(frame: &mut ratatui::Frame<'_>, area: Rect) {
    let popup = centered_rect(72, 58, area);
    frame.render_widget(Clear, popup);
    let body = Text::from(vec![
        Line::from(Span::styled("All six VS Code webview areas", Style::default().fg(ACCENT).add_modifier(Modifier::BOLD))),
        Line::from("RabbitHole · Agent Resources · Workflow Designer"),
        Line::from("Agent Profile · Agent Multiplexer · RAG Integrations"),
        Line::from(""),
        Line::from("The curated actions cover common CLI operations. Choose the last action or press : to enter any rabbithole CLI arguments."),
        Line::from(""),
        Line::from("Commands run without a shell. The TUI leaves raw mode before launch so CLI prompts, action review, and Ctrl-C work normally."),
        Line::from(""),
        Line::from("Some editor-only inputs (unsaved buffers and live diagnostics) still need to be supplied through the CLI's documented context options."),
        Line::from(""),
        Line::from(Span::styled("Press ? or Esc to close", Style::default().fg(MUTED))),
    ]);
    frame.render_widget(
        Paragraph::new(body).wrap(Wrap { trim: true }).block(
            Block::default()
                .title(" ABOUT THIS WORKBENCH ")
                .borders(Borders::ALL)
                .border_style(Style::default().fg(ACCENT))
                .padding(ratatui::widgets::Padding::uniform(1)),
        ),
        popup,
    );
}

fn centered_rect(width: u16, height: u16, area: Rect) -> Rect {
    let vertical = Layout::default()
        .direction(Direction::Vertical)
        .constraints([
            Constraint::Percentage((100 - height) / 2),
            Constraint::Percentage(height),
            Constraint::Percentage((100 - height) / 2),
        ])
        .split(area);
    Layout::default()
        .direction(Direction::Horizontal)
        .constraints([
            Constraint::Percentage((100 - width) / 2),
            Constraint::Percentage(width),
            Constraint::Percentage((100 - width) / 2),
        ])
        .split(vertical[1])[1]
}
