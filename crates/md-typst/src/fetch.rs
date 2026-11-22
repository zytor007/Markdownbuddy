//! Fetch the pinned archive on the PDF worker or CLI thread. Cancelling drops the
//! pending HTTP future, including while waiting for response headers or bytes.

use std::pin::pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use crate::error::{Error, Result};

const MAX_BODY_BYTES: usize = 64 * 1024 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const GLOBAL_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const CANCEL_INTERVAL: Duration = Duration::from_millis(50);

/// The transport used to fetch the archive selected by the manifest.
pub trait Fetcher {
    /// Read the complete archive. Integrity checks run in the engine layer.
    fn fetch(&self, url: &str) -> Result<Vec<u8>>;
}

/// HTTP transport shared by the desktop worker and the standalone fetch tool.
#[derive(Debug, Default)]
pub struct HttpFetcher<'a> {
    cancel: Option<&'a AtomicBool>,
}

impl<'a> HttpFetcher<'a> {
    /// An uncancellable transfer for the standalone CLI.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Observe the same cancellation flag as the PDF compiler.
    #[must_use]
    pub const fn with_cancellation(cancel: &'a AtomicBool) -> Self {
        Self {
            cancel: Some(cancel),
        }
    }
}

async fn download(url: &str, client: reqwest::ClientBuilder) -> Result<Vec<u8>> {
    let network_error = |error: reqwest::Error| Error::Download {
        url: url.to_owned(),
        detail: error.to_string(),
    };
    // The updater and CLI use ring on all supported targets.
    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = client
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(GLOBAL_TIMEOUT)
        .build()
        .map_err(network_error)?;
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(network_error)?
        .error_for_status()
        .map_err(network_error)?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        if chunk.len() > MAX_BODY_BYTES - bytes.len() {
            return Err(Error::Download {
                url: url.to_owned(),
                detail: String::from("archive exceeds 64 MiB"),
            });
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

impl HttpFetcher<'_> {
    fn fetch_with_client(&self, url: &str, client: reqwest::ClientBuilder) -> Result<Vec<u8>> {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|error| Error::io(std::path::Path::new("Typst download runtime"), &error))?;
        runtime.block_on(async {
            let Some(cancel) = self.cancel else {
                return download(url, client).await;
            };
            let mut request = pin!(download(url, client));
            while !cancel.load(Ordering::Acquire) {
                if let Ok(result) = tokio::time::timeout(CANCEL_INTERVAL, request.as_mut()).await {
                    return result;
                }
            }
            Err(Error::Cancelled)
        })
    }
}

impl Fetcher for HttpFetcher<'_> {
    fn fetch(&self, url: &str) -> Result<Vec<u8>> {
        self.fetch_with_client(url, reqwest::Client::builder())
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;
    #[test]
    fn cancelling_a_stalled_response_closes_the_connection() {
        use std::sync::atomic::AtomicBool;
        use std::sync::mpsc;
        use std::time::Duration;

        for headers_sent in [false, true] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/archive", listener.local_addr().unwrap());
            let cancel = AtomicBool::new(false);
            let (started, ready) = mpsc::channel();
            thread::scope(|scope| {
                let server = scope.spawn(move || {
                    use std::io::{BufRead, BufReader};
                    let (mut stream, _) = listener.accept().unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(3)))
                        .unwrap();
                    let mut reader = BufReader::new(&mut stream);
                    let mut line = String::new();
                    loop {
                        line.clear();
                        assert_ne!(reader.read_line(&mut line).unwrap(), 0);
                        if line == "\r\n" {
                            break;
                        }
                    }
                    if headers_sent {
                        stream
                            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 8192\r\n\r\npartial")
                            .unwrap();
                    }
                    started.send(()).unwrap();
                    let mut buffer = [0; 1];
                    assert_eq!(
                        stream.read(&mut buffer).unwrap(),
                        0,
                        "cancel must close the connection"
                    );
                });
                let fetch = scope.spawn(|| {
                    HttpFetcher::with_cancellation(&cancel)
                        .fetch_with_client(&url, reqwest::Client::builder().no_proxy())
                });
                ready.recv_timeout(Duration::from_secs(3)).unwrap();
                cancel.store(true, Ordering::Release);
                assert!(matches!(fetch.join().unwrap(), Err(Error::Cancelled)));
                server.join().unwrap();
            });
        }
    }
}
