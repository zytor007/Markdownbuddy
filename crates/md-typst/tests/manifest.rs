//! 清单自检 + 平台身份 + **版本绑定**。
//!
//! 这一份用例守的不是"代码算得对不对"，而是"**数据写对了没有**"。
//! `vendor.json` 是手写的（哈希由实测产出，结构与版本号是人填的），
//! 而它写错的下场全是静默的：取错版本、校验永远失败、解包少一个文件。
//!
//! 所以每一条不变量都有一格**会红的输入**，而不是"看起来对就行"。

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]

use md_typst::manifest::{EMBEDDED, Manifest};
use md_typst::{archive_root, attribution_file_name, binary_file_name, host_triple, triple_for};

/// 清单必须覆盖的六个平台。**写死一次**，不从清单自己推 ——
/// 从清单推的话，"少了一个平台"这件事永远看不出来。
const SIX: [&str; 6] = [
    "x86_64-pc-windows-msvc",
    "aarch64-pc-windows-msvc",
    "aarch64-apple-darwin",
    "x86_64-apple-darwin",
    "x86_64-unknown-linux-gnu",
    "aarch64-unknown-linux-gnu",
];

/// 一份**最小但合法**的清单。各条拒绝用例在它上面改一处。
fn minimal() -> String {
    let hex = "a".repeat(64);
    format!(
        r#"{{
  "version": "1.2.3",
  "releaseBase": "https://example.invalid/v/",
  "targets": {{
    "x86_64-pc-windows-msvc": {{
      "asset": "t.zip",
      "sha256": "{hex}",
      "format": "zip",
      "binary": "t/typst.exe",
      "binarySha256": "{hex}",
      "attribution": ["t/LICENSE", "t/NOTICE"]
    }}
  }}
}}"#
    )
}

/// 把最小清单改一处，然后解析。返回错误信息。
fn reject(patch: &[(&str, &str)]) -> String {
    let mut json = minimal();
    for (from, to) in patch {
        assert!(
            json.contains(from),
            "补丁的锚点没命中，这一格其实什么都没测：{from:?}"
        );
        json = json.replacen(from, to, 1);
    }
    match Manifest::parse(&json) {
        Ok(_) => panic!("这份清单**应该**被拒，但它过了：\n{json}"),
        Err(e) => e.to_string(),
    }
}

#[test]
fn embedded_manifest_is_valid() {
    let manifest = Manifest::embedded().expect("编译期嵌进来的那份清单必须合法");
    assert_eq!(manifest.version, "0.15.1");
    assert_eq!(
        manifest.targets.len(),
        SIX.len(),
        "平台数变了 —— 加平台是好事，但这一格与下面的名单要一起改"
    );
}

#[test]
fn embedded_manifest_covers_exactly_the_six_platforms() {
    let manifest = Manifest::embedded().unwrap();
    let mut got: Vec<&str> = manifest.targets.keys().map(String::as_str).collect();
    got.sort_unstable();
    let mut want = SIX.to_vec();
    want.sort_unstable();
    assert_eq!(got, want);
}

#[test]
fn every_target_builds_a_url_that_carries_the_version() {
    let manifest = Manifest::embedded().unwrap();
    for (triple, target) in &manifest.targets {
        let url = manifest.download_url(target);
        // ⚠️ 上游的归档名里**没有**版本号，版本只出现在 URL 路径里。
        // 这一条是"取错版本"唯一的挡板。
        assert!(
            url.contains(&format!("v{}/", manifest.version)),
            "{triple} 的下载地址里没有版本号：{url}"
        );
        assert!(
            url.starts_with(&manifest.release_base),
            "{triple} 的地址不是从 releaseBase 拼出来的：{url}"
        );
        assert!(url.ends_with(&target.asset), "{triple}: {url}");
    }
}

#[test]
fn attribution_files_sit_next_to_the_binary_inside_the_archive() {
    let manifest = Manifest::embedded().unwrap();
    for (triple, target) in &manifest.targets {
        let root = target.binary.split('/').next().unwrap();
        for member in &target.attribution {
            assert!(
                member.starts_with(&format!("{root}/")),
                "{triple}: {member} 与可执行文件不在同一个顶层目录"
            );
        }
    }
}

#[test]
fn every_target_keeps_the_upstream_license_and_notice() {
    // 上游归档里实测带着 LICENSE / NOTICE（见 vendor.json 的 _attributionNote）。
    // 这一格守的是"别哪天顺手把 attribution 清空了" —— 那不会报错，
    // 只会让引擎目录里少两个文件。
    let manifest = Manifest::embedded().unwrap();
    for (triple, target) in &manifest.targets {
        let names: Vec<&str> = target
            .attribution
            .iter()
            .map(|m| attribution_file_name(m))
            .collect();
        assert!(names.contains(&"LICENSE"), "{triple}: 少了 LICENSE");
        assert!(names.contains(&"NOTICE"), "{triple}: 少了 NOTICE");
    }
}

// ── 版本绑定：清单 vs 事实表 ────────────────────────────────────────────

#[test]
fn the_version_we_fetch_is_the_version_the_facts_table_was_measured_on() {
    // 这条判据是 T11a 留下的：`typst-facts.json` 里的转义集与符号名是**拿真二进制
    // 实测**出来的，它记的是"这些结论是在哪个版本上验的"。两边一分叉，就意味着
    // 我们可能正在取一个**没验过**的编译器 —— 而 `pnpm test` / `cargo test` 照旧全绿。
    let facts_path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../packages/md-export/src/export/typst-facts.json"
    );
    let text = std::fs::read_to_string(facts_path)
        .expect("读不到 typst-facts.json —— 路径变了？这一条判据就是为它存在的");
    let facts: serde_json::Value = serde_json::from_str(&text).unwrap();
    let raw = facts
        .get("typstVersion")
        .and_then(serde_json::Value::as_str)
        .expect("typst-facts.json 里没有 typstVersion 字段");
    // 事实表里存的是 `typst 0.15.1 (9dfd3a08)`（带 build hash）—— 那是探针写进去的
    // 原样输出，不该逼它改成裸版本号。所以按"清单的版本是不是它里面的一个词"对齐。
    let semver = raw
        .split_whitespace()
        .find(|w| {
            let parts: Vec<&str> = w.split('.').collect();
            parts.len() == 3 && parts.iter().all(|p| p.bytes().all(|b| b.is_ascii_digit()))
        })
        .unwrap_or_else(|| panic!("typstVersion 里找不到 x.y.z：{raw:?}"));

    let manifest = Manifest::embedded().unwrap();
    assert_eq!(
        manifest.version, semver,
        "要取的 Typst 版本与事实表上验过的版本分叉了 —— 要么改回验过的那个，\
         要么**重跑探针**（tools/probe-typst.py --write）再落盘。不许直接改数字。"
    );
}

// ── 逐条拒绝 ──────────────────────────────────────────────────────────

#[test]
fn rejects_a_version_that_is_not_x_dot_y_dot_z() {
    // 四段（`1.2.3.4`）与空段（`0.15.`）都要被挡住 —— 它们拼出来的地址
    // 会指向 404，而症状是"下载失败"，看起来像网络问题。
    for bad in ["0.15", "0.15.", "0.15.1-rc1", "0.15.x", "1.2.3.4", "1.2.3 "] {
        let msg = reject(&[("\"version\": \"1.2.3\"", &format!("\"version\": \"{bad}\""))]);
        assert!(msg.contains("version 不是 x.y.z"), "{bad:?} → {msg}");
    }
}

#[test]
fn rejects_a_release_base_without_a_trailing_slash() {
    let msg = reject(&[("https://example.invalid/v/", "https://example.invalid/v")]);
    assert!(msg.contains("releaseBase"), "{msg}");
}

#[test]
fn rejects_an_empty_target_table() {
    let json = r#"{"version":"1.2.3","releaseBase":"https://e.invalid/","targets":{}}"#;
    let msg = Manifest::parse(json).unwrap_err().to_string();
    assert!(msg.contains("targets 是空的"), "{msg}");
}

#[test]
fn rejects_hashes_that_are_not_sixty_four_lowercase_hex() {
    // 每一格都对应一种真实的抄错方式：漏一位、多一位、大小写、抄进一个
    // 不是十六进制的字母（`g` 到 `z` 里最容易混进来的是 `g` 与 `o`）。
    let cases = [
        "a".repeat(63),
        "a".repeat(65),
        "A".repeat(64),
        format!("{}g", "a".repeat(63)),
        String::new(),
    ];
    let full = "a".repeat(64);
    for bad in &cases {
        let msg = reject(&[(full.as_str(), bad.as_str())]);
        assert!(msg.contains("64 位小写 hex"), "{bad:?} → {msg}");
    }
}

#[test]
fn rejects_an_empty_asset_binary_or_attribution() {
    let msg = reject(&[("\"asset\": \"t.zip\"", "\"asset\": \"\"")]);
    assert!(msg.contains("asset 是空的"), "{msg}");

    let msg = reject(&[("\"binary\": \"t/typst.exe\"", "\"binary\": \"\"")]);
    assert!(msg.contains("binary 是空的"), "{msg}");

    let msg = reject(&[(
        "\"attribution\": [\"t/LICENSE\", \"t/NOTICE\"]",
        "\"attribution\": []",
    )]);
    assert!(msg.contains("attribution 是空的"), "{msg}");
}

#[test]
fn rejects_an_attribution_member_from_a_different_archive_root() {
    // ⚠️ 两个成员**都要**在别的顶层目录下，不能只改一个。
    //
    // 只改一个的话（`["other/LICENSE", "t/NOTICE"]`），把判据反相（`!=` → `==`）
    // 之后第二个成员 `t/NOTICE` 仍然会命中 ⇒ 清单**照样被拒**、这一格**照样绿** ——
    // 它只是"以另一种理由"被拒了。这是突变验证抓出来的：那条反相突变确实被抓住了，
    // 但抓它的是 `embedded_manifest_is_valid`（合法清单被全拒），**不是这一条**。
    // 两个都改出去，这一格才真的只在"判据正确"时通过。
    let msg = reject(&[(
        "\"attribution\": [\"t/LICENSE\", \"t/NOTICE\"]",
        "\"attribution\": [\"other/LICENSE\", \"other/NOTICE\"]",
    )]);
    assert!(msg.contains("不在同一个顶层目录"), "{msg}");
}

#[test]
fn rejects_attribution_members_that_would_overwrite_each_other() {
    // 引擎按**文件名**把它们落进同一个目录（`LICENSE` / `NOTICE`），
    // 重名 = 后一个静默盖掉前一个。
    let msg = reject(&[(
        "\"attribution\": [\"t/LICENSE\", \"t/NOTICE\"]",
        "\"attribution\": [\"t/LICENSE\", \"t/sub/LICENSE\"]",
    )]);
    assert!(msg.contains("重名"), "{msg}");
}

#[test]
fn rejects_unknown_fields_instead_of_ignoring_them() {
    // 忽略未知字段的话，一个拼错的键（`binSha256`）会让那份哈希**根本没被读进来**，
    // 而症状是"校验永远不跑"。
    let msg = reject(&[(
        "\"version\": \"1.2.3\",",
        "\"version\": \"1.2.3\", \"verison\": \"9.9.9\",",
    )]);
    assert!(msg.contains("不是合法的清单 JSON"), "{msg}");
    assert!(msg.contains("verison"), "报错里要指出是哪个键：{msg}");
}

#[test]
fn rejects_unknown_fields_inside_a_target_as_well() {
    // ⚠️ `deny_unknown_fields` 是**逐结构体**的：上面那一格（顶层塞个 `verison`）
    // 挡不住目标里的键。少了这一条，往 vendor.json 的一个平台里加一个 `Target`
    // 上还不存在的字段会被**静默忽略** —— 于是"我们以为配上了"的东西其实没生效，
    // 而全套测试照旧全绿。
    let msg = reject(&[(
        "\"asset\": \"t.zip\",",
        "\"asset\": \"t.zip\", \"stripPrefix\": \"t/\",",
    )]);
    assert!(msg.contains("不是合法的清单 JSON"), "{msg}");
    assert!(msg.contains("stripPrefix"), "报错里要指出是哪个键：{msg}");
}

#[test]
fn rejects_an_asset_whose_suffix_contradicts_its_format() {
    // 加平台时最容易犯的错：复制一段然后只改一半 —— 文件名改了、`format` 忘了改。
    // 两个方向都要挡，而且报错里要写清**该以什么结尾**，否则看报的人还是不知道
    // 该改哪一处。
    let msg = reject(&[("\"asset\": \"t.zip\",", "\"asset\": \"t.tar.xz\",")]);
    assert!(msg.contains(".zip"), "报错里要说清该以什么结尾：{msg}");

    let msg = reject(&[("\"format\": \"zip\"", "\"format\": \"tar.xz\"")]);
    assert!(msg.contains(".tar.xz"), "报错里要说清该以什么结尾：{msg}");
}

#[test]
fn rejects_a_format_we_do_not_implement() {
    let msg = reject(&[("\"format\": \"zip\"", "\"format\": \"tar.gz\"")]);
    assert!(msg.contains("tar.gz"), "{msg}");
    assert!(msg.contains("tar.xz"), "报错里要列出支持的那两个：{msg}");
}

#[test]
fn rejects_malformed_json() {
    let msg = Manifest::parse("{ not json").unwrap_err().to_string();
    assert!(msg.contains("不是合法的清单 JSON"), "{msg}");
}

// ── 平台身份 ──────────────────────────────────────────────────────────

#[test]
fn maps_every_supported_platform_to_its_triple() {
    let cases = [
        ("windows", "x86_64", "x86_64-pc-windows-msvc"),
        ("windows", "aarch64", "aarch64-pc-windows-msvc"),
        ("macos", "aarch64", "aarch64-apple-darwin"),
        ("macos", "x86_64", "x86_64-apple-darwin"),
        ("linux", "x86_64", "x86_64-unknown-linux-gnu"),
        ("linux", "aarch64", "aarch64-unknown-linux-gnu"),
    ];
    for (os, arch, triple) in cases {
        assert_eq!(triple_for(os, arch), Some(triple), "{os}/{arch}");
    }
}

#[test]
fn refuses_platforms_it_has_no_artifact_for() {
    for (os, arch) in [
        ("windows", "x86"),
        ("macos", "x86"),
        ("linux", "arm"),
        ("freebsd", "x86_64"),
        ("ios", "aarch64"),
    ] {
        assert_eq!(triple_for(os, arch), None, "{os}/{arch} 不该有产物");
    }
}

#[test]
fn every_triple_the_table_returns_is_in_the_manifest() {
    // 两处名单必须一一对应：`target.rs` 的映射表是手写的，`vendor.json` 也是。
    // 只改一处的话，症状是"这台机器上永远取不到引擎"。
    let manifest = Manifest::embedded().unwrap();
    for (os, arch) in [
        ("windows", "x86_64"),
        ("windows", "aarch64"),
        ("macos", "aarch64"),
        ("macos", "x86_64"),
        ("linux", "x86_64"),
        ("linux", "aarch64"),
    ] {
        let triple = triple_for(os, arch).unwrap();
        assert!(
            manifest.targets.contains_key(triple),
            "{os}/{arch} → {triple}，但清单里没有这一条"
        );
    }
}

#[test]
fn host_triple_is_exactly_what_the_table_says_for_this_machine() {
    // `host_triple` 自己**不该有任何判断**，它只是把 `consts` 递进 `triple_for`。
    // 少了这一格，"委派"被换成任何一个写死的三元组都不会有测试变红：
    // 引擎那条路只会走进 `UnknownTarget`，而那是另一条**合法**出路
    // （夹具清单本来就只有本机一个平台）。于是症状是"别人的机器上取不到引擎"。
    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;
    assert_eq!(host_triple().ok(), triple_for(os, arch), "本机 {os}/{arch}");
}

#[test]
fn archive_root_is_the_first_segment_and_survives_a_flat_name() {
    assert_eq!(
        archive_root("typst-x86_64-apple-darwin/NOTICE"),
        "typst-x86_64-apple-darwin"
    );
    assert_eq!(archive_root("typst-x/LICENSE"), "typst-x");
    // 没有 `/` 时是整个字符串。这一格就是 `split('/').next().unwrap_or(..)` 那个
    // 永远走不到的分支 —— 上游真把归档摊平了，清单里的 `attribution` 与
    // `asset` 就该在同一个"顶层目录"下，而不是一个空串。
    assert_eq!(archive_root("NOTICE"), "NOTICE");
}

#[test]
fn binary_file_name_carries_the_triple_and_only_windows_gets_dot_exe() {
    assert_eq!(
        binary_file_name("x86_64-pc-windows-msvc"),
        "typst-x86_64-pc-windows-msvc.exe"
    );
    assert_eq!(
        binary_file_name("aarch64-apple-darwin"),
        "typst-aarch64-apple-darwin"
    );
    assert_eq!(
        binary_file_name("x86_64-unknown-linux-gnu"),
        "typst-x86_64-unknown-linux-gnu"
    );
    // 判据是"含 windows 就带 .exe"，所以 arm64 那一格也成立 —— 写出来是为了说明
    // 这个函数判的是**三元组里有没有 windows**，不是"是不是 msvc"。
    assert_eq!(
        binary_file_name("aarch64-pc-windows-msvc"),
        "typst-aarch64-pc-windows-msvc.exe"
    );
}

#[test]
fn attribution_file_name_keeps_the_upstream_basename() {
    assert_eq!(attribution_file_name("typst-x/LICENSE"), "LICENSE");
    assert_eq!(attribution_file_name("typst-x/NOTICE"), "NOTICE");
    // 没有 `/` 时它自己就是文件名 —— 上游真把归档摊平了也不该崩。
    assert_eq!(attribution_file_name("NOTICE"), "NOTICE");
}

#[test]
fn the_embedded_text_is_the_file_on_disk() {
    // 这一格守的是"嵌进去的那一份就是仓库里那一份"。它们本来就是同一个文件
    // （include_str!），所以这一格真正的用途是：**当有人把 EMBEDDED 改成
    // 另一个常量时**会红。
    let on_disk = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/vendor.json"))
        .expect("读不到 vendor.json");
    assert_eq!(EMBEDDED, on_disk);
}
