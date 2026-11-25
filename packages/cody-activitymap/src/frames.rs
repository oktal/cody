//! JSON-line requests on stdin and offscreen, SGR-styled frames on stdout.
//! Never initializes a terminal or emits cursor/mode controls.
use crate::{
    activity::{LiveSnapshot, Node},
    ui::{self, View, VIEW_TABS},
};
use ratatui::{
    backend::TestBackend,
    style::{Color, Modifier},
    Terminal,
};
use serde::{Deserialize, Serialize};
use std::io::{self, BufRead, Read, Write};

// Bound input allocation even if the writer never terminates a JSON line.
// This bounds session payloads, not the dimensions of rendered frames.
const MAX_REQUEST_BYTES: usize = 256 * 1024;
const REQUEST_READ_LIMIT: u64 = MAX_REQUEST_BYTES as u64 + 1;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    // Ratatui uses u16 cell coordinates. No additional display-size cap.
    width: u16,
    height: u16,
    tab: usize,
    node: Option<Node>,
    scroll: usize,
    session: LiveSnapshot,
}

#[derive(Serialize)]
pub struct Frame {
    width: u16,
    height: u16,
    lines: Vec<String>,
}

#[derive(Clone, Copy)]
enum ColorTarget {
    Foreground,
    Background,
}

impl ColorTarget {
    fn extended_color_code(self) -> u8 {
        match self {
            Self::Foreground => 38,
            Self::Background => 48,
        }
    }

    fn default_color_code(self) -> u8 {
        match self {
            Self::Foreground => 39,
            Self::Background => 49,
        }
    }
}

/// ANSI Select Graphic Rendition parameters (without ESC[ or the final m).
/// Extended colors use `channel;2;r;g;b` or `channel;5;palette_index`.
fn ansi_color_parameters(color: Color, target: ColorTarget) -> String {
    let channel = target.extended_color_code();
    match color {
        Color::Reset => target.default_color_code().to_string(),
        Color::Rgb(r, g, b) => format!("{channel};2;{r};{g};{b}"),
        Color::Indexed(index) => format!("{channel};5;{index}"),
        named => format!("{channel};5;{}", named_color_palette_index(named)),
    }
}

/// Ratatui's named colors map to the first sixteen ANSI palette entries.
fn named_color_palette_index(color: Color) -> u8 {
    match color {
        Color::Black => 0,
        Color::Red => 1,
        Color::Green => 2,
        Color::Yellow => 3,
        Color::Blue => 4,
        Color::Magenta => 5,
        Color::Cyan => 6,
        Color::Gray => 7,
        Color::DarkGray => 8,
        Color::LightRed => 9,
        Color::LightGreen => 10,
        Color::LightYellow => 11,
        Color::LightBlue => 12,
        Color::LightMagenta => 13,
        Color::LightCyan => 14,
        Color::White => 15,
        _ => unreachable!("only named colors have a fixed palette index"),
    }
}

pub fn render(req: Request) -> Result<Frame, Box<dyn std::error::Error>> {
    if req.width == 0 || req.height == 0 {
        return Err("frame dimensions must be positive".into());
    }
    if req.tab >= VIEW_TABS.len() {
        return Err("unknown activity-map tab".into());
    }
    if !req.session.valid() {
        return Err("invalid live session data".into());
    }
    let view = View {
        tab: req.tab,
        node: req.node,
        scroll: req.scroll,
    };
    let mut terminal = Terminal::new(TestBackend::new(req.width, req.height))?;
    terminal.draw(|f| ui::render(f, &req.session, &view))?;
    let buffer = terminal.backend().buffer();
    let mut lines = Vec::with_capacity(req.height as usize);
    for y in 0..req.height {
        let mut line = String::new();
        let mut previous = None;
        for x in 0..req.width {
            let cell = &buffer[(x, y)];
            if cell.skip {
                continue;
            }
            let style = (cell.fg, cell.bg, cell.modifier.contains(Modifier::BOLD));
            if previous != Some(style) {
                line.push_str(&format!(
                    "\x1b[0;{};{};{}m",
                    if style.2 { 1 } else { 22 },
                    ansi_color_parameters(style.0, ColorTarget::Foreground),
                    ansi_color_parameters(style.1, ColorTarget::Background)
                ));
                previous = Some(style);
            }
            line.push_str(cell.symbol());
        }
        line.push_str("\x1b[0m");
        lines.push(line);
    }
    Ok(Frame {
        width: req.width,
        height: req.height,
        lines,
    })
}

pub fn run_frame_loop() -> Result<(), Box<dyn std::error::Error>> {
    process_frame_stream(io::stdin().lock(), io::stdout().lock())
}

fn process_frame_stream(
    mut input: impl BufRead,
    mut output: impl Write,
) -> Result<(), Box<dyn std::error::Error>> {
    loop {
        let mut bytes = Vec::new();
        let count = input
            .by_ref()
            .take(REQUEST_READ_LIMIT)
            .read_until(b'\n', &mut bytes)?;
        if count == 0 {
            return Ok(());
        }
        if count > MAX_REQUEST_BYTES {
            return Err("frame request exceeds MAX_REQUEST_BYTES".into());
        }
        if bytes.last() != Some(&b'\n') {
            return Err("frame request must end with a newline".into());
        }
        let frame = render(serde_json::from_slice(&bytes)?)?;
        serde_json::to_writer(&mut output, &frame)?;
        output.write_all(b"\n")?;
        output.flush()?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn rejects_invalid_requests() {
        let request = || Request {
            width: 36,
            height: 40,
            tab: 0,
            node: None,
            scroll: 0,
            session: crate::activity::fixture(),
        };
        let mut req = request();
        req.width = 0;
        assert!(render(req).is_err());
        let mut req = request();
        req.tab = VIEW_TABS.len();
        assert!(render(req).is_err());
        for session in [
            {
                let mut s = crate::activity::fixture();
                s.events[0].end = Some(1.0);
                s
            },
            {
                let mut s = crate::activity::fixture();
                s.events[1].end = Some(4.0);
                s
            },
            {
                let mut s = crate::activity::fixture();
                s.title = "unsafe\x1b[2J".into();
                s
            },
        ] {
            assert!(render(Request {
                session,
                ..request()
            })
            .is_err());
        }
        assert!(serde_json::from_value::<Request>(serde_json::json!({
            "width": 36, "height": 40, "tab": 0, "node": null, "scroll": 0
        }))
        .is_err());
        assert!(serde_json::from_value::<Node>(serde_json::json!(Node::ALL.len())).is_err());
    }

    #[test]
    fn rejects_incomplete_or_oversized_input() {
        assert!(process_frame_stream(Cursor::new(b""), Vec::new()).is_ok());
        for input in [b"{}".to_vec(), vec![b' '; MAX_REQUEST_BYTES + 1]] {
            assert!(process_frame_stream(Cursor::new(input), Vec::new()).is_err());
        }
    }
}
