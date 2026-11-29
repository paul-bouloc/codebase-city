//! The cream card on the left of the preview: the logo, then at the bottom
//! the repository's name, its numbers and its languages.

use std::fmt::Write as _;

use super::summary::{Share, Summary, percent};
use super::text::{Font, escape, truncate};

pub const LEFT: f32 = 48.0;
pub const TOP: f32 = 48.0;
pub const WIDTH: f32 = 380.0;
pub const HEIGHT: f32 = 630.0 - 2.0 * TOP;
const PADDING: f32 = 32.0;
const INNER: f32 = WIDTH - 2.0 * PADDING;
const RADIUS: f32 = 24.0;

const CREAM: &str = "#FFFAF0";
const TEXT_PRIMARY: &str = "#23313A";
const TEXT_SECONDARY: &str = "#56656B";
const TEXT_BODY: &str = "#3C4A52";
const METER_EMPTY: &str = "#E2D6BE";

const TITLE: Font = Font::sans(600, 22.0);
const OWNER: Font = Font::mono(400, 18.0);
const NAME: Font = Font::mono(700, 52.0);
const LONG_NAME: Font = Font::mono(700, 40.0);
const SMALL_NAME: Font = Font::mono(700, 32.0);
const NUMBERS: Font = Font::sans(500, 19.0);
const LANGUAGES: Font = Font::sans(400, 15.0);

/// Characters past which a name is long (spec 07).
const LONG: usize = 12;
/// Languages named under the bar, at most.
const NAMED_LANGUAGES: usize = 3;

/// How a repository's name is set: one or two lines, in one font.
#[derive(Debug, Clone, PartialEq)]
pub struct Name {
    pub font: Font,
    pub lines: Vec<String>,
}

/// The name at 52 px up to 12 characters, 40 px beyond, on two lines after
/// a "-" or a "_" when one is not enough (spec 07). A monospaced name wider
/// than the card at 40 px drops to 32 px; whatever still does not fit is cut
/// with "…", so a name never leaves the card.
pub fn name(name: &str) -> Name {
    if name.chars().count() <= LONG && NAME.width(name) <= INNER {
        return Name {
            font: NAME,
            lines: vec![name.to_owned()],
        };
    }
    let halves = split(name);
    for font in [LONG_NAME, SMALL_NAME] {
        if font.width(name) <= INNER {
            return Name {
                font,
                lines: vec![name.to_owned()],
            };
        }
        if let Some((first, second)) = halves
            && font.width(first) <= INNER
            && font.width(second) <= INNER
        {
            return Name {
                font,
                lines: vec![first.to_owned(), second.to_owned()],
            };
        }
    }
    let font = SMALL_NAME;
    let lines = match halves {
        Some((first, second)) => vec![truncate(first, font, INNER), truncate(second, font, INNER)],
        None => vec![truncate(name, font, INNER)],
    };
    Name { font, lines }
}

/// The name cut after the "-" or "_" that leaves the shorter longest line.
fn split(name: &str) -> Option<(&str, &str)> {
    let length = name.chars().count();
    name.char_indices()
        .filter(|(_, character)| matches!(character, '-' | '_'))
        .map(|(index, character)| index + character.len_utf8())
        .filter(|&end| end < name.len())
        .min_by_key(|&end| {
            let first = name[..end].chars().count();
            first.max(length - first)
        })
        .map(|end| name.split_at(end))
}

/// The card, as SVG elements.
pub fn draw(svg: &mut String, owner: &str, repo: &str, summary: &Summary, languages: &[Share]) {
    let _ = write!(
        svg,
        r#"<rect x="{LEFT}" y="{TOP}" width="{WIDTH}" height="{HEIGHT}" rx="{RADIUS}" fill="{CREAM}" fill-opacity="0.95"/>"#
    );
    let left = LEFT + PADDING;

    // The logo, 32 px, and the site's name beside it.
    let top = TOP + PADDING;
    let _ = write!(
        svg,
        r#"<g transform="translate({left} {top})">{LOGO}</g><text x="{}" y="{}" fill="{TEXT_PRIMARY}" {}>Codebase City</text>"#,
        left + 32.0 + 12.0,
        top + 23.5,
        TITLE.attributes(),
    );

    // Bottom up: languages, their bar, the numbers, the name, the owner.
    let mut baseline = TOP + HEIGHT - PADDING - 3.0;
    let named = named_languages(languages);
    if !named.is_empty() {
        text(svg, left, baseline, LANGUAGES, TEXT_BODY, &named);
        let bar_bottom = baseline - 11.0 - 12.0;
        bar(svg, left, bar_bottom - 10.0, languages);
        baseline = bar_bottom - 10.0 - 18.0;
    }
    text(svg, left, baseline, NUMBERS, TEXT_PRIMARY, &summary.line());

    let name = self::name(repo);
    let line_height = name.font.size * 1.1;
    baseline -= 19.0 * 0.75 + 20.0;
    for (index, line) in name.lines.iter().enumerate().rev() {
        let y = baseline - (name.lines.len() - 1 - index) as f32 * line_height;
        text(svg, left, y, name.font, TEXT_PRIMARY, line);
    }
    let first_top = baseline - (name.lines.len() - 1) as f32 * line_height - name.font.size * 0.73;
    text(
        svg,
        left,
        first_top - 10.0,
        OWNER,
        TEXT_SECONDARY,
        &truncate(&format!("{owner}/"), OWNER, INNER),
    );
}

fn text(svg: &mut String, x: f32, y: f32, font: Font, fill: &str, content: &str) {
    let _ = write!(
        svg,
        r#"<text x="{x}" y="{y}" fill="{fill}" {}>{}</text>"#,
        font.attributes(),
        escape(content)
    );
}

/// "TypeScript 94% · JavaScript 3% · CSS 2%": three languages at most, and
/// fewer when they would not fit on one line.
pub fn named_languages(languages: &[Share]) -> String {
    (1..=languages.len().min(NAMED_LANGUAGES))
        .rev()
        .map(|count| {
            languages[..count]
                .iter()
                .map(|share| format!("{} {}", share.language.name(), percent(share.share)))
                .collect::<Vec<_>>()
                .join(" · ")
        })
        .find(|line| LANGUAGES.width(line) <= INNER)
        .unwrap_or_default()
}

/// The 10 px bar split by language, 2 px apart, each segment at least 3 px,
/// as the About panel draws it.
fn bar(svg: &mut String, left: f32, top: f32, languages: &[Share]) {
    const HEIGHT: f32 = 10.0;
    const GAP: f32 = 2.0;
    const MIN: f32 = 3.0;
    let _ = write!(
        svg,
        r#"<clipPath id="bar"><rect x="{left}" y="{top}" width="{INNER}" height="{HEIGHT}" rx="5"/></clipPath><rect x="{left}" y="{top}" width="{INNER}" height="{HEIGHT}" rx="5" fill="{METER_EMPTY}"/><g clip-path="url(#bar)">"#
    );
    let gaps = GAP * languages.len().saturating_sub(1) as f32;
    let room = (INNER - gaps - MIN * languages.len() as f32).max(0.0);
    let mut x = left;
    for share in languages {
        let width = MIN + room * share.share as f32;
        let _ = write!(
            svg,
            r#"<rect x="{x:.2}" y="{top}" width="{width:.2}" height="{HEIGHT}" fill="{}"/>"#,
            share.language.colour()
        );
        x += width + GAP;
    }
    svg.push_str("</g>");
}

/// The favicon's drawing, 32 × 32.
const LOGO: &str = r##"<path d="M7 0h18a7 7 0 0 1 7 7v18a7 7 0 0 1-7 7H7a7 7 0 0 1-7-7V7a7 7 0 0 1 7-7Z" fill="#86C8C5"/><path d="M5 23 a11 4.5 0 1 0 22 0 a11 4.5 0 1 0 -22 0Z" fill="#D2AE84"/><path d="M5 21.5 a11 4.5 0 1 0 22 0 a11 4.5 0 1 0 -22 0Z" fill="#F2E2BE"/><path d="M14 9 L17 10.5 L17 22.5 L14 21Z" fill="#23313A"/><path d="M17 10.5 L20 9 L20 21 L17 22.5Z" fill="#4A5C66"/><path d="M17 7.5 L20 9 L17 10.5 L14 9Z" fill="#FFFAF0"/><path d="M9.5 16 L12.5 17.5 L12.5 23.5 L9.5 22Z" fill="#23313A"/><path d="M12.5 17.5 L15.5 16 L15.5 22 L12.5 23.5Z" fill="#4A5C66"/><path d="M12.5 14.5 L15.5 16 L12.5 17.5 L9.5 16Z" fill="#FFFAF0"/><path d="M15.7 5.9 a1.3 1.3 0 1 0 2.6 0 a1.3 1.3 0 1 0 -2.6 0Z" fill="#E3872D"/>"##;

#[cfg(test)]
mod tests {
    use super::super::summary::Language;
    use super::*;

    fn lines(name: &Name) -> Vec<&str> {
        name.lines.iter().map(String::as_str).collect()
    }

    #[test]
    fn a_short_name_is_large() {
        let set = name("vscode");
        assert_eq!(set.font, NAME);
        assert_eq!(lines(&set), ["vscode"]);
    }

    #[test]
    fn a_name_past_twelve_characters_is_smaller() {
        // 12 characters at 52 px are wider than the card: 40 px already.
        let twelve = name("typescriptjs");
        assert_eq!(twelve.font, LONG_NAME);
        let thirteen = name("create-a-repo");
        assert_eq!(thirteen.font, LONG_NAME);
        assert_eq!(lines(&thirteen), ["create-a-repo"]);
    }

    #[test]
    fn a_very_long_name_breaks_after_a_dash_or_an_underscore() {
        let set = name("my_very_long_project_name");
        assert_eq!(set.font, LONG_NAME);
        assert_eq!(lines(&set), ["my_very_long_", "project_name"]);
        // 16 characters are too wide at 40 px.
        let set = name("awesome-machine-learning");
        assert_eq!(set.font, SMALL_NAME);
        assert_eq!(lines(&set), ["awesome-", "machine-learning"]);
    }

    #[test]
    fn a_long_name_without_a_break_gets_smaller() {
        let set = name("verylongreponame");
        assert_eq!(set.font, SMALL_NAME);
        assert_eq!(lines(&set), ["verylongreponame"]);
    }

    #[test]
    fn a_name_that_cannot_fit_is_cut() {
        let set = name("averyveryverylongrepositoryname");
        assert_eq!(set.lines.len(), 1);
        assert!(set.lines[0].ends_with('…'));
        assert!(SMALL_NAME.width(&set.lines[0]) <= INNER);
        // A half still too long after the break is cut too.
        let set = name("a-supercalifragilisticexpialidocious");
        assert_eq!(set.lines[0], "a-");
        assert!(set.lines[1].ends_with('…'));
    }

    #[test]
    fn a_trailing_dash_is_not_a_break() {
        assert_eq!(split("abc-"), None);
        assert_eq!(split("a-b"), Some(("a-", "b")));
    }

    #[test]
    fn languages_are_named_as_long_as_they_fit() {
        let share = |language, share| Share { language, share };
        let three = [
            share(Language::TypeScript, 0.94),
            share(Language::JavaScript, 0.03),
            share(Language::Css, 0.02),
        ];
        assert_eq!(
            named_languages(&three),
            "TypeScript 94% · JavaScript 3% · CSS 2%"
        );
        assert_eq!(named_languages(&[]), "");
        let wide = [
            share(Language::TypeScript, 0.45),
            share(Language::JavaScript, 0.35),
            share(Language::Python, 0.15),
            share(Language::Other, 0.05),
        ];
        let line = named_languages(&wide);
        assert!(LANGUAGES.width(&line) <= INNER, "{line}");
        assert!(
            line.starts_with("TypeScript 45% · JavaScript 35%"),
            "{line}"
        );
    }
}
