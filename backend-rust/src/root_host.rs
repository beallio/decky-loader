//! Client for the optional root plugin host (see docs/root-plugin-host.md).
//!
//! The host is a socket-activated system service that runs only plugins marked
//! `root`. It checks each plugin folder itself and accepts only names from this
//! client, never paths or descriptors. This side cannot signal root processes,
//! so it stops root plugins through the host.

use std::{
    os::fd::{AsRawFd, RawFd},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{
        UnixStream,
        unix::{OwnedReadHalf, OwnedWriteHalf},
    },
    sync::Mutex,
    time::timeout,
};

const PROTOCOL: i64 = 1;
const CONTROL_TIMEOUT: Duration = Duration::from_secs(5);
// The host waits up to 5 s for SIGTERM, then sends SIGKILL and reaps the group.
const STOP_TIMEOUT: Duration = Duration::from_secs(15);
// The host downloads and checks the plugin itself.
const INSTALL_TIMEOUT: Duration = Duration::from_secs(15 * 60);
// The host runs sudo twice, with 60 s for each. A timeout here ends the connection and all root plugins.
const PASSWORD_CHECK_TIMEOUT: Duration = Duration::from_secs(130);

pub(crate) const NOT_ENABLED: &str = "This plugin needs root. Run `bash install-to-deck.sh --enable-root-plugins` to allow plugins that need root.";

pub(crate) fn socket_path(uid: u32) -> PathBuf {
    PathBuf::from(format!("/run/decky-loader-runtime/{uid}/root-host.sock"))
}

pub(crate) struct HostEnvironment<'a> {
    pub auth_token: &'a str,
    pub server_host: &'a str,
    pub server_port: u16,
    pub loader_version: &'a str,
}

struct Control {
    input: OwnedWriteHalf,
    output: BufReader<OwnedReadHalf>,
}

pub(crate) struct RootHost {
    control: Mutex<Control>,
    socket_fd: RawFd,
    failed: AtomicBool,
    can_check_password: bool,
}

/// The host answered `ok: false`. This concerns one request only (for example one
/// plugin's folder check); the connection stays usable.
#[derive(Debug)]
struct Refused {
    message: String,
    code: Option<String>,
}

impl Refused {
    fn is_wrong_password(&self) -> bool {
        self.code.as_deref() == Some("wrong_password")
            || (self.code.is_none() && self.message == "wrong sudo password")
    }

    fn is_password_wait(&self) -> bool {
        self.code.as_deref() == Some("password_wait")
            || (self.code.is_none()
                && self.message.starts_with("wait ")
                && self
                    .message
                    .ends_with(" seconds after a wrong sudo password"))
    }
}

impl std::fmt::Display for Refused {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            formatter,
            "the root plugin host refused the request: {}",
            self.message
        )
    }
}

impl std::error::Error for Refused {}

pub(crate) enum PasswordCheckFailure {
    WrongPassword(String),
    Wait(String),
    Failed(String),
}

#[derive(Debug)]
struct Busy;

impl std::fmt::Display for Busy {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            formatter,
            "the root plugin host is busy; timed out waiting for another request"
        )
    }
}

impl std::error::Error for Busy {}

impl RootHost {
    pub(crate) async fn connect(path: &Path, environment: HostEnvironment<'_>) -> Result<Self> {
        let stream = timeout(CONTROL_TIMEOUT, UnixStream::connect(path))
            .await
            .context("timed out connecting to the root plugin host")?
            .with_context(|| format!("connecting to the root plugin host at {}", path.display()))?;
        let socket_fd = stream.as_raw_fd();
        let (output, input) = stream.into_split();
        let mut host = Self {
            control: Mutex::new(Control {
                input,
                output: BufReader::new(output),
            }),
            socket_fd,
            failed: AtomicBool::new(false),
            can_check_password: false,
        };
        let hello = host
            .request(
                json!({
                    "op": "hello",
                    "protocol": PROTOCOL,
                    "auth_token": environment.auth_token,
                    "server_host": environment.server_host,
                    "server_port": environment.server_port,
                    "loader_version": environment.loader_version,
                }),
                "hello",
                CONTROL_TIMEOUT,
            )
            .await?;
        if hello["protocol"].as_i64() != Some(PROTOCOL) {
            host.mark_failed();
            bail!(
                "the root plugin host speaks protocol {}, but this loader needs {PROTOCOL}; it updates itself, so restart Decky in a few minutes",
                hello["protocol"]
            );
        }
        host.can_check_password = hello["password_check"].as_bool() == Some(true);
        Ok(host)
    }

    pub(crate) fn is_failed(&self) -> bool {
        self.failed.load(Ordering::Acquire)
    }

    pub(crate) fn can_check_password(&self) -> bool {
        self.can_check_password
    }

    /// Checks the sudo password alone, so the approval box can stay open without
    /// stopping the installed plugin. The host still checks the password again on install.
    pub(crate) async fn check_password(&self, password: &str) -> Result<(), PasswordCheckFailure> {
        match self
            .request(
                json!({"op": "check_password", "password": password}),
                "password_checked",
                PASSWORD_CHECK_TIMEOUT,
            )
            .await
        {
            Ok(_) => Ok(()),
            Err(error) => {
                if let Some(refused) = error.downcast_ref::<Refused>() {
                    if refused.is_wrong_password() {
                        return Err(PasswordCheckFailure::WrongPassword(refused.message.clone()));
                    }
                    if refused.is_password_wait() {
                        return Err(PasswordCheckFailure::Wait(refused.message.clone()));
                    }
                }
                Err(PasswordCheckFailure::Failed(format!("{error:#}")))
            }
        }
    }

    fn mark_failed(&self) {
        self.failed.store(true, Ordering::Release);
        // Closing both directions makes the host release this session immediately.
        // SAFETY: `self.control` owns both halves of this socket for as long as `self`
        // exists, so the descriptor is open; shutdown(2) never closes it.
        unsafe {
            libc::shutdown(self.socket_fd, libc::SHUT_RDWR);
        }
    }

    /// Starts the plugin in `directory` and returns its PID and IPC socket path.
    pub(crate) async fn start_child(&self, id: &str, directory: &str) -> Result<(u32, PathBuf)> {
        let forked = self
            .request(
                json!({"op": "start", "id": id, "directory": directory}),
                "forked",
                CONTROL_TIMEOUT,
            )
            .await?;
        let pid = forked["pid"]
            .as_u64()
            .and_then(|pid| u32::try_from(pid).ok())
            .filter(|pid| *pid > 0);
        let socket = forked["socket"].as_str().map(PathBuf::from);
        match (pid, socket) {
            (Some(pid), Some(socket)) if socket.is_absolute() => Ok((pid, socket)),
            _ => {
                self.mark_failed();
                bail!("the root plugin host returned an invalid start response: {forked}")
            }
        }
    }

    pub(crate) async fn release_child(&self, id: &str) -> Result<()> {
        self.request_waiting(
            json!({"op": "release", "id": id}),
            "released",
            CONTROL_TIMEOUT,
        )
        .await
        .map(drop)
    }

    /// `None` while the plugin runs; its wait status after it exits.
    pub(crate) async fn child_status(&self, id: &str) -> Result<Option<i32>> {
        let response = self
            .request_waiting(json!({"op": "status", "id": id}), "status", CONTROL_TIMEOUT)
            .await?;
        if response["running"].as_bool() == Some(true) {
            return Ok(None);
        }
        let status = wait_status(&response);
        if status.is_err() {
            self.mark_failed();
        }
        status.map(Some)
    }

    /// Stops the plugin's process group (SIGTERM, then SIGKILL) and returns its wait status.
    pub(crate) async fn stop_child(&self, id: &str) -> Result<i32> {
        let response = self
            .request_waiting(json!({"op": "stop", "id": id}), "stopped", STOP_TIMEOUT)
            .await?;
        wait_status(&response)
    }

    /// Has the host check the user's sudo password, download a plugin that needs
    /// root, check it against `sha256`, and put it in `directory`.
    pub(crate) async fn install(
        &self,
        directory: &str,
        name: &str,
        sha256: &str,
        artifact: &str,
        password: &str,
    ) -> Result<Option<String>> {
        let response = self
            .request(
                json!({
                    "op": "install", "directory": directory, "name": name,
                    "sha256": sha256, "artifact": artifact, "password": password,
                    "defer_commit": true,
                }),
                "installed",
                INSTALL_TIMEOUT,
            )
            .await?;
        Ok(response["transaction"].as_str().map(str::to_owned))
    }

    pub(crate) async fn commit_install(&self, directory: &str, transaction: &str) -> Result<()> {
        self.request(
            json!({"op": "commit_install", "directory": directory, "transaction": transaction}),
            "install_committed",
            INSTALL_TIMEOUT,
        )
        .await
        .map(drop)
    }

    pub(crate) async fn rollback_install(&self, directory: &str, transaction: &str) -> Result<()> {
        self.request(
            json!({"op": "rollback_install", "directory": directory, "transaction": transaction}),
            "install_rolled_back",
            INSTALL_TIMEOUT,
        )
        .await
        .map(drop)
    }

    pub(crate) async fn uninstall(&self, directory: &str) -> Result<()> {
        self.request(
            json!({"op": "uninstall", "directory": directory}),
            "uninstalled",
            CONTROL_TIMEOUT,
        )
        .await
        .map(drop)
    }

    pub(crate) async fn forget_child(&self, id: &str) -> Result<()> {
        self.request_waiting(
            json!({"op": "forget", "id": id}),
            "forgotten",
            CONTROL_TIMEOUT,
        )
        .await
        .map(drop)
    }

    /// Plugin lifecycle requests must finish, as before the lock wait had a deadline:
    /// wait through another request (such as a long install) instead of returning busy.
    async fn request_waiting(
        &self,
        request: Value,
        expected: &str,
        limit: Duration,
    ) -> Result<Value> {
        loop {
            match self.request(request.clone(), expected, limit).await {
                Err(error) if error.downcast_ref::<Busy>().is_some() => continue,
                result => return result,
            }
        }
    }

    async fn request(&self, request: Value, expected: &str, limit: Duration) -> Result<Value> {
        let result = self.request_inner(request, expected, limit).await;
        if let Err(error) = &result
            && error.downcast_ref::<Refused>().is_none()
            && error.downcast_ref::<Busy>().is_none()
        {
            self.mark_failed();
        }
        result
    }

    async fn request_inner(
        &self,
        request: Value,
        expected: &str,
        limit: Duration,
    ) -> Result<Value> {
        let mut acquired_control = false;
        match timeout(limit, async {
            if self.is_failed() {
                bail!("the root plugin host connection has failed");
            }
            let mut control = self.control.lock().await;
            acquired_control = true;
            let mut bytes = serde_json::to_vec(&request).context("encoding root host request")?;
            bytes.push(b'\n');
            control
                .input
                .write_all(&bytes)
                .await
                .context("writing root host request")?;
            let mut line = String::new();
            let count = control
                .output
                .read_line(&mut line)
                .await
                .context("reading root host response")?;
            if count == 0 {
                bail!("the root plugin host closed its control connection");
            }
            let response: Value =
                serde_json::from_str(&line).context("decoding root host response")?;
            if response["ok"].as_bool() != Some(true) {
                let error = response["error"].as_str().unwrap_or("unspecified error");
                return Err(Refused {
                    message: error.to_owned(),
                    code: response["code"].as_str().map(str::to_owned),
                }
                .into());
            }
            if response["op"].as_str() != Some(expected) {
                bail!("the root plugin host returned an unexpected response: {response}");
            }
            Ok(response)
        })
        .await
        {
            Err(_) if !acquired_control => Err(Busy.into()),
            Err(_) => bail!("timed out waiting for the root plugin host"),
            Ok(result) => result,
        }
    }
}

fn wait_status(response: &Value) -> Result<i32> {
    response["wait_status"]
        .as_i64()
        .and_then(|status| i32::try_from(status).ok())
        .with_context(|| {
            format!("the root plugin host returned an invalid wait status: {response}")
        })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use tokio::net::UnixListener;

    /// A connected host from before `check_password`.
    pub(crate) async fn old_host() -> std::sync::Arc<RootHost> {
        let (path, _server) = serve(vec![json!({"ok": true, "op": "hello", "protocol": 1})]).await;
        std::sync::Arc::new(RootHost::connect(&path, ENVIRONMENT).await.unwrap())
    }

    const ENVIRONMENT: HostEnvironment<'static> = HostEnvironment {
        auth_token: "token",
        server_host: "127.0.0.1",
        server_port: 1337,
        loader_version: "v3.2.10-rust.8",
    };

    /// A fake host that answers each request with the next scripted reply and
    /// returns the requests it saw.
    async fn serve(replies: Vec<Value>) -> (PathBuf, tokio::task::JoinHandle<Vec<Value>>) {
        let directory =
            std::env::temp_dir().join(format!("decky-root-host-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        let path = directory.join("host.sock");
        let listener = UnixListener::bind(&path).unwrap();
        let task = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let (read, mut write) = stream.into_split();
            let mut lines = BufReader::new(read).lines();
            let mut seen = Vec::new();
            for reply in replies {
                let Some(line) = lines.next_line().await.unwrap() else {
                    break;
                };
                seen.push(serde_json::from_str(&line).unwrap());
                write
                    .write_all(format!("{reply}\n").as_bytes())
                    .await
                    .unwrap();
            }
            let _ = std::fs::remove_dir_all(directory);
            seen
        });
        (path, task)
    }

    #[tokio::test]
    async fn starts_a_plugin_after_hello_and_stops_it() {
        let (path, server) = serve(vec![
            json!({"ok": true, "op": "hello", "protocol": 1, "pid": 9}),
            json!({"ok": true, "op": "forked", "id": "a", "pid": 42, "socket": "/run/x/a.sock"}),
            json!({"ok": true, "op": "status", "id": "a", "running": true}),
            json!({"ok": true, "op": "stopped", "id": "a", "wait_status": 15}),
        ])
        .await;
        let host = RootHost::connect(&path, ENVIRONMENT).await.unwrap();
        assert_eq!(
            host.start_child("a", "PowerTools").await.unwrap(),
            (42, PathBuf::from("/run/x/a.sock"))
        );
        assert_eq!(host.child_status("a").await.unwrap(), None);
        assert_eq!(host.stop_child("a").await.unwrap(), 15);
        let seen = server.await.unwrap();
        assert_eq!(seen[0]["auth_token"], "token");
        assert_eq!(
            seen[1],
            json!({"op": "start", "id": "a", "directory": "PowerTools"})
        );
        assert!(!host.is_failed());
    }

    #[tokio::test]
    async fn password_check_uses_the_host_capability_and_classifies_refusals() {
        let (path, old_server) =
            serve(vec![json!({"ok": true, "op": "hello", "protocol": 1})]).await;
        let old_host = RootHost::connect(&path, ENVIRONMENT).await.unwrap();
        assert!(!old_host.can_check_password());
        drop(old_host);
        old_server.await.unwrap();

        let (path, server) = serve(vec![
            json!({"ok": true, "op": "hello", "protocol": 1, "password_check": true}),
            json!({"ok": false, "error": "wrong sudo password", "code": "wrong_password"}),
            json!({"ok": false, "error": "wrong sudo password"}),
            json!({"ok": false, "error": "wait 3 seconds after a wrong sudo password", "code": "password_wait"}),
            json!({"ok": false, "error": "sudo did not answer the password check"}),
            json!({"ok": true, "op": "password_checked"}),
        ])
        .await;
        let host = RootHost::connect(&path, ENVIRONMENT).await.unwrap();
        assert!(host.can_check_password());
        assert!(matches!(
            host.check_password("bad").await,
            Err(PasswordCheckFailure::WrongPassword(message)) if message == "wrong sudo password"
        ));
        assert!(matches!(
            host.check_password("bad").await,
            Err(PasswordCheckFailure::WrongPassword(message)) if message == "wrong sudo password"
        ));
        assert!(matches!(
            host.check_password("bad").await,
            Err(PasswordCheckFailure::Wait(message)) if message.contains("wait 3 seconds")
        ));
        assert!(matches!(
            host.check_password("secret").await,
            Err(PasswordCheckFailure::Failed(message)) if message.contains("sudo did not answer")
        ));
        assert!(host.check_password("secret").await.is_ok());
        let seen = server.await.unwrap();
        assert_eq!(seen[1], json!({"op": "check_password", "password": "bad"}));
        assert!(!host.is_failed());
    }

    #[tokio::test]
    async fn protocol_mismatch_fails_but_a_refusal_keeps_the_connection() {
        let (path, _server) = serve(vec![json!({"ok": true, "op": "hello", "protocol": 2})]).await;
        let error = RootHost::connect(&path, ENVIRONMENT).await.err().unwrap();
        assert!(error.to_string().contains("protocol"), "{error}");

        let (path, _server) = serve(vec![
            json!({"ok": true, "op": "hello", "protocol": 1}),
            json!({"ok": false, "error": "plugin tree hash does not match"}),
            json!({"ok": true, "op": "status", "id": "b", "running": true}),
            json!({"ok": true, "op": "wrong"}),
        ])
        .await;
        let host = RootHost::connect(&path, ENVIRONMENT).await.unwrap();
        let error = host.start_child("a", "Swapped").await.unwrap_err();
        assert!(error.to_string().contains("tree hash"), "{error}");
        assert!(!host.is_failed());
        assert_eq!(host.child_status("b").await.unwrap(), None);
        assert!(host.child_status("b").await.is_err());
        assert!(host.is_failed());
    }

    #[tokio::test]
    async fn timed_out_request_closes_session_and_allows_reconnect() {
        let directory =
            std::env::temp_dir().join(format!("decky-root-host-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        let path = directory.join("host.sock");
        let listener = UnixListener::bind(&path).unwrap();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let (read, mut write) = stream.into_split();
            let mut lines = BufReader::new(read).lines();
            let hello = lines.next_line().await.unwrap().unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&hello).unwrap()["op"],
                "hello"
            );
            write
                .write_all(b"{\"ok\":true,\"op\":\"hello\",\"protocol\":1}\n")
                .await
                .unwrap();
            let stalled_request = lines.next_line().await.unwrap().unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&stalled_request).unwrap()["op"],
                "stall"
            );
            let peer_saw_eof = lines.next_line().await.unwrap().is_none();

            let (stream, _) = listener.accept().await.unwrap();
            let (read, mut write) = stream.into_split();
            let mut lines = BufReader::new(read).lines();
            let hello = lines.next_line().await.unwrap().unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&hello).unwrap()["op"],
                "hello"
            );
            write
                .write_all(b"{\"ok\":true,\"op\":\"hello\",\"protocol\":1}\n")
                .await
                .unwrap();
            let _ = std::fs::remove_dir_all(directory);
            peer_saw_eof
        });

        let host = RootHost::connect(&path, ENVIRONMENT).await.unwrap();
        let error = host
            .request(
                json!({"op": "stall"}),
                "finished",
                Duration::from_millis(20),
            )
            .await
            .unwrap_err();
        assert!(error.to_string().contains("timed out"), "{error}");
        assert!(host.is_failed());

        let reconnected = timeout(
            Duration::from_secs(1),
            RootHost::connect(&path, ENVIRONMENT),
        )
        .await
        .unwrap()
        .unwrap();
        drop(reconnected);
        assert!(
            server.await.unwrap(),
            "the old host session did not see EOF"
        );
    }

    #[tokio::test]
    async fn request_timeout_includes_waiting_for_the_control_lock() {
        let (path, _server) = serve(vec![json!({"ok": true, "op": "hello", "protocol": 1})]).await;
        let host = RootHost::connect(&path, ENVIRONMENT).await.unwrap();
        let guard = host.control.lock().await;
        let result = timeout(
            Duration::from_millis(250),
            host.request(
                json!({"op": "stall"}),
                "finished",
                Duration::from_millis(20),
            ),
        )
        .await;
        drop(guard);

        let error = result
            .expect("request did not enforce its own deadline")
            .unwrap_err();
        assert!(error.to_string().contains("busy"), "{error}");
        assert!(error.to_string().contains("timed out"), "{error}");
        assert!(!host.is_failed());
    }

    #[tokio::test]
    async fn lifecycle_requests_wait_through_another_request() {
        let (path, server) = serve(vec![
            json!({"ok": true, "op": "hello", "protocol": 1}),
            json!({"ok": true, "op": "status", "id": "a", "running": true}),
        ])
        .await;
        let host = RootHost::connect(&path, ENVIRONMENT).await.unwrap();
        let guard = host.control.lock().await;
        let (result, ()) = tokio::join!(
            host.request_waiting(
                json!({"op": "status", "id": "a"}),
                "status",
                Duration::from_millis(20),
            ),
            async move {
                tokio::time::sleep(Duration::from_millis(100)).await;
                drop(guard);
            }
        );

        assert_eq!(result.unwrap()["running"], true);
        assert!(!host.is_failed());
        assert_eq!(server.await.unwrap()[1], json!({"op": "status", "id": "a"}));
    }

    #[tokio::test]
    async fn deferred_install_uses_the_transaction_only_when_the_host_returns_one() {
        let (path, server) = serve(vec![
            json!({"ok": true, "op": "hello", "protocol": 1}),
            json!({"ok": true, "op": "installed", "directory": "Tools", "transaction": "t1"}),
            json!({"ok": true, "op": "install_committed", "directory": "Tools"}),
            json!({"ok": true, "op": "installed", "directory": "Tools"}),
            json!({"ok": true, "op": "install_rolled_back", "directory": "Tools"}),
        ])
        .await;
        let host = RootHost::connect(&path, ENVIRONMENT).await.unwrap();
        let token = host
            .install("Tools", "Tools", "hash", "https://x/t.zip", "pw")
            .await
            .unwrap();
        assert_eq!(token.as_deref(), Some("t1"));
        host.commit_install("Tools", "t1").await.unwrap();
        // An older host ignores defer_commit and returns no token.
        let legacy = host
            .install("Tools", "Tools", "hash", "https://x/t.zip", "pw")
            .await
            .unwrap();
        assert_eq!(legacy, None);
        host.rollback_install("Tools", "t2").await.unwrap();

        let seen = server.await.unwrap();
        assert_eq!(seen[1]["defer_commit"], true);
        assert_eq!(
            seen[2],
            json!({"op": "commit_install", "directory": "Tools", "transaction": "t1"})
        );
        assert_eq!(
            seen[4],
            json!({"op": "rollback_install", "directory": "Tools", "transaction": "t2"})
        );
        assert!(!host.is_failed());
    }
}
