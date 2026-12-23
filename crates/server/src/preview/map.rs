//! The archipelago seen from above, drawn from the result's layout: islands
//! of sand on their cliffs, parcels of meadow, a square per file in the
//! colour the city paints it, wooden bridges and the islands' names.

use std::fmt::Write as _;

use model::{AnalysisResult, ParcelNature, Scope};

use super::text::{Font, escape};

/// Where the plateaus may lie: right of the card, 32 px from the edges,
/// with room around for their shoals and cliffs, and above for the names of
/// the top islands.
const LEFT: f32 = super::card::LEFT + super::card::WIDTH + 32.0 + MAX_SHOAL;
const RIGHT: f32 = super::WIDTH as f32 - 32.0 - MAX_SHOAL;
const TOP: f32 = 32.0 + 16.0 + MAX_SHOAL;
const BOTTOM: f32 = super::HEIGHT as f32 - 32.0 - MAX_SHOAL - MAX_CLIFF;

pub const SHOAL: &str = "#6DB3B1";
pub const CLIFF: &str = "#D2AE84";
pub const SAND: &str = "#F2E2BE";
pub const MEADOW: &str = "#C5DFA4";
pub const MEADOW_EDGE: &str = "#B2D18E";
pub const PARK: &str = "#A9D08A";
pub const CONCRETE: &str = "#E2DCCF";
pub const WOOD: &str = "#A97C50";
const LABEL: &str = "#23313A";
const LABEL_FONT: Font = Font::sans(600, 12.0);

/// Lengths of the layout, in tenths of a unit.
pub const LOT: f32 = 20.0;
/// A building's side on its lot.
pub const BUILDING: f32 = 12.0;
/// Room between a grid's lots and the edge of its ground, as the city has it.
pub const LOT_MARGIN: f32 = 3.0;
const SHOAL_WIDTH: f32 = 16.0;
const CLIFF_HEIGHT: f32 = 8.0;
const BRIDGE_WIDTH: f32 = 12.0;
/// Bounds in pixels, so a small city does not draw thick borders.
const MAX_SHOAL: f32 = 10.0;
const MAX_CLIFF: f32 = 5.0;
const MAX_BRIDGE: f32 = 6.0;
/// Pixels per tenth at most, so a tiny city is not blown up: a lot is 16 px.
const MAX_SCALE: f32 = 0.8;
/// A name wider than its island by more than this is left out.
const LABEL_OVERHANG: f32 = 40.0;
/// Islands that face each other over less than this get no bridge.
const BRIDGE_MIN_FACING: u32 = 40;

/// The colours the city paints a building in (`web/src/city/buildings/buildings.ts`).
pub const BUILDING_COLOURS: [(&str, &str); 4] = [
    ("TypeScript", "#5A8EDB"),
    ("JavaScript", "#E2B23A"),
    ("Python", "#3572A5"),
    ("Go", "#00ADD8"),
];
pub const TEST_COLOUR: &str = "#CFC7B8";
/// Shades of concrete for the languages the analyzer does not read.
pub const CONCRETE_TINTS: [(&str, &str); 5] = [
    ("docs", "#D9D5CC"),
    ("markup", "#DED3C3"),
    ("data", "#CFD4D3"),
    ("styles", "#DCCFD0"),
    ("scripts", "#D3D2C0"),
];
/// The family of each language the analyzer does not read; docs otherwise
/// (`web/src/city/world/from-result.ts`).
pub const FAMILIES: [(&str, &str); 16] = [
    ("HTML", "markup"),
    ("XML", "markup"),
    ("SVG", "markup"),
    ("Vue", "markup"),
    ("Svelte", "markup"),
    ("JSON", "data"),
    ("YAML", "data"),
    ("TOML", "data"),
    ("SQL", "data"),
    ("Protocol Buffers", "data"),
    ("CSS", "styles"),
    ("SCSS", "styles"),
    ("Less", "styles"),
    ("Shell", "scripts"),
    ("Dockerfile", "scripts"),
    ("Makefile", "scripts"),
];

/// A rectangle in pixels, y down.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Box {
    x: f32,
    y: f32,
    width: f32,
    height: f32,
}

impl Box {
    fn intersects(&self, other: &Box) -> bool {
        self.x < other.x + other.width
            && other.x < self.x + self.width
            && self.y < other.y + other.height
            && other.y < self.y + self.height
    }
}

/// From the layout's tenths, y up, to the image's pixels, y down.
struct Frame {
    scale: f32,
    left: f32,
    top: f32,
    height: f32,
}

impl Frame {
    fn new(width: u32, height: u32) -> Self {
        let (width, height) = (width.max(1) as f32, height.max(1) as f32);
        let scale = ((RIGHT - LEFT) / width)
            .min((BOTTOM - TOP) / height)
            .min(MAX_SCALE);
        Self {
            scale,
            left: LEFT + (RIGHT - LEFT - width * scale) / 2.0,
            top: TOP + (BOTTOM - TOP - height * scale) / 2.0,
            height,
        }
    }

    fn length(&self, tenths: f32) -> f32 {
        tenths * self.scale
    }

    /// A rectangle given by its south-west corner and its size.
    fn rect(&self, x: f32, y: f32, width: f32, height: f32) -> Box {
        Box {
            x: self.left + x * self.scale,
            y: self.top + (self.height - y - height) * self.scale,
            width: width * self.scale,
            height: height * self.scale,
        }
    }
}

fn rect(svg: &mut String, b: Box, fill: &str) {
    let _ = write!(
        svg,
        r#"<rect x="{:.1}" y="{:.1}" width="{:.1}" height="{:.1}" fill="{fill}"/>"#,
        b.x, b.y, b.width, b.height
    );
}

/// The map, as SVG elements. A city without islands draws nothing.
pub fn draw(svg: &mut String, result: &AnalysisResult) {
    let layout = &result.layout;
    let frame = Frame::new(layout.width, layout.height);
    let plateaus: Vec<Box> = (0..layout.islands.x.len())
        .map(|island| {
            frame.rect(
                layout.islands.x[island] as f32,
                layout.islands.y[island] as f32,
                layout.islands.width[island] as f32,
                layout.islands.height[island] as f32,
            )
        })
        .collect();
    if plateaus.is_empty() {
        return;
    }
    let cliff = frame.length(CLIFF_HEIGHT).clamp(1.5, MAX_CLIFF);
    let shoal = frame.length(SHOAL_WIDTH).clamp(3.0, MAX_SHOAL);
    for plateau in &plateaus {
        let _ = write!(
            svg,
            r#"<rect x="{:.1}" y="{:.1}" width="{:.1}" height="{:.1}" rx="{:.1}" fill="{SHOAL}"/>"#,
            plateau.x - shoal,
            plateau.y - shoal,
            plateau.width + 2.0 * shoal,
            plateau.height + cliff + 2.0 * shoal,
            shoal
        );
    }
    let bridge_width = frame.length(BRIDGE_WIDTH).clamp(2.0, MAX_BRIDGE);
    for bridge in bridges(result) {
        let mut b = frame.rect(bridge.x, bridge.y, bridge.width, bridge.height);
        // Narrowed about its middle, along its short side.
        if bridge.width == BRIDGE_WIDTH {
            b.x += (b.width - bridge_width) / 2.0;
            b.width = bridge_width;
        } else {
            b.y += (b.height - bridge_width) / 2.0;
            b.height = bridge_width;
        }
        rect(svg, b, WOOD);
    }
    for plateau in &plateaus {
        rect(
            svg,
            Box {
                y: plateau.y + cliff,
                ..*plateau
            },
            CLIFF,
        );
        rect(svg, *plateau, SAND);
    }

    let parcels = &layout.parcels;
    let edge = frame.length(1.0);
    for parcel in 0..parcels.dir.len() {
        let b = frame.rect(
            parcels.x[parcel] as f32,
            parcels.y[parcel] as f32,
            parcels.width[parcel] as f32,
            parcels.height[parcel] as f32,
        );
        let fill = ground(parcels.nature[parcel]);
        if edge >= 0.3 {
            let _ = write!(
                svg,
                r#"<rect x="{:.1}" y="{:.1}" width="{:.1}" height="{:.1}" fill="{fill}" stroke="{MEADOW_EDGE}" stroke-width="{:.2}"/>"#,
                b.x, b.y, b.width, b.height, edge
            );
        } else {
            rect(svg, b, fill);
        }
    }
    let grids = &layout.grids;
    for grid in 0..grids.dir.len() {
        let b = frame.rect(
            grids.x[grid] as f32 - LOT_MARGIN,
            grids.y[grid] as f32 - LOT_MARGIN,
            grids.columns[grid] as f32 * LOT + 2.0 * LOT_MARGIN,
            grids.rows[grid] as f32 * LOT + 2.0 * LOT_MARGIN,
        );
        rect(svg, b, ground(grids.nature[grid]));
    }

    let side = frame.length(BUILDING).max(1.0);
    for file in 0..layout.lots.x.len().min(result.files.language.len()) {
        let x = frame.left + layout.lots.x[file] as f32 * frame.scale - side / 2.0;
        let y = frame.top + (frame.height - layout.lots.y[file] as f32) * frame.scale - side / 2.0;
        let b = Box {
            x,
            y,
            width: side,
            height: side,
        };
        rect(svg, b, building_colour(result, file));
    }

    labels(svg, result, &plateaus, shoal, cliff);
}

fn ground(nature: ParcelNature) -> &'static str {
    match nature {
        ParcelNature::Normal => MEADOW,
        ParcelNature::Tests => PARK,
        ParcelNature::Unanalyzed => CONCRETE,
    }
}

/// A file's colour in the city: its language's, pale for a test, a shade
/// of concrete for a language the analyzer does not read.
fn building_colour(result: &AnalysisResult, file: usize) -> &'static str {
    let name = usize::try_from(result.files.language[file])
        .ok()
        .and_then(|index| result.languages.get(index))
        .map_or("", String::as_str);
    let Some(&(_, colour)) = BUILDING_COLOURS
        .iter()
        .find(|(language, _)| *language == name)
    else {
        let family = FAMILIES
            .iter()
            .find(|(language, _)| *language == name)
            .map_or("docs", |&(_, family)| family);
        return CONCRETE_TINTS
            .iter()
            .find(|(name, _)| *name == family)
            .map_or(CONCRETE_TINTS[0].1, |&(_, tint)| tint);
    };
    match result.files.scope.get(file) {
        Some(Scope::Test | Scope::Fixture) => TEST_COLOUR,
        _ => colour,
    }
}

/// A bridge, in tenths, y up.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bridge {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

/// A straight bridge between each two linked islands that face each other
/// across open water: none where another island stands in the way.
pub fn bridges(result: &AnalysisResult) -> Vec<Bridge> {
    let islands = &result.layout.islands;
    let plateau = |island: u32| -> Option<[u32; 4]> {
        let index = usize::try_from(island).ok()?;
        Some([
            *islands.x.get(index)?,
            *islands.y.get(index)?,
            *islands.width.get(index)?,
            *islands.height.get(index)?,
        ])
    };
    let mut pairs: Vec<(u32, u32)> = result
        .links
        .from
        .iter()
        .zip(&result.links.to)
        .map(|(&from, &to)| (from.min(to), from.max(to)))
        .filter(|(a, b)| a != b)
        .collect();
    pairs.sort_unstable();
    pairs.dedup();

    let mut bridges = Vec::new();
    for (a, b) in pairs {
        let (Some(first), Some(second)) = (plateau(a), plateau(b)) else {
            continue;
        };
        let Some(bridge) = across(first, second) else {
            continue;
        };
        let blocked = (0..islands.x.len()).any(|other| {
            let other = [
                islands.x[other],
                islands.y[other],
                islands.width[other],
                islands.height[other],
            ];
            other != first
                && other != second
                && (other[0] as f32) < bridge.x + bridge.width
                && bridge.x < (other[0] + other[2]) as f32
                && (other[1] as f32) < bridge.y + bridge.height
                && bridge.y < (other[1] + other[3]) as f32
        });
        if !blocked {
            bridges.push(bridge);
        }
    }
    bridges
}

/// The bridge between two plateaus facing each other over open water, in
/// the middle of the side they share.
fn across(a: [u32; 4], b: [u32; 4]) -> Option<Bridge> {
    let [ax, ay, aw, ah] = a;
    let [bx, by, bw, bh] = b;
    let half = BRIDGE_WIDTH / 2.0;
    // Facing north and south.
    let low = ax.max(bx);
    let high = (ax + aw).min(bx + bw);
    if high >= low + BRIDGE_MIN_FACING {
        let (south_top, north_bottom) = if ay + ah <= by {
            (ay + ah, by)
        } else if by + bh <= ay {
            (by + bh, ay)
        } else {
            return None;
        };
        let middle = (low + high) as f32 / 2.0;
        return Some(Bridge {
            x: middle - half,
            y: south_top as f32,
            width: BRIDGE_WIDTH,
            height: (north_bottom - south_top) as f32,
        });
    }
    // Facing east and west.
    let low = ay.max(by);
    let high = (ay + ah).min(by + bh);
    if high >= low + BRIDGE_MIN_FACING {
        let (west_right, east_left) = if ax + aw <= bx {
            (ax + aw, bx)
        } else if bx + bw <= ax {
            (bx + bw, ax)
        } else {
            return None;
        };
        let middle = (low + high) as f32 / 2.0;
        return Some(Bridge {
            x: west_right as f32,
            y: middle - half,
            width: (east_left - west_right) as f32,
            height: BRIDGE_WIDTH,
        });
    }
    None
}

/// Each island's name above its shoal, the largest islands first, where it
/// is not much wider than the island nor wider than the map, and covers
/// neither an island nor another name.
fn labels(svg: &mut String, result: &AnalysisResult, plateaus: &[Box], shoal: f32, cliff: f32) {
    let mut order: Vec<usize> = (0..plateaus.len()).collect();
    order.sort_by(|&a, &b| {
        let area = |island: usize| plateaus[island].width * plateaus[island].height;
        area(b).total_cmp(&area(a)).then(a.cmp(&b))
    });
    let islands: Vec<Box> = plateaus
        .iter()
        .map(|plateau| Box {
            x: plateau.x - shoal,
            y: plateau.y - shoal,
            width: plateau.width + 2.0 * shoal,
            height: plateau.height + cliff + 2.0 * shoal,
        })
        .collect();
    let mut placed: Vec<Box> = Vec::new();
    for island in order {
        let Some(name) = result
            .islands
            .dir
            .get(island)
            .and_then(|&dir| usize::try_from(dir).ok())
            .and_then(|dir| result.dirs.name.get(dir))
            .filter(|name| !name.is_empty())
        else {
            continue;
        };
        let width = LABEL_FONT.width(name);
        let plateau = plateaus[island];
        if width > plateau.width + LABEL_OVERHANG || width > RIGHT - LEFT {
            continue;
        }
        let baseline = plateau.y - shoal - 4.0;
        // Kept on the map; `clamp` would panic for a name wider than it.
        let x = (plateau.x + plateau.width / 2.0 - width / 2.0)
            .min(RIGHT + 16.0 - width)
            .max(LEFT - 16.0);
        let room = Box {
            x: x - 2.0,
            y: baseline - 10.0,
            width: width + 4.0,
            height: 13.0,
        };
        let clear = room.y >= 4.0
            && !islands.iter().any(|other| other.intersects(&room))
            && !placed.iter().any(|other| other.intersects(&room));
        if !clear {
            continue;
        }
        placed.push(room);
        let _ = write!(
            svg,
            r#"<text x="{x:.1}" y="{baseline:.1}" fill="{LABEL}" {}>{}</text>"#,
            LABEL_FONT.attributes(),
            escape(name)
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BUILDINGS_TS: &str = include_str!("../../../../web/src/city/buildings/buildings.ts");
    const FROM_RESULT_TS: &str = include_str!("../../../../web/src/city/world/from-result.ts");

    /// `name: srgb('#5A8EDB')` in the city's code, whatever the case of the colour.
    fn painted(name: &str, colour: &str) -> bool {
        BUILDINGS_TS
            .to_ascii_lowercase()
            .contains(&format!("{name}: srgb('{colour}')").to_ascii_lowercase())
    }

    #[test]
    fn buildings_take_the_colours_of_the_city() {
        for (language, colour) in BUILDING_COLOURS {
            assert!(
                painted(&language.to_ascii_lowercase(), colour),
                "{language}"
            );
        }
        for (family, tint) in CONCRETE_TINTS {
            assert!(painted(family, tint), "{family}");
        }
        assert!(
            BUILDINGS_TS.contains(&format!("const TEST_COLOUR = srgb('{TEST_COLOUR}')")),
            "tests"
        );
    }

    #[test]
    fn languages_fall_in_the_families_of_the_city() {
        for (language, family) in FAMILIES {
            let key = if language.contains(' ') {
                format!("'{language}'")
            } else {
                language.to_owned()
            };
            assert!(
                FROM_RESULT_TS.contains(&format!("  {key}: '{family}',")),
                "{language}"
            );
        }
        let listed = FROM_RESULT_TS
            .split("const FAMILIES")
            .nth(1)
            .and_then(|rest| rest.split('}').next())
            .unwrap()
            .matches(": '")
            .count();
        assert_eq!(listed, FAMILIES.len());
    }

    #[test]
    fn islands_one_above_the_other_get_a_bridge_in_the_middle() {
        let south = [0, 0, 100, 50];
        let north = [20, 80, 100, 50];
        let bridge = across(south, north).unwrap();
        assert_eq!(
            bridge,
            Bridge {
                x: 60.0 - 6.0,
                y: 50.0,
                width: 12.0,
                height: 30.0
            }
        );
        assert_eq!(across(north, south), Some(bridge));
    }

    #[test]
    fn islands_side_by_side_get_a_bridge_across() {
        let west = [0, 0, 50, 100];
        let east = [90, 40, 50, 100];
        assert_eq!(
            across(east, west),
            Some(Bridge {
                x: 50.0,
                y: 70.0 - 6.0,
                width: 40.0,
                height: 12.0
            })
        );
    }

    #[test]
    fn islands_that_barely_face_get_no_bridge() {
        assert_eq!(across([0, 0, 50, 50], [30, 80, 50, 50]), None);
        assert_eq!(across([0, 0, 50, 50], [80, 80, 50, 50]), None);
    }

    #[test]
    fn a_tiny_city_is_not_blown_up() {
        let frame = Frame::new(100, 50);
        assert!((frame.length(LOT) - 16.0).abs() < 0.01);
        let whole = frame.rect(0.0, 0.0, 100.0, 50.0);
        assert!((whole.x + whole.width / 2.0 - (LEFT + RIGHT) / 2.0).abs() < 0.01);
    }

    #[test]
    fn the_map_keeps_its_proportions_and_its_place() {
        let frame = Frame::new(2000, 1000);
        let whole = frame.rect(0.0, 0.0, 2000.0, 1000.0);
        assert!((whole.width / whole.height - 2.0).abs() < 1e-4);
        assert!(whole.x >= LEFT - 0.01 && whole.x + whole.width <= RIGHT + 0.01);
        assert!(whole.y >= TOP - 0.01 && whole.y + whole.height <= BOTTOM + 0.01);
        // North is up: the north-west corner is at the top left.
        let corner = frame.rect(0.0, 900.0, 100.0, 100.0);
        assert!((corner.y - whole.y).abs() < 0.01);
    }
}
