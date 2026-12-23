//! The social preview of a city: a 1200 × 630 PNG of its archipelago seen
//! from above, with its name and numbers on a cream card. Written as SVG,
//! then drawn by `resvg`, from the result alone: no 3D, nothing from the
//! disk or the network.

pub mod card;
pub mod map;
pub mod summary;
pub mod text;

use std::panic::{AssertUnwindSafe, catch_unwind};

use model::AnalysisResult;
use resvg::{tiny_skia, usvg};

pub use summary::Summary;

pub const WIDTH: u32 = 1200;
pub const HEIGHT: u32 = 630;

pub const SEA: &str = "#4F9DA2";
/// The sea's grid: a line every 40 px.
const GRID: u32 = 40;

#[derive(Debug, thiserror::Error)]
pub enum PreviewError {
    #[error("could not read the preview's SVG: {0}")]
    Svg(#[from] usvg::Error),
    #[error("could not encode the preview as PNG: {0}")]
    Png(String),
    #[error("drawing the preview panicked")]
    Panicked,
}

/// The preview's SVG.
pub fn svg(result: &AnalysisResult) -> String {
    let mut svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{HEIGHT}" viewBox="0 0 {WIDTH} {HEIGHT}"><rect width="{WIDTH}" height="{HEIGHT}" fill="{SEA}"/>"#
    );
    svg.push_str(r#"<g stroke="white" stroke-opacity="0.07" stroke-width="1">"#);
    for x in (GRID..WIDTH).step_by(GRID as usize) {
        svg.push_str(&format!(
            r#"<line x1="{x}.5" y1="0" x2="{x}.5" y2="{HEIGHT}"/>"#
        ));
    }
    for y in (GRID..HEIGHT).step_by(GRID as usize) {
        svg.push_str(&format!(
            r#"<line x1="0" y1="{y}.5" x2="{WIDTH}" y2="{y}.5"/>"#
        ));
    }
    svg.push_str("</g>");
    map::draw(&mut svg, result);
    card::draw(
        &mut svg,
        &result.repo.owner,
        &result.repo.name,
        &Summary::of(result),
        &summary::languages(result),
    );
    svg.push_str("</svg>");
    svg
}

/// The preview as PNG. CPU work: an async caller runs it in
/// `spawn_blocking`. A panic in the renderer is an error, not a crash of
/// the analysis that asked for it.
pub fn png(result: &AnalysisResult) -> Result<Vec<u8>, PreviewError> {
    catch_unwind(AssertUnwindSafe(|| render(&svg(result)))).unwrap_or(Err(PreviewError::Panicked))
}

fn render(svg: &str) -> Result<Vec<u8>, PreviewError> {
    let tree = usvg::Tree::from_str(svg, &text::options())?;
    let mut pixmap = tiny_skia::Pixmap::new(WIDTH, HEIGHT)
        .ok_or_else(|| PreviewError::Png("empty canvas".into()))?;
    resvg::render(
        &tree,
        tiny_skia::Transform::identity(),
        &mut pixmap.as_mut(),
    );
    pixmap
        .encode_png()
        .map_err(|error| PreviewError::Png(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn sample() -> AnalysisResult {
        serde_json::from_str(include_str!(
            "../../../web/src/data/generated/sample-result.json"
        ))
        .unwrap()
    }

    #[test]
    fn the_preview_is_a_png_of_the_right_size() {
        let png = png(&sample()).unwrap();
        let pixmap = tiny_skia::Pixmap::decode_png(&png).unwrap();
        assert_eq!((pixmap.width(), pixmap.height()), (WIDTH, HEIGHT));
        // The sea in a corner, the cream card on the left.
        let sea = pixmap.pixel(2, 2).unwrap();
        assert_eq!((sea.red(), sea.green(), sea.blue()), (0x4F, 0x9D, 0xA2));
        let card = pixmap.pixel(300, 200).unwrap();
        assert!(card.red() > 0xF0 && card.green() > 0xF0, "{card:?}");
    }

    #[test]
    fn the_svg_draws_the_city_and_names_it() {
        let result = sample();
        let svg = svg(&result);
        let summary = Summary::of(&result);
        assert!(svg.contains(&format!(">{}/<", result.repo.owner)));
        assert!(svg.contains(&format!(">{}<", result.repo.name)));
        assert!(svg.contains(&summary.line()));
        assert!(svg.matches("#F2E2BE").count() > 1, "islands of sand");
        assert!(usvg::Tree::from_str(&svg, &text::options()).is_ok());
    }

    #[test]
    fn a_city_without_islands_still_has_its_card() {
        let mut result = sample();
        result.layout = model::Layout::default();
        result.islands = model::Islands::default();
        let svg = svg(&result);
        // The logo's island is the only sand left.
        assert_eq!(svg.matches("#F2E2BE").count(), 1);
        assert!(svg.contains("0 islands"));
        assert!(png(&result).is_ok());
    }

    #[test]
    fn an_island_named_wider_than_the_map_is_drawn() {
        let mut result = sample();
        result.dirs.name =
            vec!["a-folder-with-a-very-long-name-".repeat(6); result.dirs.name.len()];
        result.layout.islands.width = vec![100_000; result.layout.islands.width.len()];
        assert!(png(&result).is_ok());
        assert!(!svg(&result).contains("a-folder-with"));
    }

    #[test]
    fn a_name_xml_refuses_does_not_spoil_the_preview() {
        let mut result = sample();
        result.dirs.name = result
            .dirs
            .name
            .iter()
            .map(|name| format!("{name}\u{FFFE}\u{1}"))
            .collect();
        assert!(png(&result).is_ok());
    }

    #[test]
    fn names_from_the_repository_are_escaped() {
        let mut result = sample();
        result.dirs.name = result
            .dirs
            .name
            .iter()
            .map(|name| format!("{name}<&>"))
            .collect();
        let svg = svg(&result);
        assert!(!svg.contains("<&>"));
        assert!(usvg::Tree::from_str(&svg, &text::options()).is_ok());
    }
}
