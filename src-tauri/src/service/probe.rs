use crate::model::ProbeCheck;
use crate::model::ProbeDns;
use std::net::ToSocketAddrs;
use std::time::Duration;
use std::time::Instant;

pub(super) async fn http_probe(url: &str, proxy: Option<&str>, timeout_ms: u64) -> ProbeCheck {
    let started = Instant::now();
    let mut builder = reqwest::Client::builder().timeout(Duration::from_millis(timeout_ms));
    if let Some(proxy_url) = proxy {
        builder = builder.no_proxy();
        match reqwest::Proxy::all(proxy_url) {
            Ok(p) => builder = builder.proxy(p),
            Err(err) => {
                return ProbeCheck {
                    ok: Some(false),
                    error: Some(err.to_string()),
                    probed: Some(true),
                    ..Default::default()
                }
            }
        }
    } else {
        builder = builder.no_proxy();
    }
    let client = match builder.build() {
        Ok(c) => c,
        Err(err) => {
            return ProbeCheck {
                ok: Some(false),
                error: Some(err.to_string()),
                probed: Some(true),
                ..Default::default()
            }
        }
    };
    match client.get(url).send().await {
        Ok(resp) => ProbeCheck {
            ok: Some(true),
            status: Some(resp.status().as_u16()),
            latency_ms: Some(started.elapsed().as_millis() as u64),
            error: None,
            probed: Some(true),
        },
        Err(err) => ProbeCheck {
            ok: Some(false),
            status: None,
            latency_ms: Some(started.elapsed().as_millis() as u64),
            error: Some(if err.is_timeout() {
                "连接超时".into()
            } else {
                err.to_string()
            }),
            probed: Some(true),
        },
    }
}

pub(super) async fn lookup(host: &str) -> ProbeDns {
    tokio::time::timeout(Duration::from_secs(3), resolve(host))
        .await
        .unwrap_or_else(|_| ProbeDns {
            error: Some("DNS 查询超时".into()),
            ..Default::default()
        })
}
async fn resolve(host: &str) -> ProbeDns {
    let (dns_ok, dns_addresses, dns_error) = match tokio::task::spawn_blocking({
        let host = host.to_owned();
        move || {
            let mut addrs = Vec::new();
            match (host.as_str(), 443u16).to_socket_addrs() {
                Ok(iter) => {
                    for addr in iter {
                        addrs.push(addr.ip().to_string());
                    }
                    if addrs.is_empty() {
                        (false, addrs, Some("未解析到地址".into()))
                    } else {
                        (true, addrs, None)
                    }
                }
                Err(err) => (false, addrs, Some(err.to_string())),
            }
        }
    })
    .await
    {
        Ok(v) => v,
        Err(err) => (false, Vec::new(), Some(err.to_string())),
    };

    ProbeDns {
        ok: dns_ok,
        addresses: (!dns_addresses.is_empty()).then_some(dns_addresses),
        error: dns_error,
    }
}
