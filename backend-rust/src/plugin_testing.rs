//! Pull request builds that plugins publish for testing in a `pr-builds` prerelease.
//! The format is described in `docs/guides/plugin-pr-builds.md`.

use std::{
    collections::{HashMap, HashSet},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use futures_util::{StreamExt, stream};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::sync::Mutex;

use crate::{
    backend::{Backend, RpcError, exact, string},
    plugin_manager::read_json_file,
};

/// Loader setting: the installed pull request build of each plugin, by plugin name.
const RECORDS: &str = "pluginTestingBuilds";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const PARALLEL_REQUESTS: usize = 4;
const FOUND_TTL: Duration = Duration::from_secs(600);
/// Short, because the file is missing for a moment while a plugin replaces it.
const MISSING_TTL: Duration = Duration::from_secs(60);
const MAX_INDEX_BYTES: usize = 1024 * 1024;
const MAX_BUILDS: usize = 100;
const MAX_TEXT: usize = 300;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Build {
    pr: u64,
    title: String,
    author: String,
    fork: bool,
    draft: bool,
    created_at: String,
    updated_at: String,
    head_sha: String,
    version: String,
    root: bool,
    artifact_url: String,
    sha256: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Index {
    schema_version: u64,
    plugin_name: String,
    repository: String,
    builds: Vec<Build>,
}

pub(crate) struct PluginTesting {
    /// The last answer of each repository; `None` when it has no usable index.
    indexes: Mutex<HashMap<String, (Instant, Option<Index>)>>,
}

impl PluginTesting {
    pub fn new() -> Self {
        Self {
            indexes: Mutex::new(HashMap::new()),
        }
    }

    /// `list(repositories, refresh)`: the published builds and the installed build of each plugin.
    /// `repositories` maps plugin names to the store's repository, used when `package.json` has none.
    pub async fn list(&self, backend: &Backend, args: &[Value]) -> Result<Value, RpcError> {
        exact(args, 2)?;
        let stores = args[0]
            .as_object()
            .ok_or_else(|| RpcError::invalid("argument 0 must be an object"))?;
        let refresh = args[1]
            .as_bool()
            .ok_or_else(|| RpcError::invalid("argument 1 must be a boolean"))?;
        let plugins = backend.registry.list().await;
        let records = records(backend).await;
        let mut lookups = Vec::new();
        for plugin in plugins.as_array().into_iter().flatten() {
            let name = plugin["name"].as_str().unwrap_or_default();
            let record = records
                .get(name)
                .and_then(|record| active_record(record, plugin["version"].as_str()?));
            let store = stores.get(name);
            lookups.push(async move {
                let (index, failed) = self.find_index(backend, name, store, refresh).await;
                (name, record, index, failed)
            });
        }
        let mut results: Vec<_> = stream::iter(lookups)
            .buffer_unordered(PARALLEL_REQUESTS)
            .collect()
            .await;
        results.sort_unstable_by_key(|(name, ..)| *name);

        let mut groups = Vec::new();
        let mut failures = Vec::new();
        for (name, record, index, failed) in results {
            if failed {
                failures.push(name);
            }
            let (repository, builds) = match index {
                Some(index) => (Some(index.repository), index.builds),
                None => (None, Vec::new()),
            };
            if record.is_some() || !builds.is_empty() {
                groups.push(json!({
                    "name": name,
                    "repository": repository,
                    "builds": builds,
                    "installed": record,
                }));
            }
        }
        Ok(json!({"groups": groups, "failed": failures}))
    }

    /// `install(name, repository, pr, head_sha)`: checks the build again, then opens the install window.
    pub async fn install(&self, backend: &Backend, args: &[Value]) -> Result<Value, RpcError> {
        exact(args, 4)?;
        let name = string(args, 0)?;
        let repository = clean_repository(string(args, 1)?)
            .ok_or_else(|| RpcError::invalid("argument 1 must be a GitHub repository"))?;
        let pr = args[2]
            .as_u64()
            .ok_or_else(|| RpcError::invalid("argument 2 must be an integer"))?;
        let head_sha = string(args, 3)?;

        let changed = || {
            RpcError::failure(format!(
                "PR #{pr} has no published build for this commit any more. Refresh the list."
            ))
        };
        let index = self
            .index(backend, &repository, true)
            .await
            .map_err(RpcError::failure)?
            .filter(|index| index.plugin_name == name)
            .ok_or_else(changed)?;
        let build = index
            .builds
            .into_iter()
            .find(|build| build.pr == pr && build.head_sha == head_sha)
            .ok_or_else(changed)?;
        check_pull_request(backend, &index.repository, &build).await?;

        backend
            .request_testing_install(
                name,
                &build.version,
                &build.artifact_url,
                &build.sha256,
                json!({
                    "repository": index.repository,
                    "pr": build.pr,
                    "title": build.title,
                    "author": build.author,
                    "headSha": build.head_sha,
                    "version": build.version,
                }),
            )
            .await;
        Ok(Value::Null)
    }

    /// The index of a plugin, and whether a repository could not be asked.
    async fn find_index(
        &self,
        backend: &Backend,
        name: &str,
        store: Option<&Value>,
        refresh: bool,
    ) -> (Option<Index>, bool) {
        let package = match backend.registry.directory(name).await {
            Some(directory) => read_json_file(&directory.join("package.json")).ok(),
            None => None,
        };
        let own = package.as_ref().and_then(|package| {
            let repository = &package["repository"];
            repository.as_str().or_else(|| repository["url"].as_str())
        });
        let mut repositories: Vec<String> = [own, store.and_then(Value::as_str)]
            .into_iter()
            .flatten()
            .filter_map(clean_repository)
            .collect();
        repositories.dedup_by(|left, right| left.eq_ignore_ascii_case(right));

        for repository in repositories {
            match self.index(backend, &repository, refresh).await {
                Ok(Some(index)) if index.plugin_name == name => return (Some(index), false),
                Ok(_) => {}
                Err(error) => {
                    // Do not ask the store's repository: an outage must not change the source.
                    eprintln!("Could not read the PR builds of {name}: {error}");
                    return (None, true);
                }
            }
        }
        (None, false)
    }

    /// The checked index of a repository; `None` if it has none. Network errors are not remembered.
    async fn index(
        &self,
        backend: &Backend,
        repository: &str,
        refresh: bool,
    ) -> Result<Option<Index>, String> {
        let key = repository.to_ascii_lowercase();
        if !refresh && let Some((at, index)) = self.indexes.lock().await.get(&key) {
            let ttl = if index.is_some() {
                FOUND_TTL
            } else {
                MISSING_TTL
            };
            if at.elapsed() < ttl {
                return Ok(index.clone());
            }
        }
        let index = match download_index(backend, repository).await? {
            None => None,
            Some(data) => match parse_index(&data, repository, &backend.config.github_web) {
                Ok(index) => Some(index),
                Err(reason) => {
                    eprintln!("Ignoring the PR builds of {repository}: {reason}");
                    None
                }
            },
        };
        self.indexes
            .lock()
            .await
            .insert(key, (Instant::now(), index.clone()));
        Ok(index)
    }
}

/// The part of a saved record that is for the installed version: the build that was installed last,
/// or the one before it if that install did not finish.
pub(crate) fn active_record<'a>(record: &'a Value, version: &str) -> Option<&'a Value> {
    [record, &record["previous"]]
        .into_iter()
        .find(|record| record["version"] == version)
}

/// The saved pull request build of a plugin. It counts only while its version is installed.
pub(crate) async fn record(backend: &Backend, name: &str) -> Option<Value> {
    records(backend).await.remove(name)
}

/// Saves or removes the record of a plugin's pull request build. No change writes nothing.
pub(crate) async fn set_record(
    backend: &Backend,
    name: &str,
    record: Option<Value>,
) -> Result<(), RpcError> {
    let mut records = records(backend).await;
    match record {
        Some(record) => records.insert(name.to_owned(), record),
        None => records.remove(name),
    };
    backend.set_setting(RECORDS, Value::Object(records)).await
}

/// Sends the records to the frontend.
pub(crate) async fn announce_records(backend: &Backend) {
    let records = Value::Object(records(backend).await);
    backend.emit("loader/plugin_testing_changed", vec![records]);
}

async fn records(backend: &Backend) -> Map<String, Value> {
    match backend.setting(RECORDS, Value::Null).await {
        Value::Object(records) => records,
        _ => Map::new(),
    }
}

/// `owner/repo` from the forms that `package.json` allows, or `None` if it is not on GitHub.
fn clean_repository(text: &str) -> Option<String> {
    let text = text.strip_prefix("git+").unwrap_or(text);
    let path = [
        "https://github.com/",
        "http://github.com/",
        "git://github.com/",
        "ssh://git@github.com/",
        "git@github.com:",
        "github:",
    ]
    .iter()
    .find_map(|prefix| text.strip_prefix(prefix))
    // npm also allows a plain owner/repo.
    .or_else(|| (!text.contains(':')).then_some(text))?;
    let mut parts = path.split(['/', '#', '?']);
    let owner = parts.next()?;
    let repository = parts.next()?;
    let repository = repository.strip_suffix(".git").unwrap_or(repository);
    let valid = |part: &str| {
        !part.is_empty()
            && !part.starts_with('.')
            && part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
    };
    (valid(owner) && valid(repository)).then(|| format!("{owner}/{repository}"))
}

async fn download_index(backend: &Backend, repository: &str) -> Result<Option<Vec<u8>>, String> {
    let url = format!(
        "{}/{repository}/releases/download/pr-builds/index.json",
        backend.config.github_web
    );
    let response = backend
        .client
        .get(url)
        .timeout(REQUEST_TIMEOUT)
        .send()
        .await
        .map_err(|error| format!("GitHub did not answer: {error}"))?;
    match response.status() {
        StatusCode::OK => {}
        StatusCode::NOT_FOUND => return Ok(None),
        status => return Err(format!("GitHub returned HTTP {status}")),
    }
    let mut data = Vec::new();
    let mut body = response.bytes_stream();
    while let Some(chunk) = body.next().await {
        let chunk = chunk.map_err(|error| format!("the download stopped: {error}"))?;
        if data.len() + chunk.len() > MAX_INDEX_BYTES {
            return Err("index.json is too large".into());
        }
        data.extend_from_slice(&chunk);
    }
    Ok(Some(data))
}

fn parse_index(data: &[u8], repository: &str, github_web: &str) -> Result<Index, String> {
    let index: Index = serde_json::from_slice(data).map_err(|error| error.to_string())?;
    if index.schema_version != 1 {
        return Err(format!("schema {} is not supported", index.schema_version));
    }
    if !index.repository.eq_ignore_ascii_case(repository) {
        return Err(format!("the index is for {}", index.repository));
    }
    if index.builds.len() > MAX_BUILDS {
        return Err("the index has too many builds".into());
    }
    let downloads = format!(
        "{github_web}/{}/releases/download/pr-builds/",
        index.repository
    );
    let hex = |text: &str, length| {
        text.len() == length
            && text
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    };
    let mut seen = HashSet::new();
    for build in &index.builds {
        let file = build
            .artifact_url
            .strip_prefix(&downloads)
            .and_then(|file| file.strip_suffix(".zip"));
        let valid = seen.insert(build.pr)
            && hex(&build.head_sha, 40)
            && hex(&build.sha256, 64)
            && build
                .version
                .ends_with(&format!("-dev.pr{}.g{}", build.pr, &build.head_sha[..7]))
            && file.is_some_and(|file| {
                file.bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
            })
            && [
                &build.title,
                &build.author,
                &build.version,
                &build.created_at,
                &build.updated_at,
            ]
            .iter()
            .all(|text| text.chars().count() <= MAX_TEXT);
        if !valid {
            return Err(format!("the build of PR #{} is not valid", build.pr));
        }
    }
    Ok(index)
}

/// Asks GitHub whether the pull request is open and still at the commit of the build.
async fn check_pull_request(
    backend: &Backend,
    repository: &str,
    build: &Build,
) -> Result<(), RpcError> {
    let pr = build.pr;
    let url = format!(
        "{}/repos/{repository}/pulls/{pr}",
        backend.config.github_api
    );
    let failed = |error: reqwest::Error| {
        RpcError::failure(format!("Could not check PR #{pr} on GitHub: {error}"))
    };
    let response = backend
        .client
        .get(url)
        .timeout(REQUEST_TIMEOUT)
        .send()
        .await
        .map_err(failed)?;
    let status = response.status();
    if matches!(
        status,
        StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS
    ) {
        let header = |name: &str| {
            response
                .headers()
                .get(name)
                .and_then(|value| value.to_str().ok()?.parse::<u64>().ok())
        };
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |time| time.as_secs());
        let seconds = header("retry-after")
            .or_else(|| header("x-ratelimit-reset").map(|reset| reset.saturating_sub(now)))
            .unwrap_or(3600);
        return Err(RpcError::failure(format!(
            "GitHub limits the number of requests. Try again in {} minutes.",
            seconds.div_ceil(60).max(1)
        )));
    }
    if !status.is_success() {
        return Err(RpcError::failure(format!(
            "Could not check PR #{pr}: GitHub returned HTTP {status}"
        )));
    }
    let pull: Value = response.json().await.map_err(failed)?;
    if pull["state"] != "open" {
        return Err(RpcError::failure(format!("PR #{pr} is closed.")));
    }
    if pull["head"]["sha"] != build.head_sha.as_str() {
        return Err(RpcError::failure(format!(
            "PR #{pr} has a newer commit. Wait for its build, then refresh the list."
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::{
        io::{Cursor, Write},
        path::Path,
        sync::{Arc, Mutex as StdMutex},
    };

    use axum::{Router, extract::State, http::Uri};
    use sha2::{Digest, Sha256};

    use super::*;
    use crate::{
        backend::RuntimeConfig,
        test_support::TestDirectory,
        workers::{PluginRegistry, WorkerConfiguration, WorkerMode},
    };

    const SHA1: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const SHA2: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const INDEX: &str = "/owner/plugin/releases/download/pr-builds/index.json";

    /// The status and body of each path.
    type PageMap = HashMap<String, (u16, Vec<u8>)>;

    #[derive(Clone, Default)]
    struct Pages(Arc<StdMutex<PageMap>>);

    impl Pages {
        fn set(&self, path: &str, status: u16, body: impl Into<Vec<u8>>) {
            let page = (status, body.into());
            self.0.lock().unwrap().insert(path.to_owned(), page);
        }
    }

    async fn serve(State(pages): State<Pages>, uri: Uri) -> axum::response::Response {
        if uri.path().starts_with("/slow/") {
            std::future::pending::<()>().await;
        }
        let page = pages.0.lock().unwrap().get(uri.path()).cloned();
        let (status, body) = page.unwrap_or((404, Vec::new()));
        axum::response::Response::builder()
            .status(status)
            .header("retry-after", "90")
            .body(body.into())
            .unwrap()
    }

    /// A backend with one installed plugin, "Example", and a server in place of GitHub.
    struct Setup {
        directory: TestDirectory,
        backend: Backend,
        events: tokio::sync::broadcast::Receiver<Value>,
        pages: Pages,
        web: String,
    }

    fn plugin_files(
        name: &str,
        version: &str,
        repository: &str,
        flags: &[&str],
    ) -> [(&'static str, String); 2] {
        let plugin = json!({"name": name, "author": "Test", "flags": flags});
        let package = json!({"version": version, "repository": {"url": repository}});
        [
            ("plugin.json", plugin.to_string()),
            ("package.json", package.to_string()),
        ]
    }

    fn write_plugin(directory: &Path, name: &str, repository: &str) {
        std::fs::create_dir_all(directory).unwrap();
        for (file, data) in plugin_files(name, "1.0.0", repository, &[]) {
            std::fs::write(directory.join(file), data).unwrap();
        }
    }

    async fn setup(name: &str) -> Setup {
        let directory = TestDirectory::new(name);
        let plugins = directory.0.join("plugins");
        let repository = "git+https://github.com/owner/plugin.git";
        write_plugin(&plugins.join("Example"), "Example", repository);
        let (events, receiver) = tokio::sync::broadcast::channel(256);
        let (_stop, stopped) = tokio::sync::watch::channel(false);
        let user = std::env::var("USER").expect("test account USER");
        let registry = PluginRegistry::start(
            WorkerConfiguration {
                executable: std::env::current_exe().unwrap(),
                mode: WorkerMode::Exec,
                auth_token: "test-token".into(),
                server_host: "127.0.0.1".into(),
                server_port: 1339,
                chown_plugin_path: false,
                loader_version: "dev".into(),
            },
            plugins,
            directory.0.clone(),
            user.clone(),
            crate::platform::effective_user_ids(),
            events,
            stopped,
        )
        .await
        .unwrap();
        let pages = Pages::default();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let web = format!("http://{}", listener.local_addr().unwrap());
        let router = Router::new().fallback(serve).with_state(pages.clone());
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let backend = Backend::new(
            Arc::new(registry),
            directory.0.clone(),
            user,
            directory.0.to_string_lossy().into_owned(),
            "dev".into(),
            "v3.2.10".into(),
        )
        .await
        .unwrap()
        .with_config(RuntimeConfig {
            github_api: web.clone(),
            github_web: web.clone(),
            ..RuntimeConfig::default()
        });
        Setup {
            directory,
            backend,
            events: receiver,
            pages,
            web,
        }
    }

    impl Setup {
        /// Publishes a build of "Example" and opens its pull request.
        fn publish(&self, pr: u64, sha: &str, flags: &[&str]) -> Value {
            self.publish_in("Example", pr, sha, flags)
        }

        /// The same, with another plugin folder in the ZIP.
        fn publish_in(&self, folder: &str, pr: u64, sha: &str, flags: &[&str]) -> Value {
            let version = format!("1.0.1-dev.pr{pr}.g{}", &sha[..7]);
            let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
            for (file, data) in plugin_files("Example", &version, "owner/plugin", flags) {
                let options = zip::write::SimpleFileOptions::default();
                zip.start_file(format!("{folder}/{file}"), options).unwrap();
                zip.write_all(data.as_bytes()).unwrap();
            }
            let zip = zip.finish().unwrap().into_inner();
            let path = format!("/owner/plugin/releases/download/pr-builds/Example-pr-{pr}.zip");
            // The download path keeps the spelling of the index: "Owner".
            let path = path.replace("/owner", "/Owner");
            let build = json!({
                "pr": pr, "title": "Title", "author": "someone", "fork": false, "draft": false,
                "createdAt": "2026-12-01T00:00:00Z", "updatedAt": "2026-12-01T00:00:00Z",
                "headSha": sha, "version": version, "root": false,
                "artifactUrl": format!("{}{path}", self.web),
                "sha256": format!("{:x}", Sha256::digest(&zip)),
            });
            self.pages.set(&path, 200, zip);
            self.pages
                .set(INDEX, 200, index(std::slice::from_ref(&build)));
            self.set_pull(pr, "open", sha);
            build
        }

        fn set_pull(&self, pr: u64, state: &str, sha: &str) {
            let pull = json!({"state": state, "head": {"sha": sha}});
            let path = format!("/repos/Owner/plugin/pulls/{pr}");
            self.pages.set(&path, 200, pull.to_string());
        }

        async fn call(&self, route: &str, args: Vec<Value>) -> Result<Value, RpcError> {
            self.backend
                .dispatch(&format!("utilities/{route}"), args)
                .await
        }

        async fn list(&self, refresh: bool) -> Value {
            self.call("plugin_testing/list", vec![json!({}), json!(refresh)])
                .await
                .unwrap()
        }

        async fn request(&self, pr: u64, sha: &str) -> Result<Value, RpcError> {
            let args = vec![
                json!("Example"),
                json!("owner/plugin"),
                json!(pr),
                json!(sha),
            ];
            self.call("plugin_testing/install", args).await
        }

        /// The values of the install window that the last request opened.
        fn window(&mut self, name: &str) -> Value {
            loop {
                let event = self.events.try_recv().expect("an install window");
                if event["event"] == name {
                    return event["args"].clone();
                }
            }
        }

        async fn confirm(&mut self) -> Result<Value, RpcError> {
            let id = self.window("loader/add_plugin_install_prompt")[2].clone();
            self.call("confirm_plugin_install", vec![id]).await
        }

        fn version(&self) -> Value {
            let package = self.directory.0.join("plugins/Example/package.json");
            read_json_file(&package).unwrap()["version"].clone()
        }

        async fn records(&self) -> Value {
            self.backend.setting(RECORDS, json!({})).await
        }
    }

    fn index(builds: &[Value]) -> String {
        json!({
            "schemaVersion": 1, "pluginName": "Example", "repository": "Owner/plugin",
            "generatedAt": "2026-12-01T00:00:00Z", "newField": true, "builds": builds,
        })
        .to_string()
    }

    #[test]
    fn repository_forms() {
        for text in [
            "owner/re.po",
            "github:owner/re.po",
            "https://github.com/owner/re.po",
            "https://github.com/owner/re.po/tree/main",
            "git+https://github.com/owner/re.po.git",
            "git+ssh://git@github.com/owner/re.po.git",
            "git@github.com:owner/re.po.git",
            "https://github.com/owner/re.po#readme",
        ] {
            assert_eq!(clean_repository(text).as_deref(), Some("owner/re.po"));
        }
        for text in [
            "",
            "owner",
            "https://gitlab.com/owner/repo",
            "https://github.com.example.com/owner/repo",
            "https://github.com/owner/..",
            "https://github.com/owner/a%2fb",
            "gitlab:owner/repo",
        ] {
            assert_eq!(clean_repository(text), None, "{text}");
        }
    }

    #[test]
    fn an_index_with_a_wrong_field_is_refused() {
        let web = "https://github.com";
        let downloads = "https://github.com/Owner/plugin/releases/download/pr-builds";
        let build = json!({
            "pr": 1, "title": "Title", "author": "someone", "fork": false, "draft": false,
            "createdAt": "", "updatedAt": "", "headSha": SHA1, "version": "1.0.0-dev.pr1.gaaaaaaa",
            "root": false, "sha256": "0".repeat(64), "artifactUrl": format!("{downloads}/P.zip"),
        });
        let parse = |builds: &[Value]| parse_index(index(builds).as_bytes(), "owner/plugin", web);
        assert!(parse(std::slice::from_ref(&build)).is_ok());
        assert!(parse(&[build.clone(), build.clone()]).is_err(), "same PR");
        for (field, value) in [
            ("headSha", json!("aaaaaaa")),
            ("version", json!("1.0.0")),
            ("version", json!("1.0.0-dev.pr2.gaaaaaaa")),
            ("sha256", json!("")),
            ("sha256", Value::Null),
            ("title", json!("x".repeat(MAX_TEXT + 1))),
            (
                "artifactUrl",
                json!(downloads.replace("Owner", "Other") + "/P.zip"),
            ),
            ("artifactUrl", json!(format!("{downloads}/../v1/P.zip"))),
            ("artifactUrl", json!(format!("{downloads}/P.zip?x=.zip"))),
        ] {
            let mut wrong = build.clone();
            wrong[field] = value.clone();
            assert!(parse(&[wrong]).is_err(), "{field}: {value}");
        }
        assert!(parse_index(index(&[]).as_bytes(), "owner/other", web).is_err());
        let schema = index(&[]).replace("\"schemaVersion\":1", "\"schemaVersion\":2");
        assert!(parse_index(schema.as_bytes(), "owner/plugin", web).is_err());
    }

    #[tokio::test]
    async fn list_remembers_answers_until_refresh() {
        let setup = setup("decky-testing-list").await;
        let empty = json!({"groups": [], "failed": []});
        assert_eq!(setup.list(false).await, empty, "no index");
        let build = setup.publish(1, SHA1, &[]);
        assert_eq!(setup.list(false).await, empty, "remembered");
        let expected = json!([{
            "name": "Example", "repository": "Owner/plugin", "builds": [build], "installed": null,
        }]);
        assert_eq!(setup.list(true).await["groups"], expected);

        // A server error is reported, but does not replace the remembered answer.
        setup.pages.set(INDEX, 500, "");
        let failed = json!({"groups": [], "failed": ["Example"]});
        assert_eq!(setup.list(true).await, failed);
        assert_eq!(setup.list(false).await["groups"], expected);

        // Another plugin's index is not shown for this plugin.
        let other = index(&[build]).replace("\"Example\"", "\"Other\"");
        setup.pages.set(INDEX, 200, other);
        assert_eq!(setup.list(true).await, empty);
        setup.backend.registry.shutdown().await;
    }

    #[tokio::test]
    async fn store_repository_is_used_when_the_plugin_has_none() {
        let setup = setup("decky-testing-store").await;
        let directory = setup.directory.0.join("plugins/Example");
        write_plugin(&directory, "Example", "https://gitlab.com/owner/plugin");
        setup.publish(1, SHA1, &[]);
        assert_eq!(setup.list(true).await["groups"], json!([]));
        let stores = json!({"Example": "https://github.com/owner/plugin"});
        let args = vec![stores, json!(true)];
        let list = setup.call("plugin_testing/list", args.clone()).await;
        let list = list.unwrap();
        assert_eq!(list["groups"][0]["name"], "Example");

        // An outage of the plugin's own repository must not change the source.
        write_plugin(&directory, "Example", "https://github.com/other/plugin");
        let own = "/other/plugin/releases/download/pr-builds/index.json";
        setup.pages.set(own, 500, "");
        let list = setup.call("plugin_testing/list", args).await.unwrap();
        assert_eq!(list, json!({"groups": [], "failed": ["Example"]}));
        setup.backend.registry.shutdown().await;
    }

    #[tokio::test]
    async fn one_slow_repository_does_not_stop_the_others() {
        let setup = setup("decky-testing-slow").await;
        let slow = setup.directory.0.join("plugins/Slow");
        write_plugin(&slow, "Slow", "slow/plugin");
        let registry = &setup.backend.registry;
        registry
            .import_directory("Slow", false, false)
            .await
            .unwrap();
        setup.publish(1, SHA1, &[]);
        let list = tokio::time::timeout(REQUEST_TIMEOUT * 2, setup.list(true))
            .await
            .expect("the request limit must end the slow request");
        assert_eq!(list["groups"][0]["name"], "Example");
        assert_eq!(list["failed"], json!(["Slow"]));
        registry.shutdown().await;
    }

    #[tokio::test]
    async fn record_follows_the_installed_build() {
        let mut setup = setup("decky-testing-record").await;
        setup.publish(1, SHA1, &[]);
        setup.request(1, SHA1).await.unwrap();
        assert_eq!(setup.records().await, json!({}), "not confirmed yet");
        setup.confirm().await.unwrap();
        let first = json!({"Example": {
            "repository": "Owner/plugin", "pr": 1, "title": "Title", "author": "someone",
            "headSha": SHA1, "version": "1.0.1-dev.pr1.gaaaaaaa",
        }});
        assert_eq!(setup.records().await, first);

        // The installed build stays listed when it is no longer published.
        setup.pages.set(INDEX, 404, "");
        let list = setup.list(true).await;
        assert_eq!(list["groups"][0]["installed"], first["Example"]);
        assert_eq!(list["groups"][0]["builds"], json!([]));

        // A failed install keeps the earlier record.
        setup.publish(2, SHA2, &[]);
        let zip = "/Owner/plugin/releases/download/pr-builds/Example-pr-2.zip";
        setup.pages.set(zip, 200, "replaced");
        setup.request(2, SHA2).await.unwrap();
        assert!(setup.confirm().await.is_err());
        assert_eq!(setup.records().await, first);

        // So does an install that fails, or stops, after the new record is saved.
        write_plugin(&setup.directory.0.join("plugins/Taken"), "Taken", "");
        setup.publish_in("Taken", 2, SHA2, &[]);
        setup.request(2, SHA2).await.unwrap();
        let error = setup.confirm().await.unwrap_err();
        assert!(error.message().contains("already occupied"), "{error:?}");
        assert_eq!(setup.records().await["Example"]["pr"], 2);
        let list = setup.list(true).await;
        assert_eq!(list["groups"][0]["installed"], first["Example"]);

        // Another PR build of a disabled plugin replaces the record.
        let name = vec![json!("Example")];
        setup.call("disable_plugin", name).await.unwrap();
        setup.publish(2, SHA2, &[]);
        setup.request(2, SHA2).await.unwrap();
        setup.confirm().await.unwrap();
        let list = setup.list(true).await;
        assert_eq!(list["groups"][0]["installed"]["pr"], 2);

        // Any other install removes the record, but it cannot change the root flag either.
        for flags in [&["root"][..], &[]] {
            let build = setup.publish(3, SHA1, flags);
            let args = vec![
                build["artifactUrl"].clone(),
                json!("Example"),
                json!("1.0.1"),
                build["sha256"].clone(),
            ];
            setup.call("install_plugin", args).await.unwrap();
            let result = setup.confirm().await;
            if flags.is_empty() {
                result.unwrap();
                assert_eq!(setup.records().await, json!({}));
            } else {
                assert!(result.unwrap_err().message().contains("needs root"));
                assert_eq!(setup.records().await["Example"]["pr"], 2);
            }
        }

        // A record for a version that is not installed is ignored.
        let stale = json!({"Example": {"pr": 9, "version": "9.9.9"}});
        setup.backend.set_setting(RECORDS, stale).await.unwrap();
        let list = setup.list(true).await;
        assert_eq!(list["groups"][0]["installed"], json!(null));
        setup.backend.registry.shutdown().await;
    }

    #[tokio::test]
    async fn a_batch_confirmed_earlier_does_not_replace_a_build() {
        let mut setup = setup("decky-testing-batch").await;
        let store = setup.publish(2, SHA2, &[]);
        let update = json!({
            "name": "Example", "version": "1.0.1", "install_type": 2,
            "artifact": store["artifactUrl"], "hash": store["sha256"],
        });
        let batch = vec![json!([update])];
        setup.call("install_plugins", batch).await.unwrap();
        let id = setup.window("loader/add_multiple_plugins_install_prompt")[0].clone();
        setup.publish(1, SHA1, &[]);
        setup.request(1, SHA1).await.unwrap();
        setup.confirm().await.unwrap();
        let confirm = vec![id];
        setup.call("confirm_plugin_install", confirm).await.unwrap();
        assert_eq!(setup.version(), "1.0.1-dev.pr1.gaaaaaaa");
        assert_eq!(setup.records().await["Example"]["pr"], 1);
        setup.backend.registry.shutdown().await;
    }

    #[tokio::test]
    async fn a_root_build_that_is_not_installed_keeps_the_earlier_record() {
        let mut setup = setup("decky-testing-root").await;
        let plugin = json!({"name": "Example", "author": "Test", "flags": ["root"]});
        let path = setup.directory.0.join("plugins/Example/plugin.json");
        std::fs::write(path, plugin.to_string()).unwrap();
        let earlier = json!({"Example": {"pr": 9, "version": "1.0.0"}});
        setup
            .backend
            .set_setting(RECORDS, earlier.clone())
            .await
            .unwrap();
        setup.publish(1, SHA1, &["root"]);
        // Without root support the install stops before it asks for the password.
        setup.request(1, SHA1).await.unwrap();
        let id = setup.window("loader/add_plugin_install_prompt")[2].clone();
        let refused = setup.call("confirm_plugin_install", vec![id]).await;
        assert!(refused.unwrap_err().message().contains("needs root"));
        assert_eq!(setup.records().await, earlier);

        let host = crate::root_host::tests::old_host().await;
        setup.backend.registry.use_root_host(host).await;
        setup.request(1, SHA1).await.unwrap();
        let id = setup.window("loader/add_plugin_install_prompt")[2].clone();
        let mut events = setup.events.resubscribe();
        let mut cancel = async || {
            loop {
                let event = events.recv().await.unwrap();
                if event["event"] == "loader/root_plugin_install_prompt" {
                    // A stop of the loader here must not lose the earlier record.
                    assert_eq!(setup.records().await, earlier);
                    let id = vec![event["args"][2].clone()];
                    let answer = setup.call("cancel_root_plugin_install", id).await;
                    break answer.unwrap();
                }
            }
        };
        let confirm = setup.call("confirm_plugin_install", vec![id]);
        let (result, _) = tokio::join!(confirm, cancel());
        assert!(result.unwrap_err().message().contains("was cancelled"));
        assert_eq!(setup.records().await, earlier);

        // With a password, the new record is saved, then the root install is refused: the test
        // server has no https. The earlier build is still the installed one.
        setup.request(1, SHA1).await.unwrap();
        let id = setup.window("loader/add_plugin_install_prompt")[2].clone();
        let mut events = setup.events.resubscribe();
        let answer = async {
            loop {
                let event = events.recv().await.unwrap();
                if event["event"] == "loader/root_plugin_install_prompt" {
                    let args = vec![event["args"][2].clone(), json!("password")];
                    let answer = setup.call("confirm_root_plugin_install", args).await;
                    break answer.unwrap();
                }
            }
        };
        let confirm = setup.call("confirm_plugin_install", vec![id]);
        let (result, _) = tokio::join!(confirm, answer);
        assert!(result.unwrap_err().message().contains("https://"));
        assert_eq!(setup.records().await["Example"]["pr"], 1);
        let list = setup.list(true).await;
        assert_eq!(list["groups"][0]["installed"], earlier["Example"]);
        setup.backend.registry.shutdown().await;
    }

    #[tokio::test]
    async fn a_build_is_not_installed_when_its_record_cannot_be_saved() {
        let mut setup = setup("decky-testing-write").await;
        setup.publish(1, SHA1, &[]);
        setup.request(1, SHA1).await.unwrap();
        // The settings are written to this path first, so a folder there makes the write fail.
        let blocked = setup.directory.0.join("settings/loader.json.new");
        std::fs::create_dir_all(&blocked).unwrap();
        assert!(setup.confirm().await.is_err());
        assert_eq!(setup.version(), "1.0.0");
        setup.backend.registry.shutdown().await;
    }

    #[tokio::test]
    async fn uninstall_removes_the_record_of_a_plugin_that_did_not_load() {
        let setup = setup("decky-testing-uninstall").await;
        let broken = setup.directory.0.join("plugins/Broken");
        write_plugin(&broken, "Broken", "owner/plugin");
        let record = json!({"Broken": {"version": "1.0.0"}});
        setup.backend.set_setting(RECORDS, record).await.unwrap();
        let name = vec![json!("Broken")];
        setup.call("uninstall_plugin", name).await.unwrap();
        assert_eq!(setup.records().await, json!({}));
        setup.backend.registry.shutdown().await;
    }

    #[tokio::test]
    async fn install_is_refused_when_the_build_or_pull_request_changed() {
        let mut setup = setup("decky-testing-refuse").await;
        setup.publish(1, SHA1, &[]);
        for (state, sha, message) in [
            ("closed", SHA1, "PR #1 is closed."),
            ("open", SHA2, "PR #1 has a newer commit."),
        ] {
            setup.set_pull(1, state, sha);
            let error = setup.request(1, SHA1).await.unwrap_err();
            assert!(error.message().starts_with(message), "{error:?}");
        }
        setup.pages.set("/repos/Owner/plugin/pulls/1", 429, "");
        let error = setup.request(1, SHA1).await.unwrap_err();
        assert!(error.message().contains("in 2 minutes"), "{error:?}");
        // The user's list is older than the published index.
        for (pr, sha) in [(1, SHA2), (2, SHA1)] {
            let error = setup.request(pr, sha).await.unwrap_err();
            assert!(error.message().contains("Refresh the list"), "{error:?}");
        }

        // The index says that this build needs no root, but its ZIP does.
        setup.publish(1, SHA1, &["root"]);
        setup.request(1, SHA1).await.unwrap();
        let error = setup.confirm().await.unwrap_err();
        assert!(error.message().contains("needs root"), "{error:?}");
        assert_eq!(setup.records().await, json!({}));
        setup.backend.registry.shutdown().await;
    }
}
