// Adapted from lbi/tools/targetbuilder graphical frame.
use eframe::egui;
pub(crate) const MAROON: egui::Color32 = egui::Color32::from_rgb(139, 30, 63);
pub(crate) const BLUE: egui::Color32 = egui::Color32::from_rgb(63, 111, 152);
pub(crate) const GRAPHITE: egui::Color32 = egui::Color32::from_rgb(52, 59, 67);
pub(crate) const BORDER: egui::Color32 = egui::Color32::from_rgb(217, 221, 225);
pub(crate) const SURFACE: egui::Color32 = egui::Color32::from_rgb(245, 246, 247);
pub(crate) const BACKGROUND: egui::Color32 = egui::Color32::from_rgb(250, 250, 250);
pub(crate) const WHITE: egui::Color32 = egui::Color32::WHITE;
pub(crate) fn configure_ui(ctx: &egui::Context) {
    let mut fonts = egui::FontDefinitions::default();
    fonts.font_data.insert(
        "Inter".into(),
        egui::FontData::from_static(include_bytes!("../assets/InterVariable.ttf")).into(),
    );
    fonts
        .families
        .get_mut(&egui::FontFamily::Proportional)
        .unwrap()
        .insert(0, "Inter".into());
    ctx.set_fonts(fonts);

    let mut visuals = egui::Visuals::light();
    visuals.panel_fill = BACKGROUND;
    visuals.window_fill = WHITE;
    visuals.window_stroke = egui::Stroke::new(1.0_f32, BORDER);
    visuals.extreme_bg_color = WHITE;
    visuals.faint_bg_color = SURFACE;
    visuals.code_bg_color = SURFACE;
    visuals.hyperlink_color = BLUE;
    visuals.warn_fg_color = GRAPHITE;
    visuals.error_fg_color = MAROON;
    visuals.selection.bg_fill = MAROON;
    visuals.selection.stroke = egui::Stroke::new(1.0_f32, WHITE);
    for widget in [
        &mut visuals.widgets.noninteractive,
        &mut visuals.widgets.inactive,
        &mut visuals.widgets.hovered,
        &mut visuals.widgets.active,
        &mut visuals.widgets.open,
    ] {
        widget.bg_fill = SURFACE;
        widget.weak_bg_fill = WHITE;
        widget.bg_stroke = egui::Stroke::new(1.0_f32, BORDER);
        widget.fg_stroke = egui::Stroke::new(1.0_f32, GRAPHITE);
        widget.corner_radius = egui::CornerRadius::same(4);
    }
    visuals.widgets.hovered.bg_stroke.color = BLUE;
    visuals.widgets.hovered.weak_bg_fill = SURFACE;
    visuals.widgets.active.bg_stroke.color = MAROON;
    visuals.widgets.open.bg_stroke.color = MAROON;
    visuals.text_cursor.stroke.color = MAROON;
    ctx.set_visuals(visuals);
    ctx.style_mut(|style| {
        style.spacing.item_spacing = egui::vec2(12.0, 8.0);
        style.spacing.button_padding = egui::vec2(12.0, 8.0);
        style.spacing.interact_size.y = 32.0;
        style
            .text_styles
            .insert(egui::TextStyle::Body, egui::FontId::proportional(14.0));
        style
            .text_styles
            .insert(egui::TextStyle::Button, egui::FontId::proportional(14.0));
    });
}
