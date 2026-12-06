//! Test-only support. A tiny blocking HTTP/1.1 mock server so the Resend
//! client's status mapping, pagination, and the poll loop can be proven
//! deterministically, against a real socket, without touching the network.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

/// One response rule. The server answers a request with the first route whose
/// `contains` substring appears in the request line (method and target). An
/// empty `contains` matches every request and serves as a catch-all.
pub struct Route {
    pub contains: String,
    pub status: u16,
    pub body: String,
    pub delay: Option<Duration>,
}

impl Route {
    /// A JSON route that matches a request-line substring.
    pub fn json(contains: impl Into<String>, status: u16, body: impl Into<String>) -> Self {
        Self {
            contains: contains.into(),
            status,
            body: body.into(),
            delay: None,
        }
    }
}

/// A mock server. It records every request (raw bytes) and answers from a list
/// of routes so a test can script pagination and per-id detail responses.
pub struct MockServer {
    base_url: String,
    hits: Arc<AtomicUsize>,
    requests: Arc<Mutex<Vec<Vec<u8>>>>,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl MockServer {
    /// Start a server on an ephemeral loopback port that answers every request
    /// with the same status and body. `delay` sleeps before each response, to
    /// exercise client timeouts.
    pub fn start(status: u16, body: &str, delay: Option<Duration>) -> Self {
        let mut route = Route::json("", status, body);
        route.delay = delay;
        Self::routed(vec![route])
    }

    /// Start a server that answers from `routes`, in order.
    pub fn routed(routes: Vec<Route>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock server");
        listener
            .set_nonblocking(true)
            .expect("mock server nonblocking");
        let addr = listener.local_addr().expect("mock server address");

        let hits = Arc::new(AtomicUsize::new(0));
        let requests = Arc::new(Mutex::new(Vec::new()));
        let stop = Arc::new(AtomicBool::new(false));

        let thread_hits = Arc::clone(&hits);
        let thread_requests = Arc::clone(&requests);
        let thread_stop = Arc::clone(&stop);

        let handle = std::thread::spawn(move || {
            loop {
                if thread_stop.load(Ordering::SeqCst) {
                    break;
                }
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        thread_hits.fetch_add(1, Ordering::SeqCst);
                        // A socket accepted from a non-blocking listener can
                        // inherit that mode (Windows does), so force blocking
                        // and bound each read.
                        let _ = stream.set_nonblocking(false);
                        stream
                            .set_read_timeout(Some(Duration::from_millis(100)))
                            .ok();
                        let mut raw = Vec::new();
                        let mut chunk = [0u8; 8192];
                        // Read until the client stops sending: a read timeout
                        // after we have data means the whole request has
                        // arrived. Before the first byte, keep waiting briefly.
                        let mut idle = 0;
                        loop {
                            match stream.read(&mut chunk) {
                                Ok(0) => break,
                                Ok(n) => {
                                    raw.extend_from_slice(&chunk[..n]);
                                    idle = 0;
                                }
                                Err(_) => {
                                    if !raw.is_empty() {
                                        break;
                                    }
                                    idle += 1;
                                    if idle > 20 {
                                        break;
                                    }
                                }
                            }
                        }
                        thread_requests.lock().unwrap().push(raw.clone());

                        let request_line = String::from_utf8_lossy(&raw)
                            .lines()
                            .next()
                            .unwrap_or_default()
                            .to_string();
                        let route = routes
                            .iter()
                            .find(|route| request_line.contains(&route.contains));

                        let (status, body, delay) = match route {
                            Some(route) => (route.status, route.body.clone(), route.delay),
                            None => (404, String::new(), None),
                        };

                        if let Some(delay) = delay {
                            std::thread::sleep(delay);
                        }

                        let response = format!(
                            "HTTP/1.1 {status} STATUS\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        );
                        let _ = stream.write_all(response.as_bytes());
                        let _ = stream.flush();
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });

        Self {
            base_url: format!("http://{addr}"),
            hits,
            requests,
            stop,
            handle: Some(handle),
        }
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    /// The number of requests received so far.
    pub fn requests(&self) -> usize {
        self.hits.load(Ordering::SeqCst)
    }

    /// How many received requests' first lines contain `needle`.
    pub fn requests_matching(&self, needle: &str) -> usize {
        self.requests
            .lock()
            .unwrap()
            .iter()
            .filter(|raw| String::from_utf8_lossy(raw).contains(needle))
            .count()
    }

    /// The raw bytes of the last request, for header and body assertions.
    pub fn last_request(&self) -> String {
        self.requests
            .lock()
            .unwrap()
            .last()
            .map(|raw| String::from_utf8_lossy(raw).into_owned())
            .unwrap_or_default()
    }

    /// The first line of every request, for request-shape assertions.
    pub fn request_lines(&self) -> Vec<String> {
        self.requests
            .lock()
            .unwrap()
            .iter()
            .filter_map(|raw| {
                String::from_utf8_lossy(raw)
                    .lines()
                    .next()
                    .map(str::to_string)
            })
            .collect()
    }
}

impl Drop for MockServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}
