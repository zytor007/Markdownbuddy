//! Keep manifests, package bytes and verification in the native updater. Only
//! resource IDs and presentation data cross the webview boundary.
use serde::Serialize;
use std::{
    error::Error as _,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{Manager, Resource, ResourceId, Webview, ipc::Channel};
use tauri_plugin_updater::{Error, Update, UpdaterBuilder, UpdaterExt};

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Fault {
    Network,
    Timeout,
    Proxy,
    Manifest,
    Signature,
    Version,
    Downgrade,
    Unsupported,
    Architecture,
    Missing,
    Install,
    Cancelled,
}

fn failure(error: &Error) -> Fault {
    match error {
        Error::Reqwest(e) if e.is_timeout() => Fault::Timeout,
        Error::Reqwest(e) if e.is_decode() => Fault::Manifest,
        Error::Reqwest(e) => {
            // reqwest wraps system proxy/tunnel failures in the source chain.
            let mut cause = e.source();
            while let Some(source) = cause {
                let message = source.to_string().to_ascii_lowercase();
                if message.contains("proxy") || message.contains("tunnel") {
                    return Fault::Proxy;
                }
                cause = source.source();
            }
            Fault::Network
        }
        Error::Network(s) if s.contains("407") => Fault::Proxy,
        Error::Network(s) if s.contains("404") || s.contains("410") => Fault::Missing,
        Error::Network(_) => Fault::Network,
        Error::ReleaseNotFound => Fault::Missing,
        Error::Serialization(e) if e.to_string().contains("signature") => Fault::Signature,
        Error::Serialization(e) if e.to_string().contains("version") => Fault::Version,
        Error::Serialization(e) if e.to_string().contains("url") => Fault::Missing,
        Error::Serialization(_)
        | Error::FormatDate
        | Error::UrlParse(_)
        | Error::InsecureTransportProtocol => Fault::Manifest,
        Error::SignedVersionMismatch { .. } | Error::MissingSignedVersion | Error::Semver(_) => {
            Fault::Version
        }
        Error::Minisign(_) | Error::Base64(_) | Error::SignatureUtf8(_) => Fault::Signature,
        Error::UnsupportedArch | Error::BinaryNotFoundInArchive | Error::InvalidUpdaterFormat => {
            Fault::Architecture
        }
        Error::TargetNotFound(_)
        | Error::TargetsNotFound(_)
        | Error::UnsupportedOs
        | Error::FailedToDetermineExtractPath => Fault::Unsupported,
        Error::AuthenticationFailed => Fault::Cancelled,
        _ => Fault::Install,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    rid: ResourceId,
    version: String,
    date: Option<String>,
    exits_on_install: bool,
}

struct Candidate(Update);
impl Resource for Candidate {}
struct Package(Arc<Candidate>, Vec<u8>);
impl Resource for Package {}

// A lower version normally returns the same None as an equal version. Observe
// the distinction without ever allowing a downgrade or build-only change.
fn checked_builder(builder: UpdaterBuilder, older: Arc<AtomicBool>) -> UpdaterBuilder {
    builder
        .timeout(Duration::from_secs(15))
        .restart_after_install(false)
        .version_comparator(move |current, release| {
            let precedence = release.version.cmp_precedence(&current);
            older.store(precedence.is_lt(), Ordering::Relaxed);
            precedence.is_gt()
        })
}

// The release workflow publishes five versioned artifacts. Reject a platform
// entry pointing to another architecture or release before requesting bytes.
fn validate_asset(url: &str, version: &str, os: &str, arch: &str) -> Result<(), Fault> {
    let path = url
        .strip_prefix("https://github.com/zytor007/Markdownbuddy/releases/download/")
        .ok_or(Fault::Manifest)?;
    let suffix = path
        .strip_prefix(&format!("v{version}/MarkdownBuddy_{version}_"))
        .ok_or(Fault::Version)?;
    match (os, arch, suffix) {
        ("macos", "aarch64", "aarch64-apple-darwin.tar.gz")
        | ("macos", "x86_64", "x86_64-apple-darwin.tar.gz")
        | ("windows", "x86_64", "x64-setup.exe.zip" | "x64_en-US.msi.zip")
        | ("linux", "x86_64", "amd64.AppImage.tar.gz") => Ok(()),
        _ => Err(Fault::Architecture),
    }
}

#[tauri::command]
pub async fn check_update(webview: Webview) -> Result<Option<Offer>, Fault> {
    let older = Arc::new(AtomicBool::new(false));
    let updater = checked_builder(webview.updater_builder(), older.clone())
        .build()
        .map_err(|e| failure(&e))?;
    let Some(update) = updater.check().await.map_err(|e| failure(&e))? else {
        return if older.load(Ordering::Relaxed) {
            Err(Fault::Downgrade)
        } else {
            Ok(None)
        };
    };
    if update.signature.trim().is_empty() {
        return Err(Fault::Signature);
    }
    validate_asset(
        update.download_url.as_str(),
        &update.version,
        std::env::consts::OS,
        std::env::consts::ARCH,
    )?;
    Ok(Some(Offer {
        date: update
            .raw_json
            .get("pub_date")
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned),
        version: update.version.clone(),
        exits_on_install: cfg!(windows),
        rid: webview.resources_table().add(Candidate(update)),
    }))
}

#[derive(Clone, Serialize)]
pub struct Progress {
    bytes: usize,
    total: Option<u64>,
}

#[tauri::command]
pub async fn download_update(
    webview: Webview,
    rid: ResourceId,
    progress: Channel<Progress>,
) -> Result<ResourceId, Fault> {
    let candidate = webview
        .resources_table()
        .get::<Candidate>(rid)
        .map_err(|_| Fault::Missing)?;
    let mut update = candidate.0.clone();
    update.timeout = Some(Duration::from_secs(180));
    let mut bytes = 0;
    let mut last = Instant::now();
    // Finished is emitted *before* verification. Only a successful return
    // creates a one-use install resource bound to this exact candidate.
    let payload = update
        .download(
            |chunk, total| {
                bytes += chunk;
                if bytes == chunk || last.elapsed() >= Duration::from_millis(150) {
                    last = Instant::now();
                    let _ = progress.send(Progress { bytes, total });
                }
            },
            || {},
        )
        .await
        .map_err(|e| failure(&e))?;
    Ok(webview.resources_table().add(Package(candidate, payload)))
}

#[tauri::command]
pub async fn install_update(webview: Webview, rid: ResourceId) -> Result<(), Fault> {
    let package = webview
        .resources_table()
        .take::<Package>(rid)
        .map_err(|_| Fault::Missing)?;
    // install() verifies both signature and version again.
    tauri::async_runtime::spawn_blocking(move || {
        let Package(candidate, bytes) = package.as_ref();
        candidate.0.install(bytes).map_err(|e| failure(&e))
    })
    .await
    .map_err(|_| Fault::Install)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tauri::test::{mock_builder, mock_context, noop_assets};

    // Throwaway CLI test vectors. No signing secret or real installer.
    const PUBLIC: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IENBMjg4MjUzQTg5RkJBNTIKUldSU3VwK29VNElveXZLVnp6R0NHek1WcGU0OTREcEpHdll3YVVMUTd5WWswU0hUOUlFaXVtSU8K";
    const SIGNED: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSU3VwK29VNElveXNpdUd1VmVQK0J0bjR4ZGFkUXdtcjJOa0lrbWZQeWUwc2dmOTE5VzFpVHlTL08zdGFUOEQrelJyYVVlYmk2REVITzNFLzRkcjhXSHh4cmtINDVaeUFZPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3OTk0MTU4CWZpbGU6c2lnbmVkCXZlcnNpb246OS44LjcKaU1rY0F3TVNrTThWTFVtVldML0thTkpCUWdCVDhxSnF4bVNqMzhiUlBPaVpTMXpISmxJNFI4SStsc21IaHV6WjdnWURObVhHOS9ja091UW8wcnZmQlE9PQo=";
    const UNBOUND: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSU3VwK29VNElveWdoODJxaDZwbnF4Ulo5S2JnSERpdlMvMUlBdzd1V1FzazU0Vjgvc0FPeUxBTDB4QWxpb0t6L0xLZ2RzRHJSZGkreHRrWkp6am52UzBTcnpra2VtemdFPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3OTk0MTU4CWZpbGU6dW5ib3VuZApMekY5Vzc5TDBZTzRRQU1nVmZOam9LODBySlo4ZHVCWGdMaDg1dlk5ck9wOWtNMEhVWEdXL1A3dnErUWxGN0I4K2VoZ0RTNjJ5d01zUWdoNkpIOHRDQT09Cg==";
    const PAYLOAD: &[u8] = b"MarkdownBuddy synthetic updater fixture\n";

    #[test]
    fn native_signature_and_version_rejections() -> Result<(), Box<dyn std::error::Error>> {
        let mut ctx = mock_context(noop_assets());
        ctx.package_info_mut().version = "0.1.0".parse()?;
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json"))?;
        let mut plugin = config
            .pointer("/plugins/updater")
            .and_then(serde_json::Value::as_object)
            .ok_or("missing updater config")?
            .clone();
        assert_eq!(plugin.get("requireSignedVersion"), Some(&json!(true)));
        assert_ne!(plugin.get("pubkey"), Some(&json!(PUBLIC)));
        plugin.insert("pubkey".into(), json!(PUBLIC));
        plugin.insert(
            "endpoints".into(),
            json!(["https://example.invalid/latest.json"]),
        );
        let plugin = serde_json::Value::Object(plugin);
        ctx.config_mut().plugins.0.insert("updater".into(), plugin);
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(ctx)?;
        let older = Arc::new(AtomicBool::new(false));
        let updater = checked_builder(app.updater_builder().target("qa"), older.clone()).build()?;
        let restore = |version, signature| {
            updater.restore_update(json!({
                "version": version, "platforms": { "qa": {
                    "signature": signature, "url": "https://example.invalid/qa" } }
            }))
        };
        for (version, rejected) in [("0.0.9", true), ("0.1.0", false), ("0.1.0+build", false)] {
            assert!(restore(version, SIGNED)?.is_none());
            assert_eq!(older.load(Ordering::Relaxed), rejected);
            println!("current=0.1.0 announced={version} offer=false downgrade={rejected}");
        }
        let valid = restore("v9.8.7", SIGNED)?.ok_or("missing QA offer")?;
        valid.verify(PAYLOAD)?;
        println!("QA payload version=9.8.7 verified");
        for (version, signature, bytes, expected) in [
            (
                "9.8.7",
                SIGNED,
                b"MarkdownBuddy modified updater fixture\n".as_slice(),
                Fault::Signature,
            ),
            ("9.8.7", "invalid", PAYLOAD, Fault::Signature),
            ("9.8.8", SIGNED, PAYLOAD, Fault::Version),
            ("9.8.7", UNBOUND, PAYLOAD, Fault::Version),
        ] {
            let update = restore(version, signature)?.ok_or("missing QA offer")?;
            let err = update
                .verify(bytes)
                .err()
                .ok_or("accepted invalid payload")?;
            println!("rejected {version} {err:?} => {:?}", failure(&err));
            assert_eq!(failure(&err), expected);
        }
        Ok(())
    }

    fn serve_qa(
        listener: std::net::TcpListener,
        responses: impl IntoIterator<Item = (&'static str, String)>,
    ) -> std::io::Result<()> {
        use std::io::{BufRead, BufReader, Write};
        for (status, body) in responses {
            let (mut stream, _) = listener.accept()?;
            stream.set_read_timeout(Some(Duration::from_secs(3)))?;
            let mut reader = BufReader::new(&stream);
            let mut first = String::new();
            reader.read_line(&mut first)?;
            let first = first.trim_end();
            assert!(matches!(
                first,
                "GET /latest.json HTTP/1.1" | "GET /payload HTTP/1.1"
            ));
            for line in reader.lines() {
                if line?.is_empty() {
                    break;
                }
            }
            println!("{first} => {status} ({} bytes)", body.len());
            write!(
                stream,
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )?;
        }
        Ok(())
    }

    // Bind to an ephemeral loopback port only. The synthetic payload never
    // enters the OS installer, even for the positive control.
    #[test]
    fn loopback_release_and_download() -> Result<(), Box<dyn std::error::Error>> {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0")?;
        let url = format!("http://{}", listener.local_addr()?);
        let mut ctx = mock_context(noop_assets());
        ctx.package_info_mut().version = "0.1.0".parse()?;
        ctx.config_mut().plugins.0.insert(
            "updater".into(),
            json!({
                "pubkey": PUBLIC, "endpoints": [format!("{url}/latest.json")],
                "requireSignedVersion": true, "dangerousInsecureTransportProtocol": true
            }),
        );
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(ctx)?;
        let older = Arc::new(AtomicBool::new(false));
        let updater = checked_builder(app.updater_builder().target("qa").no_proxy(), older.clone())
            .build()?;
        let manifest = |version, sig| {
            json!({
                "version": version,
                "platforms": { "qa": { "url": format!("{url}/payload"), "signature": sig } }
            })
            .to_string()
        };
        let good = manifest("9.8.7", SIGNED);
        let payload = String::from_utf8(PAYLOAD.to_vec())?;
        let responses = [
            ("200 OK", "{bad".to_string()),
            ("404 Not Found", String::new()),
            ("200 OK", manifest("0.0.1", SIGNED)),
            ("200 OK", manifest("invalid", SIGNED)),
            ("200 OK", good.clone()),
            ("200 OK", "changed".to_string()),
            ("200 OK", manifest("9.8.8", SIGNED)),
            ("200 OK", payload.clone()),
            ("200 OK", manifest("9.8.7", UNBOUND)),
            ("200 OK", payload.clone()),
            ("200 OK", good.clone()),
            ("404 Not Found", String::new()),
            ("200 OK", good),
            ("200 OK", payload),
        ];
        let server = std::thread::spawn(move || serve_qa(listener, responses));
        for expected in [
            Some(Fault::Manifest),
            Some(Fault::Missing),
            None,
            Some(Fault::Version),
        ] {
            let result = tauri::async_runtime::block_on(updater.check());
            if let Some(code) = expected {
                let err = result.err().ok_or("accepted invalid manifest")?;
                println!("check refused {err:?} => {:?}", failure(&err));
                assert_eq!(failure(&err), code);
            } else {
                assert!(result?.is_none() && older.load(Ordering::Relaxed));
                println!("downgrade refused");
            }
        }
        for expected in [
            Some(Fault::Signature),
            Some(Fault::Version),
            Some(Fault::Version),
            Some(Fault::Missing),
            None,
        ] {
            let update = tauri::async_runtime::block_on(updater.check())?.ok_or("missing offer")?;
            let result = tauri::async_runtime::block_on(update.download(|_, _| {}, || {}));
            if let Some(code) = expected {
                let err = result.err().ok_or("accepted invalid package")?;
                println!("download refused {err:?} => {:?}", failure(&err));
                assert_eq!(failure(&err), code);
            } else {
                assert_eq!(result?, PAYLOAD);
                println!("signed QA download accepted, no installation");
            }
        }
        server.join().map_err(|_| "QA server failed")??;
        Ok(())
    }

    #[test]
    fn release_assets_must_match_the_target() {
        let url = "https://github.com/zytor007/Markdownbuddy/releases/download/v0.1.1/MarkdownBuddy_0.1.1_aarch64-apple-darwin.tar.gz";
        assert_eq!(validate_asset(url, "0.1.1", "macos", "aarch64"), Ok(()));
        assert_eq!(
            validate_asset(url, "0.1.1", "macos", "x86_64"),
            Err(Fault::Architecture)
        );
        assert_eq!(
            validate_asset(url, "0.1.2", "macos", "aarch64"),
            Err(Fault::Version)
        );
        assert_eq!(
            validate_asset("http://example.invalid", "0.1.1", "macos", "aarch64"),
            Err(Fault::Manifest)
        );
        assert_eq!(
            failure(&Error::Network("404 Not Found".into())),
            Fault::Missing
        );
        assert_eq!(failure(&Error::Network("407".into())), Fault::Proxy);
    }
}
