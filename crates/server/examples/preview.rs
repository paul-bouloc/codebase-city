//! Draws the social preview of a stored result, to look at it by hand:
//! `cargo run --release -p server --example preview -- result.json out.png`,
//! plus `--svg` to write the SVG instead.

use std::process::ExitCode;
use std::time::Instant;

use model::AnalysisResult;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let svg = args.iter().any(|arg| arg == "--svg");
    let paths: Vec<&String> = args.iter().filter(|arg| !arg.starts_with("--")).collect();
    let [input, output] = paths[..] else {
        eprintln!("usage: preview result.json out.png [--svg]");
        return ExitCode::FAILURE;
    };
    let result: AnalysisResult = match std::fs::read(input)
        .map_err(|error| error.to_string())
        .and_then(|json| serde_json::from_slice(&json).map_err(|error| error.to_string()))
    {
        Ok(result) => result,
        Err(error) => {
            eprintln!("could not read {input}: {error}");
            return ExitCode::FAILURE;
        }
    };
    let started = Instant::now();
    let bytes = if svg {
        Ok(server::preview::svg(&result).into_bytes())
    } else {
        server::preview::png(&result).map_err(|error| error.to_string())
    };
    let elapsed = started.elapsed();
    match bytes.and_then(|bytes| std::fs::write(output, &bytes).map_err(|error| error.to_string()))
    {
        Ok(()) => {
            println!("{output} in {} ms", elapsed.as_millis());
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("could not draw the preview: {error}");
            ExitCode::FAILURE
        }
    }
}
