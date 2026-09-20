# 解包夹具

两个归档，**字节就是判据**：`tests/archive.rs` 里写死了它们的 sha256，
而那些哈希是用**系统工具**量出来的，不是被测代码算的（工作约定 9）。

它们照抄**上游归档的真实形状**：一个以三元组命名的顶层目录，里面是
可执行文件 + `LICENSE` + `NOTICE` + `README.md`（实测上游六个平台都是这四件）。
照抄形状是有用的 —— "一次只取其中三件、把 `README.md` 留下"正是生产路径。

| 文件 | sha256 |
|---|---|
| `tiny.tar.xz` | `6d48036dc98d8ca693232ee718d06aac77045a0b87159035c1c02491b6e347e9` |
| `tiny.zip` | `381c29d18f18ed4995dff3c10809d260d5aaffa2fa7c94a6e5910dc1ba9010e3` |

成员内容的 sha256（两个归档里同名成员的内容**相同**）：

| 成员 | sha256 |
|---|---|
| `typst` / `typst.exe` | `9a40e0750811ec08c4b139e63408f016db74eaf8e1b36a053d4ac16e0189ecf8` / `816633bb95baaec284d80a639758d643e2133e9922f4ead70d983df050c35ce2` |
| `LICENSE` | `768f23ce485cf25ba762c8e5920dd58f392141b4669eaa7881baf208b83ca5c8` |
| `NOTICE` | `18758fcd086f0d90c0d9824b9afe25e37fdc5f7e8622bf953613c2314c5b82c0` |
| `README.md` | `54b9eced5fa2843307d6548ed629ffadaffaec6115e2b72a521e4ac254334746` |

## 它们是怎么造出来的

```sh
for d in typst-aarch64-apple-darwin typst-x86_64-pc-windows-msvc; do
  mkdir -p "build/$d"
  printf 'Apache License\nVersion 2.0 (fixture)\n'        > "build/$d/LICENSE"
  printf 'Licenses for third party components (fixture)\n' > "build/$d/NOTICE"
  printf '# typst (fixture)\n'                             > "build/$d/README.md"
done
printf '#!/bin/sh\necho "typst 0.15.1 (fixture)"\n' > build/typst-aarch64-apple-darwin/typst
chmod 755 build/typst-aarch64-apple-darwin/typst
printf 'MZ fixture: typst 0.15.1 (fixture)\r\n' > build/typst-x86_64-pc-windows-msvc/typst.exe
(cd build && tar -cJf ../tiny.tar.xz typst-aarch64-apple-darwin)
(cd build && zip -q -X -r ../tiny.zip typst-x86_64-pc-windows-msvc)
rm -rf build
shasum -a 256 tiny.tar.xz tiny.zip
```

**为什么不用代码在测试里现造**：造归档要用压缩器，而解归档用的是同一个 crate 的
解压器（`lzma-rs` / `zip`）。两边出自同一份实现的话，"压缩器和解压器一起错了"
这件事在测试里是**看不见的**。用 `tar` / `zip` 这两个外部工具造，才谈得上
"另一边是对的"。

⚠️ 这两个文件受 `.gitattributes` 里那两条 `-text` 保护 —— 少一行，`text=auto`
会在检出时改写它们的字节，哈希对不上，而症状是"解包器坏了"。
