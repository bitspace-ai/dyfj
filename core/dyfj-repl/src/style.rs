//! Restrained terminal styling, width probing, and `NO_COLOR` gating for `dyfj-repl`.

use std::io::IsTerminal;

pub const RESET: &str = "\x1b[0m";
pub const BOLD: &str = "\x1b[1m";
pub const DIM: &str = "\x1b[2m";
pub const ITALIC: &str = "\x1b[3m";
pub const STRIKE: &str = "\x1b[9m";
pub const CODE: &str = "\x1b[36m";
pub const HEADING_1: &str = "\x1b[1m\x1b[96m";
pub const HEADING_2: &str = "\x1b[1m\x1b[36m";
pub const LINK: &str = "\x1b[4m\x1b[96m";
/// Bold green — never used by Markdown output, so operator prompts stand out in scrollback.
pub const PROMPT_ACCENT: &str = "\x1b[1m\x1b[32m";
/// Bold bright white for operator input lines on a styled TTY.
pub const INPUT_TEXT: &str = "\x1b[1m\x1b[97m";

/// Enable ANSI styling only on an interactive TTY when `NO_COLOR` is unset or empty.
/// Per https://no-color.org/, an empty `NO_COLOR=""` does not disable color.
pub fn color_enabled_for(is_tty: bool, no_color: Option<&str>) -> bool {
    is_tty && no_color.is_none_or(str::is_empty)
}

/// Whether this process should emit ANSI styling to the interactive terminal.
pub fn color_enabled() -> bool {
    let tty = std::io::stdout().is_terminal() && std::io::stderr().is_terminal();
    color_enabled_for(tty, std::env::var("NO_COLOR").ok().as_deref())
}

/// The terminal's width in columns, from stdout (falling back to stderr, then 80).
pub fn terminal_width() -> usize {
    for fd in [libc::STDOUT_FILENO, libc::STDERR_FILENO] {
        // SAFETY: TIOCGWINSZ writes a winsize into the zeroed struct passed;
        // the result is read only when the ioctl reports success.
        unsafe {
            let mut size: libc::winsize = std::mem::zeroed();
            if libc::ioctl(fd, libc::TIOCGWINSZ, &mut size) == 0 && size.ws_col > 0 {
                return size.ws_col as usize;
            }
        }
    }
    80
}

/// Dim secondary metadata (activity, evidence, receipt footers) on a color TTY.
pub fn dim(text: &str, color: bool) -> String {
    if !color || text.is_empty() {
        return text.to_string();
    }
    format!("{DIM}{text}{RESET}")
}

/// A restrained horizontal rule spanning the full terminal width above the REPL
/// prompt on a color TTY.
pub fn prompt_divider(width: usize, color: bool) -> String {
    if !color {
        return String::new();
    }
    let cols = width.max(1);
    format!("\n{DIM}{}{RESET}\n", "─".repeat(cols))
}

/// Prompt text passed to rustyline; mirrors the `dyfj ❯ ` glyph of `prototype/src/cli.ts`.
pub fn styled_prompt_text(color: bool) -> &'static str {
    if color { "dyfj ❯ " } else { "dyfj> " }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn color_enabled_respects_tty_and_no_color() {
        assert!(color_enabled_for(true, None));
        assert!(color_enabled_for(true, Some("")));
        assert!(!color_enabled_for(true, Some("1")));
        assert!(!color_enabled_for(true, Some("true")));
        assert!(!color_enabled_for(false, None));
        assert!(!color_enabled_for(false, Some("")));
    }

    #[test]
    fn dim_and_prompt_helpers_gate_on_color() {
        assert_eq!(dim("meta", true), "\x1b[2mmeta\x1b[0m");
        assert_eq!(dim("meta", false), "meta");
        assert_eq!(dim("", true), "");
        assert_eq!(styled_prompt_text(true), "dyfj ❯ ");
        assert_eq!(styled_prompt_text(false), "dyfj> ");
        assert_eq!(prompt_divider(80, false), "");
        let div = prompt_divider(180, true);
        assert!(div.contains("\x1b[2m"));
        assert!(div.contains('─'));
        assert!(div.ends_with("\x1b[0m\n"));
        assert_eq!(div.matches('─').count(), 180);
        assert_eq!(prompt_divider(0, true).matches('─').count(), 1);
    }
}
