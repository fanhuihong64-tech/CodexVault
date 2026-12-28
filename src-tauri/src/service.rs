//! Desktop commands. Keep the public IPC paths stable while isolating domain logic.

mod accounts;
mod app;
mod codex;
mod enrollment;
mod environment;
mod history;
mod network;
mod probe;
mod snapshot;
mod system;

pub use accounts::*;
pub use app::*;
pub use codex::*;
pub use enrollment::*;
pub use history::*;
pub use network::*;
pub use snapshot::*;
pub use system::*;

pub(crate) use environment::child_env_for_proxy;
