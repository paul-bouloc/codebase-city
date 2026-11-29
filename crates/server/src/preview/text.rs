//! The two families of the interface, embedded, and the width text takes
//! once drawn.

use std::fmt::Write as _;
use std::sync::{Arc, OnceLock};

use resvg::usvg::{self, fontdb};

pub const SANS: &str = "Space Grotesk";
pub const MONO: &str = "JetBrains Mono";

/// A JetBrains Mono character is 0.6 em wide, whatever it is.
const MONO_ADVANCE: f32 = 0.6;

const FONTS: [&[u8]; 5] = [
    include_bytes!("../../assets/fonts/SpaceGrotesk-Regular.ttf"),
    include_bytes!("../../assets/fonts/SpaceGrotesk-Medium.ttf"),
    include_bytes!("../../assets/fonts/SpaceGrotesk-SemiBold.ttf"),
    include_bytes!("../../assets/fonts/JetBrainsMono-Regular.ttf"),
    include_bytes!("../../assets/fonts/JetBrainsMono-Bold.ttf"),
];

/// A face at a size.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Font {
    pub family: &'static str,
    pub weight: u16,
    pub size: f32,
}

impl Font {
    pub const fn sans(weight: u16, size: f32) -> Self {
        Self {
            family: SANS,
            weight,
            size,
        }
    }

    pub const fn mono(weight: u16, size: f32) -> Self {
        Self {
            family: MONO,
            weight,
            size,
        }
    }

    /// The attributes of a `<text>` in this font.
    pub fn attributes(&self) -> String {
        format!(
            r#"font-family="{}" font-weight="{}" font-size="{}""#,
            self.family, self.weight, self.size
        )
    }

    /// How wide `text` is once drawn, in pixels: exact for the monospaced
    /// family, measured on its outlines for the other.
    pub fn width(&self, text: &str) -> f32 {
        if self.family == MONO {
            return text.chars().count() as f32 * MONO_ADVANCE * self.size;
        }
        let mut svg =
            String::from(r#"<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="400">"#);
        let _ = write!(
            svg,
            r#"<text x="0" y="200" {}>{}</text></svg>"#,
            self.attributes(),
            escape(text)
        );
        usvg::Tree::from_str(&svg, &options())
            .ok()
            .and_then(|tree| tree.root().bounding_box())
            .map_or(0.0, |bounds| bounds.width())
    }
}

/// The embedded fonts, loaded once.
fn database() -> Arc<fontdb::Database> {
    static DATABASE: OnceLock<Arc<fontdb::Database>> = OnceLock::new();
    Arc::clone(DATABASE.get_or_init(|| {
        let mut database = fontdb::Database::new();
        for font in FONTS {
            database.load_font_data(font.to_vec());
        }
        database.set_sans_serif_family(SANS);
        database.set_monospace_family(MONO);
        Arc::new(database)
    }))
}

/// What to read the preview's SVG with: the embedded fonts, and nothing
/// from the disk or the network.
pub fn options() -> usvg::Options<'static> {
    usvg::Options {
        font_family: SANS.into(),
        fontdb: database(),
        ..usvg::Options::default()
    }
}

/// Text made safe inside an XML element or a quoted attribute.
pub fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for character in text.chars() {
        match character {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c if is_xml_char(c) => out.push(c),
            // Refused by XML 1.0 even escaped: the whole SVG would be.
            _ => {}
        }
    }
    out
}

/// A character XML 1.0 accepts (its `Char` production). Folder names
/// from a repository can hold any other.
fn is_xml_char(character: char) -> bool {
    matches!(character,
        '\t' | '\n' | '\r' | '\u{20}'..='\u{D7FF}' | '\u{E000}'..='\u{FFFD}' | '\u{10000}'..)
}

/// `text` cut with "…" so it is no wider than `width` in `font`.
pub fn truncate(text: &str, font: Font, width: f32) -> String {
    if font.width(text) <= width {
        return text.to_owned();
    }
    let characters: Vec<char> = text.chars().collect();
    // The longest prefix that fits with its ellipsis.
    let (mut low, mut high) = (0, characters.len());
    while low < high {
        let middle = (low + high).div_ceil(2);
        let candidate: String = characters[..middle].iter().chain(['…'].iter()).collect();
        if font.width(&candidate) <= width {
            low = middle;
        } else {
            high = middle - 1;
        }
    }
    characters[..low].iter().chain(['…'].iter()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_face_is_found() {
        let database = database();
        // JetBrains Mono Bold declares a weight of 558: the nearest to 700.
        for (family, weight, file) in [
            (SANS, 400, "SpaceGrotesk-Regular"),
            (SANS, 500, "SpaceGrotesk-Medium"),
            (SANS, 600, "SpaceGrotesk-SemiBold"),
            (MONO, 400, "JetBrainsMono-Regular"),
            (MONO, 700, "JetBrainsMono-Bold"),
        ] {
            let query = fontdb::Query {
                families: &[fontdb::Family::Name(family)],
                weight: fontdb::Weight(weight),
                ..fontdb::Query::default()
            };
            let id = database.query(&query).unwrap();
            let face = database.face(id).unwrap();
            assert_eq!(face.post_script_name, file, "{family} {weight}");
        }
    }

    #[test]
    fn sans_text_is_measured() {
        let font = Font::sans(500, 20.0);
        let short = font.width("Go");
        let long = font.width("TypeScript 94% · JavaScript 3%");
        assert!(short > 10.0 && short < 40.0, "{short}");
        assert!(long > 200.0 && long < 340.0, "{long}");
        assert!(Font::sans(600, 40.0).width("Go") > short);
    }

    #[test]
    fn mono_text_is_counted() {
        assert!((Font::mono(700, 40.0).width("vscode") - 144.0).abs() < 0.01);
    }

    #[test]
    fn text_is_escaped() {
        assert_eq!(
            escape(r#"<a href="x">&'</a>"#),
            "&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;"
        );
        assert_eq!(escape("a\u{0}b\u{1b}c"), "abc");
        assert_eq!(escape("a\u{FFFE}b\u{FFFF}c\té😀"), "abc\té😀");
    }

    #[test]
    fn long_text_is_cut_to_fit() {
        let font = Font::mono(400, 10.0);
        assert_eq!(truncate("acme", font, 100.0), "acme");
        // 6 px a character: 9 and the ellipsis make 60.
        assert_eq!(truncate("a-very-long-owner", font, 60.0), "a-very-lo…");
        assert_eq!(truncate("abc", font, 1.0), "…");
    }
}
