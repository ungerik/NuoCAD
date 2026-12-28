//! The kernel's build tool. Run it from the folder `kernel/`:
//!
//! ```text
//! cargo run -p xtask -- types  [--check]            write src/kernel/generated/, or fail where it is out of date
//! ```

mod types;

pub type Outcome<T = ()> = Result<T, String>;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Err(why) = run(&args) {
        eprintln!("xtask: {why}");
        std::process::exit(1);
    }
}

fn run(args: &[String]) -> Outcome {
    match args.first().map(String::as_str) {
        Some("types") => types::write(args.iter().any(|a| a == "--check")),
        _ => Err("usage: xtask types  (see the top of kernel/xtask/src/main.rs)".into()),
    }
}
