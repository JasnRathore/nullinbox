//! The shared HTTP client. Every API call (login, receiving, send, admin) uses
//! one `reqwest::Client` built here.
//!
//! The client is configured with an explicit rustls trust store seeded from
//! Mozilla's bundled roots (`webpki-roots`) rather than reqwest's default, which
//! on Android delegates to `rustls-platform-verifier` and panics unless a JVM
//! component has been initialized. Verifying in-process keeps the same code path
//! on desktop and Android. See docs/ARCHITECTURE.md, "Authenticated service".

use std::time::Duration;

/// Build the shared HTTP client with bundled root certificates.
pub fn build_client() -> reqwest::Client {
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let tls = rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();

    reqwest::Client::builder()
        .use_preconfigured_tls(tls)
        .timeout(Duration::from_secs(30))
        .build()
        .expect("build the http client")
}
