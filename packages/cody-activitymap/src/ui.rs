use crate::{
    activity::{LiveSnapshot, Node, Outcome, NODES},
    palette::{ACTIVE_EDGE, AMBER, BG, BORDER, CYAN, DIM, FG, GREEN, ORANGE, RED, YELLOW},
};
use ratatui::{
    layout::{Constraint, Layout, Rect},
    style::{Color, Modifier, Style},
    symbols::Marker,
    text::{Line, Span},
    widgets::{
        canvas::{Canvas, Circle, Line as Edge, Points},
        Block, Borders, Paragraph, Wrap,
    },
    Frame,
};
use std::f64::consts::TAU;

pub const VIEW_TABS: [&str; 2] = ["1 Map", "2 Events"];

// Minimum usable width for the tabs and the two-column node-list fallback.
const MIN_VIEWPORT_COLUMNS: u16 = 30;
const TAB_ROWS: u16 = 1;
const KEY_HINT_ROWS: u16 = 2;
const CONTEXT_ROWS: u16 = 3; // Border, gauge, border.
const MIN_MAP_ROWS: u16 = 8; // Two columns of four nodes, borders and spacing.
const MIN_ACTIVITY_ROWS: u16 = 3; // Borders plus at least one observation.
const MIN_VIEWPORT_ROWS: u16 =
    TAB_ROWS + KEY_HINT_ROWS + MIN_MAP_ROWS + CONTEXT_ROWS + MIN_ACTIVITY_ROWS;

#[derive(Default)]
pub struct View {
    pub tab: usize,
    pub node: Option<Node>,
    pub scroll: usize,
}

fn color(outcome: Outcome) -> Color {
    match outcome {
        Outcome::Running => CYAN,
        Outcome::Done => GREEN,
        Outcome::Error => RED,
        Outcome::Blocked => AMBER,
        Outcome::Cancelled | Outcome::Unknown => DIM,
    }
}

fn block(title: &str) -> Block<'_> {
    Block::default()
        .title(format!(" {title} "))
        .borders(Borders::ALL)
        .border_style(Style::default().fg(BORDER))
        .style(Style::default().fg(FG).bg(BG))
}

fn text(s: impl Into<String>, c: Color) -> Span<'static> {
    Span::styled(s.into(), Style::default().fg(c))
}

pub fn render(frame: &mut Frame, session: &LiveSnapshot, view: &View) {
    let area = frame.area();
    frame.render_widget(Block::default().style(Style::default().bg(BG).fg(FG)), area);
    if area.width < MIN_VIEWPORT_COLUMNS || area.height < MIN_VIEWPORT_ROWS {
        frame.render_widget(
            Paragraph::new(format!(
                "Resize to at least {MIN_VIEWPORT_COLUMNS} × {MIN_VIEWPORT_ROWS}."
            ))
            .wrap(Wrap { trim: false }),
            area,
        );
        return;
    }
    let rows = Layout::vertical([
        Constraint::Length(TAB_ROWS),
        Constraint::Min(1),
        Constraint::Length(KEY_HINT_ROWS),
    ])
    .split(area);
    let mut tabs = Vec::new();
    for (i, name) in VIEW_TABS.iter().enumerate() {
        tabs.push(Span::styled(
            format!(" {name} "),
            Style::default()
                .fg(if view.tab == i { BG } else { DIM })
                .bg(if view.tab == i { CYAN } else { BG }),
        ));
        tabs.push(Span::raw(" "));
    }
    frame.render_widget(Paragraph::new(Line::from(tabs)), rows[0]);
    match view.tab {
        1 => feed(frame, rows[1], session, view, true),
        _ => overview(frame, rows[1], session, view),
    }
    frame.render_widget(
        Paragraph::new(vec![
            Line::from(text(
                if area.width < 48 {
                    " Tab view · ←/→ filter · ↑/↓ scroll"
                } else {
                    " Tab view · ←/→ node · a all · ↑/↓ scroll"
                },
                DIM,
            )),
            Line::from(text(" a all nodes · Esc back · q close", DIM)),
        ]),
        rows[2],
    );
}

fn map_height(area: Rect) -> u16 {
    // Width determines the height of a physically circular ring (cells are 1:2).
    (area.width / 2 + 7)
        .min(29)
        .min(area.height.saturating_sub(CONTEXT_ROWS + MIN_ACTIVITY_ROWS))
        .max(MIN_MAP_ROWS)
}

fn overview(frame: &mut Frame, area: Rect, session: &LiveSnapshot, view: &View) {
    let rows = Layout::vertical([
        Constraint::Length(map_height(area)),
        Constraint::Length(CONTEXT_ROWS),
        Constraint::Min(MIN_ACTIVITY_ROWS),
    ])
    .split(area);
    map(frame, rows[0], session, view);
    context(frame, rows[1], session);
    feed(frame, rows[2], session, view, false);
}

// Terminal rows are approximately twice as tall as columns are wide.
fn map_bounds(area: Rect) -> (f64, f64) {
    let inner = block("").inner(area);
    (
        f64::from(inner.width.saturating_sub(1)).max(1.0) / 2.0,
        f64::from(inner.height.saturating_sub(1)).max(1.0),
    )
}
const NODE_ICONS: [&str; 8] = ["", "", "", "", "", "", "", ""];
fn icon_offset(icon: &str) -> f64 {
    Span::raw(icon).width().saturating_sub(1) as f64 / 2.0
}

fn map_nodes(area: Rect, sidebar: bool, radius: f64) -> Vec<(Node, f64, f64)> {
    let (half_x, half_y) = map_bounds(area);
    let orbit_x = (half_x - radius - 3.0).max(1.0);
    let orbit_y = (half_y - radius - 4.0).max(1.0);
    Node::ALL
        .into_iter()
        .map(|node| {
            let angle =
                std::f64::consts::FRAC_PI_2 - TAU * node.index() as f64 / Node::ALL.len() as f64;
            if sidebar {
                let orbit = (half_x - radius - 1.0).min(half_y - radius - 3.0).max(1.0);
                (node, orbit * angle.cos(), orbit * angle.sin())
            } else {
                (node, orbit_x * angle.cos(), orbit_y * angle.sin())
            }
        })
        .collect()
}

fn node_list(frame: &mut Frame, area: Rect, session: &LiveSnapshot, view: &View) {
    let border = block("All 8 nodes · enlarge for circles");
    let inner = border.inner(area);
    frame.render_widget(border, area);
    if inner.height < 6 {
        frame.render_widget(Paragraph::new("Enlarge pane to see all 8 nodes"), inner);
        return;
    }
    let cols =
        Layout::horizontal([Constraint::Percentage(50), Constraint::Percentage(50)]).split(inner);
    for (column, col) in cols.iter().enumerate() {
        let lines: Vec<_> = (column * 4..((column + 1) * 4).min(NODES.len()))
            .map(|s| {
                let node = Node::ALL[s];
                let active = session.running(Some(node));
                Line::from(text(
                    format!(
                        "{} {} {}{}",
                        NODE_ICONS[s],
                        NODES[s],
                        session.counts[s],
                        if active > 0 {
                            format!(" +{active}")
                        } else {
                            String::new()
                        }
                    ),
                    if view.node == Some(node) {
                        AMBER
                    } else if active > 0 {
                        CYAN
                    } else {
                        FG
                    },
                ))
            })
            .collect();
        frame.render_widget(Paragraph::new(lines), *col);
    }
}

fn map(frame: &mut Frame, area: Rect, session: &LiveSnapshot, view: &View) {
    let (half_x, half_y) = map_bounds(area);
    let sidebar = area.width < 60;
    if sidebar && area.height < 17 {
        node_list(frame, area, session, view);
        return;
    }
    let radius = if sidebar { 1.65_f64 } else { 2.4_f64 }.min(half_y * 0.18);
    let nodes = map_nodes(area, sidebar, radius);
    let node_labels = std::array::from_fn(|s| format!("{}\n{}", NODES[s], session.counts[s]));
    let label_rects = if sidebar {
        let Some(labels) = crate::labels::place(
            block("").inner(area),
            (half_x, half_y),
            &nodes,
            radius,
            &node_labels,
        ) else {
            node_list(frame, area, session, view);
            return;
        };
        Some(labels)
    } else {
        None
    };
    let canvas = Canvas::default()
        .block(block("Activity map · 8 nodes"))
        .marker(Marker::Braille)
        .background_color(BG)
        .x_bounds([-half_x, half_x])
        .y_bounds([-half_y, half_y])
        .paint(|ctx| {
            for (s, x, y) in &nodes {
                let active = session.running(Some(*s));
                let recent = session.events.iter().rev().find(|e| {
                    !e.historical
                        && e.node == *s
                        && e.end
                            .is_some_and(|end| end <= session.now && session.now - end < 1.0)
                });
                let endpoint = (
                    x * (1.0 - radius / x.hypot(*y)),
                    y * (1.0 - radius / x.hypot(*y)),
                );
                ctx.draw(&Edge {
                    x1: 0.0,
                    y1: 0.0,
                    x2: endpoint.0,
                    y2: endpoint.1,
                    color: if active > 0 { ACTIVE_EDGE } else { BORDER },
                });
                let position = |p| (endpoint.0 * p, endpoint.1 * p);
                if active > 0 {
                    ctx.draw(&Points {
                        coords: &[position((session.now / 0.9).fract())],
                        color: CYAN,
                    });
                }
                if let Some(e) = recent {
                    let p = 1.0 - (session.now - e.end.unwrap());
                    ctx.draw(&Points {
                        coords: &[position(p)],
                        color: color(e.outcome),
                    });
                }
                ctx.draw(&Circle {
                    x: *x,
                    y: *y,
                    radius,
                    color: if view.node == Some(*s) {
                        AMBER
                    } else if active > 0 {
                        CYAN
                    } else {
                        BORDER
                    },
                });
            }
            ctx.layer();
            // Text gets a separate layer so spokes cannot overwrite labels.
            for (s, x, y) in &nodes {
                let active = session.running(Some(*s));
                let errors = session
                    .events
                    .iter()
                    .filter(|e| e.node == *s && e.state() == Outcome::Error)
                    .count();
                let fg = if view.node == Some(*s) {
                    AMBER
                } else if active > 0 {
                    CYAN
                } else {
                    FG
                };
                ctx.print(
                    x - icon_offset(NODE_ICONS[s.index()]),
                    y - 0.75,
                    Span::styled(NODE_ICONS[s.index()], Style::default().bg(BG).fg(fg)),
                );
                if sidebar {
                    continue;
                }
                let label = format!(
                    "{}{}{}",
                    s.label(),
                    if active > 0 {
                        format!(" +{active}")
                    } else {
                        String::new()
                    },
                    if errors > 0 {
                        format!(" !{errors}")
                    } else {
                        String::new()
                    }
                );
                let count = session.counts[s.index()].to_string();
                ctx.print(
                    (x - count.len() as f64 / 2.0)
                        .clamp(-half_x, (half_x - count.len() as f64).max(-half_x)),
                    y - radius - 4.5,
                    Span::styled(count, Style::default().fg(DIM).bg(BG)),
                );
                ctx.print(
                    (x - label.len() as f64 / 2.0)
                        .clamp(-half_x, (half_x - label.len() as f64).max(-half_x)),
                    y - radius - 2.5,
                    Span::styled(
                        label,
                        Style::default()
                            .bg(BG)
                            .fg(if errors > 0 && view.node != Some(*s) {
                                RED
                            } else {
                                fg
                            }),
                    ),
                );
            }
            if sidebar {
                let selected = view
                    .node
                    .or_else(|| {
                        session
                            .events
                            .iter()
                            .rev()
                            .find(|e| e.state() == Outcome::Running)
                            .map(|e| e.node)
                    })
                    .or_else(|| session.events.last().map(|e| e.node))
                    .unwrap_or(Node::You);
                ctx.print(
                    -half_x,
                    -half_y + 0.5,
                    Span::styled(
                        format!(
                            "{} · {} calls · {} active",
                            selected.label(),
                            session.counts[selected.index()],
                            session.running(Some(selected))
                        ),
                        Style::default()
                            .fg(if view.node.is_some() { AMBER } else { FG })
                            .bg(BG),
                    ),
                );
            }
            ctx.print(
                -5.0,
                1.0,
                Span::styled(
                    "CODY ",
                    Style::default()
                        .fg(CYAN)
                        .bg(BG)
                        .add_modifier(Modifier::BOLD),
                ),
            );
        });
    frame.render_widget(canvas, area);
    if let Some(labels) = label_rects {
        for (s, rect) in labels.iter().enumerate() {
            let node = Node::ALL[s];
            let errors = session
                .events
                .iter()
                .any(|e| e.node == node && e.state() == Outcome::Error);
            let fg = if view.node == Some(node) {
                AMBER
            } else if errors {
                RED
            } else if session.running(Some(node)) > 0 {
                CYAN
            } else {
                FG
            };
            frame.render_widget(
                Paragraph::new(node_labels[s].as_str())
                    .alignment(ratatui::layout::Alignment::Center)
                    .style(Style::default().fg(fg).bg(BG)),
                *rect,
            );
        }
    }
}

fn context_tokens(n: Option<f64>) -> String {
    match n {
        None => "?".into(),
        Some(v) if v >= 1_000_000.0 => format!("{:.1}M", v / 1_000_000.0),
        Some(v) if v >= 1_000.0 => {
            let value = format!("{:.1}", v / 1_000.0);
            format!("{}k", value.trim_end_matches(".0"))
        }
        Some(v) => format!("{v:.0}"),
    }
}

fn context(frame: &mut Frame, area: Rect, session: &LiveSnapshot) {
    let border = block("Context");
    let inner = border.inner(area);
    frame.render_widget(border, area);
    if inner.is_empty() {
        return;
    }
    if let Some(percent) = session.context_percent {
        let ratio = (percent / 100.0).clamp(0.0, 1.0);
        let filled = (f64::from(inner.width) * ratio).round() as u16;
        for x in 0..inner.width {
            let color =
                context_color(f64::from(x) / f64::from(inner.width.saturating_sub(1).max(1)));
            frame.buffer_mut()[(inner.x + x, inner.y)]
                .set_symbol(if x < filled { "█" } else { "░" })
                .set_fg(if x < filled { color } else { BORDER })
                .set_bg(BG);
        }
        let label = Line::from(vec![
            Span::raw(format!(
                "{} / {} · ",
                context_tokens(session.context_tokens),
                context_tokens(session.context_window),
            )),
            Span::styled(
                format!("{percent:.0}%"),
                Style::default().fg(context_percent_color(percent)),
            ),
        ]);
        frame.render_widget(
            Paragraph::new(label).style(Style::default().fg(FG).bg(BG)),
            Rect::new(inner.x, area.y, inner.width, 1),
        );
    } else {
        frame.render_widget(
            Paragraph::new("Context unknown").style(Style::default().fg(DIM)),
            inner,
        );
    }
}

// Fixed utilization scale: green at empty, amber at 70%, red at capacity.
pub(crate) fn context_color(fraction: f64) -> Color {
    let t = fraction.clamp(0.0, 1.0);
    let (from, to, mix) = if t <= 0.7 {
        (GREEN, AMBER, t / 0.7)
    } else {
        (AMBER, RED, (t - 0.7) / 0.3)
    };
    let (Color::Rgb(r1, g1, b1), Color::Rgb(r2, g2, b2)) = (from, to) else {
        unreachable!()
    };
    let lerp = |a: u8, b: u8| (f64::from(a) + (f64::from(b) - f64::from(a)) * mix).round() as u8;
    Color::Rgb(lerp(r1, r2), lerp(g1, g2), lerp(b1, b2))
}

pub(crate) fn context_percent_color(percent: f64) -> Color {
    if percent >= 90.0 {
        RED
    } else if percent >= 70.0 {
        ORANGE
    } else if percent >= 50.0 {
        YELLOW
    } else {
        GREEN
    }
}

fn feed(frame: &mut Frame, area: Rect, session: &LiveSnapshot, view: &View, detailed: bool) {
    if area.height == 0 {
        return;
    }
    let filter = view.node.map(Node::label).unwrap_or("All nodes");
    let mut lines = Vec::new();
    for e in session
        .events
        .iter()
        .rev()
        .filter(|e| view.node.is_none_or(|s| s == e.node))
        .skip(view.scroll)
    {
        let state = e.state();
        let prefix = if state == Outcome::Running {
            ["◐", "◓", "◑", "◒"][(session.now * 6.0) as usize % 4]
        } else {
            match state {
                Outcome::Done => "✓",
                Outcome::Error => "!",
                Outcome::Blocked => "■",
                Outcome::Unknown => "?",
                _ => "−",
            }
        };
        lines.push(Line::from(vec![
            text(format!(" {prefix} {:<7} ", e.node.label()), color(state)),
            text(e.label.clone(), FG),
        ]));
        if detailed || area.width >= 45 {
            let duration = if e.duration_ms.is_none()
                && state != Outcome::Running
                && (e.historical
                    || matches!(
                        e.node,
                        Node::Files | Node::Shell | Node::Network | Node::Skills | Node::OtherTools
                    )) {
                "duration unknown".into()
            } else {
                format!(
                    "{:.1}s{}",
                    e.duration(session.now),
                    if e.duration_ms.is_none() {
                        " observed"
                    } else {
                        ""
                    }
                )
            };
            lines.push(Line::from(text(
                format!(
                    "   #{} · {} · {} · {}{}",
                    e.id,
                    e.actor(),
                    state.label(),
                    duration,
                    e.parent
                        .map(|p| format!(" · parent #{p}"))
                        .unwrap_or_default()
                ),
                DIM,
            )));
        }
    }
    if lines.is_empty() {
        lines.push(Line::from(text(" No matching activity", DIM)));
    }
    frame.render_widget(
        Paragraph::new(lines).block(block(&format!("Activity / {filter}"))),
        area,
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::activity::fixture;
    use ratatui::{backend::TestBackend, Terminal};

    #[test]
    fn renders_views_at_supported_and_small_sizes() {
        for (width, height) in [(1, 1), (30, 17), (36, 56), (120, 40)] {
            for tab in 0..VIEW_TABS.len() {
                let mut terminal = Terminal::new(TestBackend::new(width, height)).unwrap();
                terminal
                    .draw(|f| {
                        render(
                            f,
                            &fixture(),
                            &View {
                                tab,
                                ..View::default()
                            },
                        )
                    })
                    .unwrap();
                if width < MIN_VIEWPORT_COLUMNS || height < MIN_VIEWPORT_ROWS {
                    continue;
                }
                let output: String = terminal
                    .backend()
                    .buffer()
                    .content
                    .iter()
                    .map(|c| c.symbol())
                    .collect();
                assert!(output.contains("Activity / All nodes"));
                if tab == 0 {
                    assert!(output.contains("Context unknown"));
                    for name in NODES {
                        assert!(output.contains(name), "missing node {name}");
                    }
                } else {
                    assert!(output.contains("read") && output.contains("bash"));
                }
            }
        }
    }

    #[test]
    fn gradient_uses_fixed_scale_and_unfilled_track() {
        assert_eq!(context_color(0.0), GREEN);
        assert_eq!(context_color(0.7), AMBER);
        assert_eq!(context_color(1.0), RED);
        assert_eq!(context_color(-1.0), GREEN);
        assert_eq!(context_color(2.0), RED);
        assert_ne!(context_color(0.3), context_color(0.6));
        for ratio in [0.0, 0.25, 0.7, 0.95, 1.0] {
            let mut session = fixture();
            session.context_percent = Some(ratio * 100.0);
            let mut terminal = Terminal::new(TestBackend::new(42, 3)).unwrap();
            terminal.draw(|f| context(f, f.area(), &session)).unwrap();
            let filled = (40.0_f64 * ratio).round() as u16;
            for x in 0..40 {
                let cell = &terminal.backend().buffer()[(x + 1, 1)];
                assert_eq!(cell.symbol(), if x < filled { "█" } else { "░" });
                assert_eq!(
                    cell.fg,
                    if x < filled {
                        context_color(f64::from(x) / 39.0)
                    } else {
                        BORDER
                    }
                );
            }
        }
    }

    #[test]
    fn node_labels_do_not_overlap() {
        for width in [36, 44, 58] {
            let area = Rect::new(7, 5, width, map_height(Rect::new(0, 0, width, 51)));
            let inner = block("").inner(area);
            let bounds = map_bounds(area);
            let radius = 1.65;
            let nodes = map_nodes(area, true, radius);
            let names = std::array::from_fn(|s| format!("{}\n42", NODES[s]));
            let labels = crate::labels::place(inner, bounds, &nodes, radius, &names)
                .expect("labels fit supported sidebar sizes");
            assert_eq!(labels.len(), NODES.len());
            for (s, label) in labels.iter().enumerate() {
                assert_eq!(label.intersection(inner), *label);
                let padded = crate::labels::padded(*label, inner);
                for (_, x, y) in &nodes {
                    assert!(!padded
                        .intersects(crate::labels::circle_bounds(inner, bounds, *x, *y, radius)));
                }
                for obstacle in crate::labels::reserved(inner, bounds) {
                    assert!(!padded.intersects(obstacle));
                }
                for other in labels.iter().skip(s + 1) {
                    assert!(!padded.intersects(*other));
                }
            }
        }
    }

    #[test]
    fn filter_only_shows_selected_node() {
        let mut terminal = Terminal::new(TestBackend::new(100, 30)).unwrap();
        terminal
            .draw(|f| {
                render(
                    f,
                    &fixture(),
                    &View {
                        tab: 1,
                        node: Some(Node::Shell),
                        scroll: 0,
                    },
                )
            })
            .unwrap();
        let output: String = terminal
            .backend()
            .buffer()
            .content
            .iter()
            .map(|c| c.symbol())
            .collect();
        assert!(output.contains("bash"));
        assert!(!output.contains("read"));
    }
}
