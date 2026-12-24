//! What the gallery shows of a city without reading it: its main languages
//! and a small map of it from above, ready to draw.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::result::{ParcelNature, Rects};

/// The size of a [`CityMap`], in its own units: a 5:3 frame the web app
/// scales to its card, about two units a pixel.
pub const MAP_WIDTH: u32 = 600;
pub const MAP_HEIGHT: u32 = 360;

/// What a card of the gallery shows beside the name and the numbers.
///
/// Stored as JSON with each result, apart from its format version: a change
/// here comes with a migration that sets `results.thumbnail` back to NULL,
/// for the thumbnails to be worked out again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Thumbnail {
    /// The languages most files are in, three at most, the first one first,
    /// named as the interface tells them apart.
    pub languages: Vec<String>,
    /// The islands of the city, more than the map's if it has too many.
    pub island_count: u32,
    pub map: CityMap,
}

/// A city from above, in units of a [`MAP_WIDTH`] by [`MAP_HEIGHT`] frame,
/// y down. Rectangles are given by their top left corner.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CityMap {
    pub islands: Rects,
    pub bridges: Rects,
    /// The grounds large enough to be seen, each over the ones before it.
    pub grounds: Rects,
    /// One per ground.
    pub natures: Vec<ParcelNature>,
    /// The side of a building.
    pub side: u32,
    /// The top left corner of each building as `y * MAP_WIDTH + x`, in
    /// increasing order, each given by its distance from the one before.
    /// Buildings too close to tell apart make a single one.
    pub buildings: Vec<u32>,
    /// One per building.
    pub paints: Vec<Paint>,
}

/// What a building of the map is painted as. Written short: a map holds
/// thousands of them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum Paint {
    #[serde(rename = "t")]
    TypeScript,
    #[serde(rename = "j")]
    JavaScript,
    #[serde(rename = "p")]
    Python,
    #[serde(rename = "g")]
    Go,
    /// A test or a test fixture, in any language the analyzer reads.
    #[serde(rename = "s")]
    Test,
    /// A language the analyzer does not read.
    #[serde(rename = "c")]
    Concrete,
}
