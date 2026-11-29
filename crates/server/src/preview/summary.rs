//! What the social preview says of a city: its three numbers and its
//! languages, read from the result by the web app's rules.

use model::AnalysisResult;
use serde::{Deserialize, Serialize};

/// The numbers of a city, stored beside its result so a page's tags never
/// read the city itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Summary {
    pub files: u64,
    pub islands: u64,
    /// The highest layer, 0 without layers, as the city's legend counts them.
    pub layers: u64,
}

impl Summary {
    pub fn of(result: &AnalysisResult) -> Self {
        let layers = result
            .islands
            .layer
            .iter()
            .flatten()
            .copied()
            .max()
            .unwrap_or(0);
        Self {
            files: count(result.files.name.len()),
            islands: count(result.islands.dir.len()),
            layers: u64::from(layers),
        }
    }

    /// "15,212 files · 6 islands · 5 layers", without layers when there are none.
    pub fn line(&self) -> String {
        self.parts().join(" · ")
    }

    /// "15,212 files, 6 islands, 5 layers. Take the tour."
    pub fn description(&self) -> String {
        format!("{}. Take the tour.", self.parts().join(", "))
    }

    fn parts(&self) -> Vec<String> {
        let mut parts = vec![
            counted(self.files, "file", "files"),
            counted(self.islands, "island", "islands"),
        ];
        if self.layers > 0 {
            parts.push(counted(self.layers, "layer", "layers"));
        }
        parts
    }
}

fn count(length: usize) -> u64 {
    u64::try_from(length).unwrap_or(u64::MAX)
}

fn counted(count: u64, one: &str, many: &str) -> String {
    let noun = if count == 1 { one } else { many };
    format!("{} {noun}", thousands(count))
}

/// 15212 as "15,212", as the web app writes counts.
pub fn thousands(count: u64) -> String {
    let digits = count.to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

/// The languages the interface tells apart, each with its colour.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Language {
    TypeScript,
    JavaScript,
    Python,
    Go,
    Css,
    Other,
}

impl Language {
    /// The language the interface paints a language name in.
    pub fn of(name: &str) -> Self {
        match name {
            "TypeScript" => Self::TypeScript,
            "JavaScript" => Self::JavaScript,
            "Python" => Self::Python,
            "Go" => Self::Go,
            "CSS" => Self::Css,
            _ => Self::Other,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::TypeScript => "TypeScript",
            Self::JavaScript => "JavaScript",
            Self::Python => "Python",
            Self::Go => "Go",
            Self::Css => "CSS",
            Self::Other => "Other",
        }
    }

    /// The `--lang-*` tokens.
    pub fn colour(self) -> &'static str {
        match self {
            Self::TypeScript => "#5A8EDB",
            Self::JavaScript => "#E2B23A",
            Self::Python => "#3572A5",
            Self::Go => "#00ADD8",
            Self::Css => "#B57BD0",
            Self::Other => "#B9AE9C",
        }
    }
}

/// A language's share of the files, from 0 to 1.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Share {
    pub language: Language,
    pub share: f64,
}

/// The shares of the files by language, the largest first and Other last,
/// as the About panel lists them.
pub fn languages(result: &AnalysisResult) -> Vec<Share> {
    // In the order their first file comes, so that equal counts keep it
    // after the sort, as in the About panel.
    let mut shares: Vec<(Language, u64)> = Vec::new();
    for &language in &result.files.language {
        let name = usize::try_from(language)
            .ok()
            .and_then(|index| result.languages.get(index))
            .map_or("", String::as_str);
        let language = Language::of(name);
        match shares.iter_mut().find(|(seen, _)| *seen == language) {
            Some((_, files)) => *files += 1,
            None => shares.push((language, 1)),
        }
    }
    let total: u64 = shares.iter().map(|(_, files)| files).sum();
    // Stable: equal counts stay in the order of their first file.
    shares.sort_by(|(a, a_files), (b, b_files)| {
        (*a == Language::Other)
            .cmp(&(*b == Language::Other))
            .then(b_files.cmp(a_files))
    });
    shares
        .into_iter()
        .map(|(language, count)| Share {
            language,
            share: count as f64 / total as f64,
        })
        .collect()
}

/// A share as the web app writes it: "94%", "<1%", ">99%".
pub fn percent(share: f64) -> String {
    if share > 0.0 && share < 0.01 {
        return "<1%".into();
    }
    if share < 1.0 && share > 0.99 {
        return ">99%".into();
    }
    format!("{}%", (share * 100.0).round())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn languages_take_the_colours_of_their_tokens() {
        let tokens = include_str!("../../../../web/src/ui/styles/tokens.css").to_ascii_lowercase();
        for language in [
            Language::TypeScript,
            Language::JavaScript,
            Language::Python,
            Language::Go,
            Language::Css,
            Language::Other,
        ] {
            let token = format!(
                "--lang-{}: {};",
                language.name().to_ascii_lowercase(),
                language.colour().to_ascii_lowercase()
            );
            assert!(tokens.contains(&token), "{token}");
        }
    }

    #[test]
    fn equal_shares_keep_the_order_of_their_first_file() {
        let mut result: AnalysisResult = serde_json::from_str(include_str!(
            "../../../../web/src/data/generated/sample-result.json"
        ))
        .unwrap();
        result.languages = ["Go", "Python", "Markdown"].map(String::from).to_vec();
        // Markdown, Go, Python, Python, Go, Markdown: two files each.
        result.files.language = vec![2, 0, 1, 1, 0, 2];
        let order: Vec<Language> = languages(&result)
            .iter()
            .map(|share| share.language)
            .collect();
        assert_eq!(order, [Language::Go, Language::Python, Language::Other]);
        result.files.language = vec![1, 0, 0, 1];
        let order: Vec<Language> = languages(&result)
            .iter()
            .map(|share| share.language)
            .collect();
        assert_eq!(order, [Language::Python, Language::Go]);
    }

    #[test]
    fn counts_have_thousands_separators() {
        assert_eq!(thousands(0), "0");
        assert_eq!(thousands(999), "999");
        assert_eq!(thousands(1000), "1,000");
        assert_eq!(thousands(15_212), "15,212");
        assert_eq!(thousands(1_234_567), "1,234,567");
    }

    #[test]
    fn the_line_drops_layers_and_speaks_in_the_singular() {
        let summary = Summary {
            files: 15_212,
            islands: 6,
            layers: 5,
        };
        assert_eq!(summary.line(), "15,212 files · 6 islands · 5 layers");
        assert_eq!(
            summary.description(),
            "15,212 files, 6 islands, 5 layers. Take the tour."
        );
        let small = Summary {
            files: 1,
            islands: 1,
            layers: 0,
        };
        assert_eq!(small.line(), "1 file · 1 island");
        assert_eq!(small.description(), "1 file, 1 island. Take the tour.");
        let one_layer = Summary { layers: 1, ..small };
        assert_eq!(one_layer.line(), "1 file · 1 island · 1 layer");
    }

    #[test]
    fn shares_round_like_the_web_app() {
        assert_eq!(percent(0.0), "0%");
        assert_eq!(percent(0.004), "<1%");
        assert_eq!(percent(0.015), "2%");
        assert_eq!(percent(0.94), "94%");
        assert_eq!(percent(0.995), ">99%");
        assert_eq!(percent(1.0), "100%");
    }
}
