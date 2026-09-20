//! 解包：从归档里按成员名取出字节。
//!
//! 夹具在 `tests/fixtures/`，是**系统工具**（`tar -cJf` / `zip`）造的，
//! 造法与哈希都记在 `tests/fixtures/README.md` 里。
//!
//! 为什么不用代码在测试里现造：造归档要用压缩器，而解归档用的是同一个 crate 的
//! 解压器。两边出自同一份实现的话，"压缩器和解压器一起错了"在测试里**看不见**。
//!
//! ⚠️ 本文件里出现的哈希常量都是**另外量过一遍写死的**（`shasum -a 256`），
//! 不是拿被测代码算出来的 —— 否则断言与实现一起动，怎么改都绿（工作约定 18）。

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]

use md_typst::manifest::ArchiveFormat;
use md_typst::{Error, archive, sha256_hex};

const TAR_XZ: &[u8] = include_bytes!("fixtures/tiny.tar.xz");
const ZIP: &[u8] = include_bytes!("fixtures/tiny.zip");

/// 归档的 sha256。由 `shasum -a 256` 量出。
const TAR_XZ_SHA: &str = "6d48036dc98d8ca693232ee718d06aac77045a0b87159035c1c02491b6e347e9";
const ZIP_SHA: &str = "381c29d18f18ed4995dff3c10809d260d5aaffa2fa7c94a6e5910dc1ba9010e3";

/// 成员的 sha256。由 `tar -xOJf … | shasum -a 256` / `unzip -p … | shasum -a 256` 量出。
const TAR_MEMBER_SHA: &str = "9a40e0750811ec08c4b139e63408f016db74eaf8e1b36a053d4ac16e0189ecf8";
const ZIP_MEMBER_SHA: &str = "816633bb95baaec284d80a639758d643e2133e9922f4ead70d983df050c35ce2";
const LICENSE_SHA: &str = "768f23ce485cf25ba762c8e5920dd58f392141b4669eaa7881baf208b83ca5c8";
const NOTICE_SHA: &str = "18758fcd086f0d90c0d9824b9afe25e37fdc5f7e8622bf953613c2314c5b82c0";

const TAR_MEMBER: &str = "typst-aarch64-apple-darwin/typst";
const ZIP_MEMBER: &str = "typst-x86_64-pc-windows-msvc/typst.exe";
const TAR_LICENSE: &str = "typst-aarch64-apple-darwin/LICENSE";
const TAR_NOTICE: &str = "typst-aarch64-apple-darwin/NOTICE";
const TAR_README: &str = "typst-aarch64-apple-darwin/README.md";

fn wanted(names: &[&str]) -> Vec<String> {
    names.iter().map(|s| (*s).to_owned()).collect()
}

// ── 先证明"我们的 sha256 与系统工具算的是同一个东西" ────────────────────

#[test]
fn sha256_matches_the_system_tool_on_both_fixtures() {
    // 这一格是整份用例的地基：下面所有"哈希相符"的断言都建立在
    // `sha256_hex` 算得对之上。它拿的是**外部工具**给的常量，所以
    // "实现与常量一起错"这件事在这里是看得见的。
    assert_eq!(sha256_hex(TAR_XZ), TAR_XZ_SHA);
    assert_eq!(sha256_hex(ZIP), ZIP_SHA);
}

#[test]
fn sha256_is_lowercase_hex_of_the_right_shape() {
    let hex = sha256_hex(b"");
    // 空串的 sha256 是个广为人知的常量，再写死一次。
    assert_eq!(
        hex,
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    // ⚠️ 上面那一条**看不见"少了前导零"**：空串的摘要里**一个小于 0x10 的字节都没有**
    // （逐个看 e3 b0 c4 42 98 fc 1c 14 9a fb f4 c8 99 6f b9 24 27 ae 41 e4 64 9b 93
    //   4c a4 95 99 1b 78 52 b8 55 —— 最小的两位是 `1b` 与 `14`），于是把格式化改成
    // `{byte:x}` 在它身上**完全看不出来**。
    //
    // 这是突变验证抓出来的：那条突变确实被抓住了，但抓它的是下面拿夹具归档做的
    // `sha256_matches_the_system_tool_on_both_fixtures`，**不是这一条** —— 也就是说
    // 这一条当时只是"名字里写着 64 位"，并不真的守着 64 位。补一个含 `0e` / `04`
    // 的向量，让这一条自己也有牙（`2cf24dba…9824` 由 `printf hello | shasum -a 256` 量出）。
    assert_eq!(
        sha256_hex(b"hello"),
        "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
    );
    assert_eq!(hex.len(), 64);
    assert!(
        hex.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
        "必须是小写 —— 大写会让清单里那六条哈希全部报「不符」"
    );
}

// ── 取出成员 ──────────────────────────────────────────────────────────

#[test]
fn extracts_a_member_from_tar_xz() {
    let files = archive::extract(TAR_XZ, ArchiveFormat::TarXz, &wanted(&[TAR_MEMBER])).unwrap();
    assert_eq!(files.len(), 1);
    let bytes = &files[TAR_MEMBER];
    assert_eq!(sha256_hex(bytes), TAR_MEMBER_SHA);
    // 反向断言：取出来的确实是那个脚本，不是一堆零。
    assert!(String::from_utf8_lossy(bytes).contains("typst 0.15.1 (fixture)"));
}

#[test]
fn extracts_a_member_from_zip() {
    let files = archive::extract(ZIP, ArchiveFormat::Zip, &wanted(&[ZIP_MEMBER])).unwrap();
    assert_eq!(files.len(), 1);
    let bytes = &files[ZIP_MEMBER];
    assert_eq!(sha256_hex(bytes), ZIP_MEMBER_SHA);
    assert!(String::from_utf8_lossy(bytes).starts_with("MZ fixture"));
}

#[test]
fn extracts_the_binary_and_the_attribution_files_in_one_pass() {
    // 生产路径上一次要取三个成员（可执行 + LICENSE + NOTICE），而归档里有四个
    // —— `README.md` 必须**留在归档里**。它是上游给用户看的说明，
    // 没有任何归属义务，落进引擎目录只是多一个没人看的文件。
    let files = archive::extract(
        TAR_XZ,
        ArchiveFormat::TarXz,
        &wanted(&[TAR_MEMBER, TAR_LICENSE, TAR_NOTICE]),
    )
    .unwrap();
    assert_eq!(files.len(), 3);
    assert_eq!(sha256_hex(&files[TAR_LICENSE]), LICENSE_SHA);
    assert_eq!(sha256_hex(&files[TAR_NOTICE]), NOTICE_SHA);
    assert!(
        !files.contains_key(TAR_README),
        "没点名要的成员不该出现在结果里"
    );
    // 反向断言：NOTICE 里确实是上游那份归属文本，不是一堆零。
    assert!(
        String::from_utf8_lossy(&files[TAR_NOTICE]).contains("third party components"),
        "取出来的 NOTICE 内容不对"
    );
}

// ── 失败要有话说 ──────────────────────────────────────────────────────

#[test]
fn a_missing_member_reports_what_the_archive_actually_has() {
    let err = archive::extract(TAR_XZ, ArchiveFormat::TarXz, &wanted(&["nope/typst"])).unwrap_err();
    match &err {
        Error::MemberMissing { member, members } => {
            assert_eq!(member, "nope/typst");
            // 报错里必须带上归档里**实际有什么** —— 那一份清单就是修 vendor.json
            // 所需要的全部信息。
            assert!(members.contains(TAR_MEMBER), "实际成员：{members}");
        }
        other => panic!("该报 MemberMissing，报的是 {other:?}"),
    }
}

#[test]
fn a_missing_member_in_a_zip_reports_what_the_archive_actually_has() {
    let err = archive::extract(ZIP, ArchiveFormat::Zip, &wanted(&["nope/typst.exe"])).unwrap_err();
    match &err {
        Error::MemberMissing { members, .. } => {
            assert!(members.contains(ZIP_MEMBER), "实际成员：{members}");
        }
        other => panic!("该报 MemberMissing，报的是 {other:?}"),
    }
}

#[test]
fn zip_bytes_declared_as_tar_xz_are_rejected() {
    // 清单里的 `format` 与上游实际给的产物对不上时，症状就是这一条。
    let err = archive::extract(ZIP, ArchiveFormat::TarXz, &wanted(&[TAR_MEMBER])).unwrap_err();
    assert!(err.to_string().contains("xz 解压失败"), "{err}");
}

#[test]
fn tar_xz_bytes_declared_as_zip_are_rejected() {
    let err = archive::extract(TAR_XZ, ArchiveFormat::Zip, &wanted(&[ZIP_MEMBER])).unwrap_err();
    assert!(err.to_string().contains("zip 归档读不出来"), "{err}");
}

#[test]
fn a_truncated_archive_is_rejected_not_silently_empty() {
    // 下载断在半路是最常见的传输故障。它必须**报错**，而不是返回一个空 map
    // —— 后者会让上层把"没取到"当成"取到了但内容为空"。
    let half = &TAR_XZ[..TAR_XZ.len() / 2];
    let err = archive::extract(half, ArchiveFormat::TarXz, &wanted(&[TAR_MEMBER])).unwrap_err();
    assert_eq!(err.reason(), md_typst::Reason::Manifest, "{err}");

    let half = &ZIP[..ZIP.len() / 2];
    let err = archive::extract(half, ArchiveFormat::Zip, &wanted(&[ZIP_MEMBER])).unwrap_err();
    assert_eq!(err.reason(), md_typst::Reason::Manifest, "{err}");
}

#[test]
fn a_traversal_shaped_member_name_is_just_a_name() {
    // 成员名只用来**匹配**，一个字符都不会进文件系统（落盘的名字由
    // `target::binary_file_name` 算）。所以一个 `../` 形状的名字在这里
    // 与别的名字没有区别 —— 它只是匹配不上，然后报"归档里没有它"。
    //
    // 这一格守的是**结构上的那个性质**，不是一段过滤代码：真穿越进不来，
    // 是因为路径从来没被用过，而不是因为有人写了一行 `if name.contains("..")`。
    let err = archive::extract(
        TAR_XZ,
        ArchiveFormat::TarXz,
        &wanted(&["typst-aarch64-apple-darwin/../../escape"]),
    )
    .unwrap_err();
    assert!(matches!(err, Error::MemberMissing { .. }), "{err:?}");
}
