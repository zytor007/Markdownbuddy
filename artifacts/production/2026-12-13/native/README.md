# macOS 文稿验收

2026-12-13，Apple M4、macOS 26.5.1。使用本轮创建的本地测试稿、系统打开与保存面板和独立的 Tauri QA 应用。QA 身份为 `com.markdownbuddy.local.qa.20261213`。没有操作日常使用的应用进程。测试分阶段进行，初始文稿流程、修复前后截图与最终包回归分开记录。

## 文稿与字节

1. 从工作台[新建](screenshots/new-document.png)，打开[中英文文稿](fixture/journal.md)和[第二份文稿](fixture/second.md)，多标签切换，在[阅读区](screenshots/journal-read.png)查找[回归观察点](screenshots/find.png)，切换编辑和源码模式。
2. 输入英文并用 macOS 简体拼音提交「你好」。撤销移除中文，重做恢复，手动保存。核对[输入及回读](ime-result.log)、[保存时的字节副本](ime-saved.md)和[界面](screenshots/ime-saved.png)。
3. 本地追加 QA draft，外部追加 External change。查看[行差异](screenshots/conflict.png)，拒绝后[再次保存仍被拦截](screenshots/conflict-save.png)。[磁盘文件](fixture/qa-writing.md)保留外部内容，[另存副本](fixture/qa-writing-utf8.md)保留本地编辑。[保留草稿退出](screenshots/quit.png)后重开会[提示磁盘已改变](screenshots/recover.png)，[恢复草稿](screenshots/recovered.png)未覆盖磁盘。
4. [GBK 文件](screenshots/legacy.png)另存为 UTF-8，回读等于原始 GBK 解码加上输入的 GBK-test。另一次在编辑期间临时移走测试原件，[保存失败](screenshots/save-failure.png)后[另存成功](screenshots/save-recovered.png)，副本保留末尾的 Safe retry，原件移回后 SHA-256 一致。
5. 用目录名包含空格、井号和字面量 %20 的文稿验证相对图片。引用 `media/封面%20%231.svg` 时，[修复前](screenshots/path-before.png)丢失目录，[修复后](screenshots/path-after.png)正确显示。跨平台路径单测包括 Windows 盘符。
6. QA 应用通过原生保存面板导出 [HTML](fixture/journal.html)、[Typst](fixture/journal.typ) 和 [PDF](fixture/journal.pdf)。PDF 使用预先放入 QA 目录的 Typst 0.15.1 本地缓存。HTML 内联 SVG 与原图逐字节相同，Typst 保留相对路径，PDF 提取到图片标签、分式、中文表格和最后一段英文。已检查[栅格化页面](screenshots/exported-page-1.png)。该稿的 ECharts 配置缺少纵轴，导出保留源码并[显示兼容性提示](screenshots/export-html.png)。完整图表示例另有界面测试。
7. 最终 QA 包打开 10,485,760 字节文稿，重复激活[源码模式](screenshots/large-ready.png)后跳至文末并[输入 LAST-CHECK](screenshots/large-source-end.png)，撤销后[恢复已保存状态](screenshots/large-reading.png)。[切换到阅读](screenshots/large-read-final.png)，按 0860 筛选大纲并回车，[跳至目标章节](screenshots/large-section.png)。原始哈希一致。此处只验证操作，不推算 WKWebView 帧率。

运行 `python3 artifacts/production/2026-12-13/native/verify.py` 可复查[输入哈希](inputs.sha256)和[成品哈希](verified.json)，需要 Poppler 的 pdftotext。Git 中的 10 MiB 输入以 gzip 保存，脚本可直接读取压缩版本。

## 退出和试用包

初始版本的 ⌘Q 可绕过保存确认。现在菜单退出和快捷键都走窗口关闭流程。用 [Swift 辅助功能测试](../../../../apps/desktop/tests/macos-quit-smoke.swift) 在最后一个字符输入后立即退出，验证取消、保留草稿、重启恢复和保存退出。见[修复后首轮](quit-regression.txt)、[最终包复测](quit-final.txt)与[确认框](screenshots/command-q.png)。未验证强制结束进程或系统关机。

独立试用版身份为 `com.markdownbuddy.local.trial.20261213`。它与 QA 包共用 f0a38c9 的生产前端和 Rust 源码，构建时覆盖产品名、标识，关闭 updater 制品生成。使用本机 ad-hoc 签名。[解压和验签](trial-check.txt)验证了四个字体、NOTICE 和三份许可证。试用版[工作台](idle/welcome.png)经过[五次独立进程测量](idle/footprint.json)，在出现打开按钮后等待 10 秒，再累计归属进程的 physical footprint，范围为 103,977,352–110,531,000 字节。[测量程序](macos-idle.m)限制为该试用身份。未做 Developer ID 签名、公证或干净设备升级验收。
