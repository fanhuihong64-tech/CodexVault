//! Wire and storage contracts. Preserve the original model paths and serde names.

mod accounts;
mod analytics;
mod backup;
mod codex;
mod credentials;
mod diagnostics;
mod import;
mod monitor;
mod network;
mod quota;
mod settings;
mod snapshot;
mod switching;

pub use accounts::*;
pub use analytics::*;
pub use backup::*;
pub use codex::*;
pub use credentials::*;
pub use diagnostics::*;
pub use import::*;
pub use monitor::*;
pub use network::*;
pub use quota::*;
pub use settings::*;
pub use snapshot::*;
pub use switching::*;

pub type ApiResult<T> = Result<T, String>;
