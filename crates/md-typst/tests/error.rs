//! 失败**归谁管**。
//!
//! 这一份用例守的是分类本身，不是分类的实现。取件这条路上会坏的东西分四类，
//! 而它们的处置方式完全不同：网络是"用户能修"（该给重试按钮），清单是
//! "我们能修"（该说"请反馈"），字节是"谁都不能修但必须让用户看见"，
//! 磁盘是"这台机器的事"。
//!
//! 把四类压成一句"下载失败"，症状是**用户会去重试一个永远不会好的东西**。
//! 所以每一类的归属都要有一格会红的输入。

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]

use md_typst::{Error, Reason};

/// 五个分类各自的短码。**写死一次**，不从 `code()` 自己推 ——
/// 从实现推的话，"有人把 `network` 改成 `net`"这件事永远看不出来。
///
/// 这些字符串进日志、进 IPC。外壳一旦按它们分支，改名就是一个静默故障：
/// 匹配不上就掉进默认分支，而默认分支往往是"未知错误，请重试" ——
/// 恰好是最不该给的那一句。
#[test]
fn every_reason_has_its_own_stable_code() {
    let cases = [
        (Reason::Cancelled, "cancelled"),
        (Reason::Network, "network"),
        (Reason::Manifest, "manifest"),
        (Reason::Integrity, "integrity"),
        (Reason::Io, "io"),
    ];

    let mut seen: Vec<&str> = Vec::new();
    for (reason, code) in cases {
        assert_eq!(reason.code(), code);
        assert!(
            !seen.contains(&code),
            "{code} 被两个分类共用了 —— 外壳分不出它们"
        );
        seen.push(code);
    }
    assert_eq!(seen.len(), 5);
}

/// `Display` 必须就是短码本身。
///
/// 两处各写一份的话，日志里出现的字符串与 IPC 里出现的字符串会分叉 ——
/// 而"日志里有、断言里没有"的那一份永远没人发现它变了。
#[test]
fn display_is_the_code() {
    for reason in [
        Reason::Cancelled,
        Reason::Network,
        Reason::Manifest,
        Reason::Integrity,
        Reason::Io,
    ] {
        assert_eq!(reason.to_string(), reason.code());
    }
}

/// 只有网络那一条值得给"重试"。
///
/// 其余三条重试一万次也是同一个结果。界面把"重试"按钮摆在一个永远不会好的
/// 错误旁边，比不摆更糟 —— 它把用户的时间花在一个我们已知无效的动作上。
#[test]
fn only_network_is_worth_retrying() {
    assert!(Reason::Network.is_retryable());
    for reason in [
        Reason::Cancelled,
        Reason::Manifest,
        Reason::Integrity,
        Reason::Io,
    ] {
        assert!(!reason.is_retryable(), "{reason} 不该给重试");
    }
}

/// 各个变体各自落在哪一类。**逐条写出来**，而不是"抽一个代表"。
///
/// `Io` 这一格尤其要紧：它在整份测试里**没有别的地方覆盖**，
/// 而它是最容易被顺手归错的一条 —— 磁盘写不下去看起来像"我们的 bug"，
/// 但用户换台机器就好了，说"请反馈"是错的。
#[test]
fn every_error_variant_lands_in_the_class_its_doc_claims() {
    let cases: [(Error, Reason); 8] = [
        (Error::Cancelled, Reason::Cancelled),
        (
            Error::Manifest {
                detail: "版本号不是 x.y.z".into(),
            },
            Reason::Manifest,
        ),
        (
            Error::UnknownTarget {
                triple: "freebsd-x86_64".into(),
            },
            Reason::Manifest,
        ),
        (
            Error::MemberMissing {
                member: "typst-x/NOTICE".into(),
                members: "typst-x/typst, typst-x/LICENSE".into(),
            },
            Reason::Manifest,
        ),
        (
            Error::Download {
                url: "https://example.invalid/x.zip".into(),
                detail: "连接被拒绝".into(),
            },
            Reason::Network,
        ),
        (
            Error::ArchiveHashMismatch {
                expected: "a".repeat(64),
                got: "b".repeat(64),
            },
            Reason::Integrity,
        ),
        (
            Error::BinaryHashMismatch {
                expected: "c".repeat(64),
                got: "d".repeat(64),
            },
            Reason::Integrity,
        ),
        (
            Error::Io {
                path: "/tmp/typst-x/typst".into(),
                detail: "Permission denied".into(),
            },
            Reason::Io,
        ),
    ];

    for (err, expected) in &cases {
        assert_eq!(err.reason(), *expected, "{err}");
    }
}

/// 两次哈希比较必须是**两条**分类之外的出口。
///
/// 它们同归 `Integrity`，但错误类型不同：一条说"传输链路出了问题"，
/// 另一条说"归档没被动过、里面的东西却不是我们量过的"。合成一个变体之后，
/// "归档对但解出来的东西变了"就没有任何出口，症状是
/// **排版出来的东西不对**，而日志里一句提示都没有。
#[test]
fn the_two_hash_failures_stay_two_distinct_variants() {
    let archive = Error::ArchiveHashMismatch {
        expected: "a".repeat(64),
        got: "b".repeat(64),
    };
    let binary = Error::BinaryHashMismatch {
        expected: "a".repeat(64),
        got: "b".repeat(64),
    };

    // 期望值与实得值逐字相同 —— 于是"两条能不能分开"只取决于变体本身。
    assert_ne!(archive.to_string(), binary.to_string());
    assert!(
        archive.to_string().contains("归档"),
        "归档那一条要说清是归档：{archive}"
    );
    assert!(
        binary.to_string().contains("可执行文件"),
        "二进制那一条要说清是可执行文件：{binary}"
    );
}
