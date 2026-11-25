//! Collision-aware terminal-cell labels for the compact circular map.
//! Geometry is measured against the Braille canvas's actual 2×4 pixel grid,
//! not just the floating-point node centers.
use crate::activity::{Node, NODES};
use ratatui::layout::Rect;

pub fn circle_bounds(inner: Rect, bounds: (f64, f64), x: f64, y: f64, radius: f64) -> Rect {
    let (hx, hy) = bounds;
    let col = |x: f64| {
        (((x + hx) * f64::from(inner.width * 2 - 1) / (2.0 * hx)).max(0.0) as u16 / 2)
            .min(inner.width - 1)
    };
    let row = |y: f64| {
        (((hy - y) * f64::from(inner.height * 4 - 1) / (2.0 * hy)).max(0.0) as u16 / 4)
            .min(inner.height - 1)
    };
    let left = col(x - radius);
    let right = col(x + radius);
    let top = row(y + radius);
    let bottom = row(y - radius);
    Rect::new(
        inner.x + left,
        inner.y + top,
        right - left + 1,
        bottom - top + 1,
    )
}

pub fn reserved(inner: Rect, bounds: (f64, f64)) -> [Rect; 2] {
    let (hx, hy) = bounds;
    // Canvas text uses the cell grid rather than the Braille pixel grid.
    let hub_x = ((hx - 5.0) * f64::from(inner.width - 1) / (2.0 * hx)).max(0.0) as u16;
    let top = ((hy - 1.0) * f64::from(inner.height - 1) / (2.0 * hy)).max(0.0) as u16;
    let bottom = ((hy + 1.5) * f64::from(inner.height - 1) / (2.0 * hy)).max(0.0) as u16;
    [
        Rect::new(
            inner.x + hub_x,
            inner.y + top,
            10.min(inner.width - hub_x),
            bottom - top + 1,
        ),
        Rect::new(
            inner.x,
            inner.bottom().saturating_sub(2),
            inner.width,
            2.min(inner.height),
        ),
    ]
}

pub fn place(
    inner: Rect,
    bounds: (f64, f64),
    nodes: &[(Node, f64, f64)],
    radius: f64,
    names: &[String; 8],
) -> Option<Vec<Rect>> {
    if inner.width < 10 || inner.height < 6 {
        return None;
    }
    let circles: Vec<_> = nodes
        .iter()
        .map(|(_, x, y)| circle_bounds(inner, bounds, *x, *y, radius))
        .collect();
    let reserved = reserved(inner, bounds);
    let mut choices = Vec::new();
    for (index, (s, x, y)) in nodes.iter().enumerate() {
        let width = names[s.index()].lines().map(str::len).max().unwrap_or(0) as u16;
        let height = names[s.index()].lines().count() as u16;
        if width > inner.width {
            return None;
        }
        let cx =
            f64::from(inner.x) + (x + bounds.0) * f64::from(inner.width - 1) / (2.0 * bounds.0);
        let cy =
            f64::from(inner.y) + (bounds.1 - y) * f64::from(inner.height - 1) / (2.0 * bounds.1);
        let mut candidates = Vec::new();
        for row in inner.y..=inner.bottom().saturating_sub(height) {
            for col in inner.x..=inner.right().saturating_sub(width) {
                let rect = Rect::new(col, row, width, height);
                // Keep names above/below their own circle, never floating
                // beside a different node. Leave one clear column at edges.
                if row >= circles[index].y && row < circles[index].bottom() {
                    continue;
                }
                let padded = padded(rect, inner);
                if circles
                    .iter()
                    .chain(reserved.iter())
                    .any(|r| r.intersects(padded))
                {
                    continue;
                }
                let dx = f64::from(col) + f64::from(width - 1) / 2.0 - cx;
                if dx.abs() > 5.0 {
                    continue;
                }
                let dy = (f64::from(row) - cy) * 2.0;
                let outward = if *y >= 0.0 {
                    f64::from(row) < cy
                } else {
                    f64::from(row) > cy
                };
                let cost = dx * dx + dy * dy + if outward { 0.0 } else { 8.0 };
                candidates.push((cost, rect));
            }
        }
        candidates.sort_by(|a, b| a.0.total_cmp(&b.0));
        let total_candidates = candidates.len();
        candidates.truncate(32);
        choices.push(Choice {
            node: *s,
            total_candidates,
            candidates,
        });
    }
    // Place the most constrained names first. Backtrack with a strict work
    // budget; on tiny panes we fall back to the node list, never overlap.
    choices.sort_by_key(|choice| choice.total_candidates);
    let mut labels = vec![None; NODES.len()];
    let mut budget = 4096;
    if search(&choices, 0, &mut labels, &mut budget, inner) {
        labels.into_iter().collect()
    } else {
        None
    }
}

pub fn padded(rect: Rect, inner: Rect) -> Rect {
    let x = rect.x.saturating_sub(1).max(inner.x);
    Rect::new(
        x,
        rect.y,
        (rect.right() + 1).min(inner.right()) - x,
        rect.height,
    )
}

struct Choice {
    node: Node,
    total_candidates: usize,
    candidates: Vec<(f64, Rect)>,
}

fn search(
    choices: &[Choice],
    index: usize,
    labels: &mut [Option<Rect>],
    budget: &mut usize,
    inner: Rect,
) -> bool {
    if index == choices.len() {
        return true;
    }
    if *budget == 0 {
        return false;
    }
    *budget -= 1;
    let choice = &choices[index];
    for (_, rect) in &choice.candidates {
        if labels
            .iter()
            .flatten()
            .any(|other| other.intersects(padded(*rect, inner)))
        {
            continue;
        }
        labels[choice.node.index()] = Some(*rect);
        if search(choices, index + 1, labels, budget, inner) {
            return true;
        }
        labels[choice.node.index()] = None;
    }
    false
}
