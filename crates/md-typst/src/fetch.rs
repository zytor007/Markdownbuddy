//! 取件的那一步 —— 以及它为什么是一个 trait。
//!
//! 整条取件链路上，只有这一步**没法在单元测试里断言**：它要么真的联网，
//! 要么什么都不做。于是这里把它压到最薄：一个方法、一次 `GET`、返回字节。
//! 所有判断（哈希对不对、成员在不在、落哪儿）都在 trait 之外。
//!
//! [`Fetcher`] 是那道缝：生产用 [`HttpFetcher`]，测试用"本地起一个 HTTP 服务"
//! 或"直接返回夹具字节"的替身。缝开在这里而不是更里面，是因为**再往里就没有
//! 可断言的东西了** —— `engine` 那一层的每一步都能在裸进程里验，唯独"字节从网上来"
//! 这件事不能。
//!
//! ## 超时必须显式设，因为 ureq 的默认是"永不超时"
//!
//! `timeout_global` 的默认值是 `None` —— 意思是端到端**没有上限**。
//! 一个卡住的连接会让"正在下载导出引擎…"这个进度条一直转下去，
//! 而用户没有任何办法知道它已经死了。所以两个超时都在这里写死：
//!
//! * `timeout_connect` 短（30 秒）—— "连不上"要**快**失败，让用户早点看到
//!   "网络不通"，而不是等十五分钟；
//! * `timeout_global` 长（15 分钟）—— 它是端到端上限，要容得下一条慢速但
//!   在推进的线路（最大的归档 21.4MB，按 30KB/s 算约 12 分钟）。

use core::fmt;
use core::time::Duration;

use crate::error::{Error, Result};

/// 响应体的上限。最大的归档是 21.4MB，这里留了约三倍余量。
///
/// ⚠️ 这个上限**必须显式设**：ureq 的 `read_to_vec()` 默认只读 10MB，
/// 而我们的归档有 21.4MB —— 用默认值的话，Windows 上取件会稳定失败，
/// 报的还是一句看不懂的 "body exceeds limit"。
const MAX_BODY_BYTES: u64 = 64 * 1024 * 1024;

/// 连接超时。
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);

/// 端到端超时（含读完响应体）。
const GLOBAL_TIMEOUT: Duration = Duration::from_secs(15 * 60);

/// 取件源。**整条链路上唯一需要真实网络的接口**。
pub trait Fetcher {
    /// 取回 `url` 的全部字节。
    ///
    /// # 错误
    ///
    /// 一律返回 [`Error::Download`]（分类是 [`crate::Reason::Network`]）——
    /// 传输层的失败对调用方来说只有一种处置：告诉用户网络有问题。
    /// 具体的 HTTP 状态码进 `detail`，给人看。
    fn fetch(&self, url: &str) -> Result<Vec<u8>>;
}

/// 真的去网上取。
pub struct HttpFetcher {
    agent: ureq::Agent,
}

impl HttpFetcher {
    /// 建一个取件器。连接会复用（同一个 agent 内部的连接池）。
    #[must_use]
    pub fn new() -> Self {
        let config = ureq::Agent::config_builder()
            .timeout_connect(Some(CONNECT_TIMEOUT))
            .timeout_global(Some(GLOBAL_TIMEOUT))
            .build();
        Self {
            agent: ureq::Agent::new_with_config(config),
        }
    }
}

impl Default for HttpFetcher {
    fn default() -> Self {
        Self::new()
    }
}

impl fmt::Debug for HttpFetcher {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("HttpFetcher")
    }
}

impl Fetcher for HttpFetcher {
    fn fetch(&self, url: &str) -> Result<Vec<u8>> {
        let mut response = self.agent.get(url).call().map_err(|e| Error::Download {
            url: url.to_owned(),
            detail: e.to_string(),
        })?;
        response
            .body_mut()
            .with_config()
            .limit(MAX_BODY_BYTES)
            .read_to_vec()
            .map_err(|e| Error::Download {
                url: url.to_owned(),
                detail: e.to_string(),
            })
    }
}
