//! The thumbnail of a city: its main languages and a small map, reduced
//! from the result's layout to what a card of the gallery can show. A few
//! kilobytes for the largest repositories, and bounded for any other.

use std::collections::BTreeMap;

use model::{
    AnalysisResult, CityMap, MAP_HEIGHT, MAP_WIDTH, Paint, ParcelNature, Rects, Scope, Thumbnail,
};

use crate::preview::map::{BUILDING, LOT, LOT_MARGIN, bridges};
use crate::preview::summary::{self, Language};

/// Languages a card shows.
const LANGUAGES: usize = 3;
/// Room around the islands, for their shoals and cliffs.
const MARGIN: f32 = 24.0;
/// Units per tenth at most, so a tiny city is not blown up.
const MAX_SCALE: f32 = 1.2;
/// The grid buildings too close to tell apart are gathered on, about two
/// pixels of a card.
const CELL: u32 = 4;
/// A ground smaller than this on a side is not worth its bytes.
const MIN_GROUND: u32 = 6;

/// Islands on a map: past it, only the largest, without bridges.
const MAX_ISLANDS: usize = 1000;
/// The thinnest a bridge is drawn.
const MIN_BRIDGE: u32 = 2;

/// The thumbnail of `result`.
pub fn of(result: &AnalysisResult) -> Thumbnail {
    Thumbnail {
        languages: languages(result),
        island_count: u32::try_from(result.layout.islands.x.len()).unwrap_or(u32::MAX),
        map: map(result),
    }
}

/// The languages the interface names, or Other for a city that has none.
fn languages(result: &AnalysisResult) -> Vec<String> {
    let shares = summary::languages(result);
    let named: Vec<String> = shares
        .iter()
        .filter(|share| share.language != Language::Other)
        .take(LANGUAGES)
        .map(|share| share.language.name().to_owned())
        .collect();
    if named.is_empty() && !shares.is_empty() {
        return vec![Language::Other.name().to_owned()];
    }
    named
}

/// From the layout's tenths, y up, to the map's units, y down.
struct Frame {
    scale: f32,
    left: f32,
    top: f32,
    height: f32,
}

impl Frame {
    fn new(width: u32, height: u32) -> Self {
        let (width, height) = (width.max(1) as f32, height.max(1) as f32);
        let (map_width, map_height) = (MAP_WIDTH as f32, MAP_HEIGHT as f32);
        let scale = ((map_width - 2.0 * MARGIN) / width)
            .min((map_height - 2.0 * MARGIN) / height)
            .min(MAX_SCALE);
        Self {
            scale,
            left: (map_width - width * scale) / 2.0,
            top: (map_height - height * scale) / 2.0,
            height,
        }
    }

    fn x(&self, x: f32) -> f32 {
        self.left + x * self.scale
    }

    fn y(&self, y: f32) -> f32 {
        self.top + (self.height - y) * self.scale
    }

    /// A rectangle given by its south-west corner and its size: its edges
    /// are rounded, so that neighbours still touch.
    fn rect(&self, x: f32, y: f32, width: f32, height: f32) -> Rect {
        let left = unit(self.x(x), MAP_WIDTH);
        let top = unit(self.y(y + height), MAP_HEIGHT);
        Rect {
            x: left,
            y: top,
            width: unit(self.x(x + width), MAP_WIDTH) - left,
            height: unit(self.y(y), MAP_HEIGHT) - top,
        }
    }
}

/// A length rounded to a unit within the map.
fn unit(value: f32, max: u32) -> u32 {
    value.round().clamp(0.0, max as f32) as u32
}

#[derive(Debug, Clone, Copy)]
struct Rect {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

fn push(rects: &mut Rects, rect: Rect) {
    rects.x.push(rect.x);
    rects.y.push(rect.y);
    rects.width.push(rect.width);
    rects.height.push(rect.height);
}

fn map(result: &AnalysisResult) -> CityMap {
    let layout = &result.layout;
    let frame = Frame::new(layout.width, layout.height);
    let mut map = CityMap::default();
    let islands = shown_islands(&layout.islands);
    for &island in &islands {
        push(
            &mut map.islands,
            frame.rect(
                layout.islands.x[island] as f32,
                layout.islands.y[island] as f32,
                layout.islands.width[island] as f32,
                layout.islands.height[island] as f32,
            ),
        );
    }
    if islands.len() == layout.islands.x.len() {
        for bridge in bridges(result) {
            let rect = frame.rect(bridge.x, bridge.y, bridge.width, bridge.height);
            push(&mut map.bridges, thickened(rect));
        }
    }
    grounds(result, &frame, &mut map);
    buildings(result, &frame, &mut map);
    map
}

/// The islands a map keeps, in the order of the layout.
fn shown_islands(islands: &Rects) -> Vec<usize> {
    let mut shown: Vec<usize> = (0..islands.x.len()).collect();
    if shown.len() > MAX_ISLANDS {
        shown.sort_by_key(|&island| {
            let area = u64::from(islands.width[island]) * u64::from(islands.height[island]);
            std::cmp::Reverse(area)
        });
        shown.truncate(MAX_ISLANDS);
        shown.sort_unstable();
    }
    shown
}

/// A bridge thick enough to be seen, about the same middle.
fn thickened(rect: Rect) -> Rect {
    let width = rect.width.max(MIN_BRIDGE);
    let height = rect.height.max(MIN_BRIDGE);
    Rect {
        x: rect.x.saturating_sub((width - rect.width) / 2),
        y: rect.y.saturating_sub((height - rect.height) / 2),
        width,
        height,
    }
}

/// The parcels, then the ground under each folder's own files where it is
/// not its parcel's.
fn grounds(result: &AnalysisResult, frame: &Frame, map: &mut CityMap) {
    let mut add = |rect: Rect, nature: ParcelNature| {
        if rect.width >= MIN_GROUND && rect.height >= MIN_GROUND {
            push(&mut map.grounds, rect);
            map.natures.push(nature);
        }
    };
    let parcels = &result.layout.parcels;
    for parcel in 0..parcels.dir.len() {
        add(
            frame.rect(
                parcels.x[parcel] as f32,
                parcels.y[parcel] as f32,
                parcels.width[parcel] as f32,
                parcels.height[parcel] as f32,
            ),
            parcels.nature[parcel],
        );
    }
    let grids = &result.layout.grids;
    for grid in 0..grids.dir.len() {
        // Parcels are sorted by folder.
        let around = parcels
            .dir
            .binary_search(&grids.dir[grid])
            .ok()
            .map(|parcel| parcels.nature[parcel]);
        if around == Some(grids.nature[grid]) {
            continue;
        }
        add(
            frame.rect(
                grids.x[grid] as f32 - LOT_MARGIN,
                grids.y[grid] as f32 - LOT_MARGIN,
                grids.columns[grid] as f32 * LOT + 2.0 * LOT_MARGIN,
                grids.rows[grid] as f32 * LOT + 2.0 * LOT_MARGIN,
            ),
            grids.nature[grid],
        );
    }
}

/// A building per file where their lots are far enough apart; one per cell
/// of the grid otherwise, painted as most of its files.
fn buildings(result: &AnalysisResult, frame: &Frame, map: &mut CityMap) {
    let gathered = LOT * frame.scale < CELL as f32;
    map.side = if gathered {
        CELL
    } else {
        unit(BUILDING * frame.scale, MAP_WIDTH).max(2)
    };
    let half = map.side as f32 / 2.0;
    let mut spots: BTreeMap<u32, BTreeMap<Paint, u32>> = BTreeMap::new();
    let lots = &result.layout.lots;
    for (file, (&x, &y)) in lots.x.iter().zip(&lots.y).enumerate() {
        let (x, y) = (frame.x(x as f32), frame.y(y as f32));
        let (x, y) = if gathered {
            (
                unit(x, MAP_WIDTH - 1) / CELL * CELL,
                unit(y, MAP_HEIGHT - 1) / CELL * CELL,
            )
        } else {
            (
                unit(x - half, MAP_WIDTH - 1),
                unit(y - half, MAP_HEIGHT - 1),
            )
        };
        *spots
            .entry(y * MAP_WIDTH + x)
            .or_default()
            .entry(paint(result, file))
            .or_default() += 1;
    }
    let mut last = 0;
    for (spot, paints) in spots {
        // The first of equal counts, so the same city gives the same map.
        let mut most = (Paint::Concrete, 0);
        for (paint, files) in paints {
            if files > most.1 {
                most = (paint, files);
            }
        }
        map.buildings.push(spot - last);
        map.paints.push(most.0);
        last = spot;
    }
}

/// How the city paints a file.
fn paint(result: &AnalysisResult, file: usize) -> Paint {
    let language = result
        .files
        .language
        .get(file)
        .and_then(|&language| usize::try_from(language).ok())
        .and_then(|language| result.languages.get(language))
        .map_or("", String::as_str);
    let paint = match language {
        "TypeScript" => Paint::TypeScript,
        "JavaScript" => Paint::JavaScript,
        "Python" => Paint::Python,
        "Go" => Paint::Go,
        _ => return Paint::Concrete,
    };
    match result.files.scope.get(file) {
        Some(Scope::Test | Scope::Fixture) => Paint::Test,
        _ => paint,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> AnalysisResult {
        serde_json::from_str(include_str!(
            "../../../web/src/data/generated/sample-result.json"
        ))
        .unwrap()
    }

    /// `side` files a side on one island, a lot apart.
    fn square(side: u32) -> AnalysisResult {
        let mut result = sample();
        result.links = model::Links::default();
        result.layout = model::Layout {
            width: side * 20,
            height: side * 20,
            islands: Rects {
                x: vec![0],
                y: vec![0],
                width: vec![side * 20],
                height: vec![side * 20],
            },
            ..model::Layout::default()
        };
        for row in 0..side {
            for column in 0..side {
                result.layout.lots.x.push(column * 20 + 10);
                result.layout.lots.y.push(row * 20 + 10);
            }
        }
        let files = result.layout.lots.x.len();
        result.languages = ["Go", "Markdown", "CSS"].map(String::from).to_vec();
        result.files.language = vec![0; files];
        result.files.scope = vec![Scope::Source; files];
        result
    }

    /// The corner of each building.
    fn corners(map: &CityMap) -> Vec<(u32, u32)> {
        let mut spot = 0;
        map.buildings
            .iter()
            .map(|step| {
                spot += step;
                (spot % MAP_WIDTH, spot / MAP_WIDTH)
            })
            .collect()
    }

    #[test]
    fn a_small_city_keeps_a_building_per_file() {
        let result = sample();
        let map = of(&result).map;
        assert_eq!(map.islands.x.len(), result.islands.dir.len());
        assert_eq!(map.buildings.len(), result.files.name.len());
        assert_eq!(map.paints.len(), map.buildings.len());
        assert_eq!(map.natures.len(), map.grounds.x.len());
        for (x, y) in corners(&map) {
            let on_an_island = (0..map.islands.x.len()).any(|island| {
                x >= map.islands.x[island]
                    && y >= map.islands.y[island]
                    && x + map.side <= map.islands.x[island] + map.islands.width[island]
                    && y + map.side <= map.islands.y[island] + map.islands.height[island]
            });
            assert!(on_an_island, "{x} {y}");
        }
    }

    #[test]
    fn north_is_up() {
        let mut result = square(2);
        // The last file is the north-east one.
        result.files.language = vec![1, 1, 1, 0];
        let map = of(&result).map;
        let corners = corners(&map);
        assert_eq!(map.paints[1], Paint::Go);
        assert!(corners[1].0 > corners[0].0);
        assert!(corners[1].1 < corners[2].1);
    }

    #[test]
    fn a_large_city_gathers_its_buildings() {
        let map = of(&square(300)).map;
        assert_eq!(map.side, CELL);
        assert!(map.buildings.len() < 90_000 / 9, "{}", map.buildings.len());
        assert!(
            corners(&map)
                .iter()
                .all(|(x, y)| x % CELL == 0 && y % CELL == 0)
        );
        let bytes = serde_json::to_vec(&map).unwrap().len();
        assert!(bytes < 80 * 1024, "{bytes}");
    }

    #[test]
    fn a_gathered_building_is_painted_as_most_of_its_files() {
        // Go comes before concrete in the order of paints: the first of a
        // cell is not the one it takes.
        for (most, few, paint) in [(1, 0, Paint::Concrete), (0, 1, Paint::Go)] {
            let mut result = square(300);
            let files = result.files.language.len();
            result.files.language = (0..files)
                .map(|file| if file % 20 == 0 { few } else { most })
                .collect();
            let map = of(&result).map;
            let painted = map.paints.iter().filter(|&&other| other == paint).count();
            assert!(painted * 10 > map.paints.len() * 9, "{paint:?} {painted}");
        }
    }

    /// Two islands of 200 side by side, 100 apart, linked.
    fn linked() -> AnalysisResult {
        let mut result = square(2);
        result.layout.width = 500;
        result.layout.height = 200;
        result.layout.islands = Rects {
            x: vec![0, 300],
            y: vec![0, 0],
            width: vec![200, 200],
            height: vec![200, 200],
        };
        result.links.from = vec![0];
        result.links.to = vec![1];
        result
    }

    #[test]
    fn a_bridge_joins_two_linked_islands() {
        let map = of(&linked()).map;
        let (islands, bridges) = (&map.islands, &map.bridges);
        assert_eq!(bridges.x.len(), 1);
        assert_eq!(bridges.x[0], islands.x[0] + islands.width[0]);
        assert_eq!(bridges.x[0] + bridges.width[0], islands.x[1]);
        let middle = islands.y[0] + islands.height[0] / 2;
        assert!((bridges.y[0]..bridges.y[0] + bridges.height[0]).contains(&middle));
        let mut apart = linked();
        apart.links = model::Links::default();
        assert!(of(&apart).map.bridges.x.is_empty());
    }

    #[test]
    fn a_thin_bridge_stays_about_its_middle() {
        let thin = Rect {
            x: 10,
            y: 10,
            width: 0,
            height: 30,
        };
        let shown = thickened(thin);
        assert_eq!((shown.x, shown.width), (9, 2));
        assert_eq!((shown.y, shown.height), (10, 30));
    }

    #[test]
    fn grounds_too_small_to_see_are_left_out() {
        let mut result = square(20);
        // The whole island, then a corner of it.
        result.layout.parcels = model::Parcels {
            dir: vec![0, 1],
            x: vec![0, 0],
            y: vec![0, 0],
            width: vec![400, 4],
            height: vec![400, 4],
            nature: vec![ParcelNature::Normal, ParcelNature::Tests],
        };
        // One on the nature of its parcel, one on another.
        result.layout.grids = model::Grids {
            dir: vec![0, 1],
            x: vec![100, 200],
            y: vec![100, 200],
            columns: vec![5, 5],
            rows: vec![5, 5],
            nature: vec![ParcelNature::Normal, ParcelNature::Unanalyzed],
        };
        let map = of(&result).map;
        assert_eq!(
            map.natures,
            [ParcelNature::Normal, ParcelNature::Unanalyzed]
        );
        assert_eq!(map.grounds.width[0], map.islands.width[0]);
        assert!(map.grounds.width[1] < map.grounds.width[0] / 2);
    }

    #[test]
    fn a_city_of_countless_islands_keeps_the_largest() {
        let mut result = linked();
        let count = 20_000;
        result.layout.width = count * 30;
        result.layout.islands = Rects {
            x: (0..count).map(|island| island * 30).collect(),
            y: vec![0; count as usize],
            width: (0..count).map(|island| 10 + island / 1000).collect(),
            height: vec![20; count as usize],
        };
        let thumbnail = of(&result);
        assert_eq!(thumbnail.island_count, count);
        assert_eq!(thumbnail.map.islands.x.len(), MAX_ISLANDS);
        assert!(thumbnail.map.bridges.x.is_empty());
        // The last thousand is the widest, at the east end.
        assert!(thumbnail.map.islands.x[0] > MAP_WIDTH * 9 / 10 - 30);
        let bytes = serde_json::to_vec(&thumbnail).unwrap().len();
        assert!(bytes < 32 * 1024, "{bytes}");
    }

    #[test]
    fn tests_and_unread_languages_have_their_own_paint() {
        let mut result = square(2);
        result.files.language = vec![0, 0, 1, 1];
        result.files.scope[1] = Scope::Test;
        // A test in a language that is not read is concrete, as in the city.
        result.files.scope[3] = Scope::Test;
        assert_eq!(
            [0, 1, 2, 3].map(|file| paint(&result, file)),
            [Paint::Go, Paint::Test, Paint::Concrete, Paint::Concrete]
        );
    }

    #[test]
    fn a_city_without_islands_has_an_empty_map() {
        let mut result = sample();
        result.layout = model::Layout::default();
        result.links = model::Links::default();
        let map = of(&result).map;
        assert!(map.islands.x.is_empty());
        assert!(map.buildings.is_empty());
    }

    #[test]
    fn languages_leave_out_other_unless_it_is_alone() {
        let mut result = square(2);
        result.files.language = vec![1, 1, 1, 0];
        assert_eq!(of(&result).languages, ["Go"]);
        result.files.language = vec![1; 4];
        assert_eq!(of(&result).languages, ["Other"]);
        result.files.language = vec![2, 0, 0, 1];
        assert_eq!(of(&result).languages, ["Go", "CSS"]);
    }

    /// The cards take the colours of the social preview.
    #[test]
    fn the_gallery_draws_in_the_colours_of_the_preview() {
        use crate::preview::map::{
            BUILDING_COLOURS, CLIFF, CONCRETE, CONCRETE_TINTS, MEADOW, MEADOW_EDGE, PARK, SAND,
            SHOAL, TEST_COLOUR, WOOD,
        };
        let colours = include_str!("../../../web/src/app/gallery/map-colours.ts");
        let [typescript, javascript, python, go] = BUILDING_COLOURS.map(|(_, colour)| colour);
        for (name, colour) in [
            ("sea", crate::preview::SEA),
            ("shoal", SHOAL),
            ("cliff", CLIFF),
            ("sand", SAND),
            ("wood", WOOD),
            ("edge", MEADOW_EDGE),
            ("normal", MEADOW),
            ("tests", PARK),
            ("unanalyzed", CONCRETE),
            ("t", typescript),
            ("j", javascript),
            ("p", python),
            ("g", go),
            ("s", TEST_COLOUR),
            ("c", CONCRETE_TINTS[0].1),
        ] {
            assert!(
                colours.contains(&format!("  {name}: '{colour}',")),
                "{name}"
            );
        }
    }
}
