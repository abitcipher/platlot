//! `platlot-schema generate` writes generated/ from schemas/;
//! `platlot-schema check` fails when generated/ is out of date (for CI).

use std::fs;
use std::path::PathBuf;
use std::process::ExitCode;

use anyhow::{Context, Result, bail};

const USAGE: &str = "usage: platlot-schema <generate|check> [--schemas DIR] [--out DIR]";

fn main() -> ExitCode {
    match run() {
        Ok(code) => code,
        Err(e) => {
            eprintln!("error: {e:#}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<ExitCode> {
    let mut args = std::env::args().skip(1);
    let command = args.next().context(USAGE)?;
    let mut schemas = PathBuf::from("schemas");
    let mut out = PathBuf::from("generated");
    while let Some(flag) = args.next() {
        let value = args
            .next()
            .with_context(|| format!("{flag} needs a value"))?;
        match flag.as_str() {
            "--schemas" => schemas = value.into(),
            "--out" => out = value.into(),
            _ => bail!("unknown option {flag}\n{USAGE}"),
        }
    }

    let files = platlot_schema::generate(&schemas)?;
    match command.as_str() {
        "generate" => {
            for f in &files {
                let path = out.join(&f.path);
                fs::create_dir_all(path.parent().expect("output paths have a parent"))?;
                fs::write(&path, &f.content)
                    .with_context(|| format!("writing {}", path.display()))?;
                println!("wrote {}", path.display());
            }
            Ok(ExitCode::SUCCESS)
        }
        "check" => {
            let stale: Vec<String> = files
                .iter()
                .filter(|f| {
                    fs::read_to_string(out.join(&f.path)).ok().as_deref()
                        != Some(f.content.as_str())
                })
                .map(|f| f.path.display().to_string())
                .collect();
            if stale.is_empty() {
                println!("generated/ is up to date");
                Ok(ExitCode::SUCCESS)
            } else {
                eprintln!(
                    "out of date: {}\nrun: cargo run -p platlot-schema -- generate",
                    stale.join(", ")
                );
                Ok(ExitCode::FAILURE)
            }
        }
        _ => bail!("unknown command {command}\n{USAGE}"),
    }
}
