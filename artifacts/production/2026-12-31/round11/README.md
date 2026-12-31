# 第十一轮 WebKitGTK 交错复验

2026-12-31，Ubuntu 22.04.5 x86_64、系统 WebKitGTK 2.50.4、软件渲染、Xvfb 1440×950。A 和 B 的二进制摘要见[第十一轮报告](../../../../release/0.1.0/ROUND11_REMEDIATION.md)。同一批的 A 固定作为分母，时间上升或 FPS 下降超过 15% 记为 regression，基数为零记为 incomparable。详见[60 对查找和 24 对滚动](comparisons.json)。

| 批次 | 第一份 | 第二份 |
|---|---|---|
| 1 AB | [A](1-AB-A/) | [B](1-AB-B/) |
| 2 BA | [B](2-BA-B/) | [A](2-BA-A/) |
| 3 AB | [A](3-AB-A/) | [B](3-AB-B/) |
| 4 BA | [B](4-BA-B/) | [A](4-BA-A/) |

每个目录包含 scroll.json、find.json 和对应的完整控制台输出。截图在 JSON 的 screenshots 字段按原文件名索引，按像素去重并无损保存为 WebP，逐张验证 RGB 一致。完整配置、文稿和数据库保留在本地。

在仓库根目录设置 BINARY 为待测 Tauri release 的绝对路径，MB_DRIVER 指向匹配版本的 WebKitWebDriver。每次使用空的 OUT 目录和空闲端口。需要 scrot、xvfb-run 和项目依赖。

```bash
export MB_ISOLATED_XVFB=1
mkdir -p .workbuddy/round11
for probe in linux-reading linux-native-find; do
  OUT="$(mktemp -d "$PWD/.workbuddy/round11/$probe.XXXXXX")" \
    xvfb-run -a -s '-screen 0 1440x950x24 -nolisten tcp' python3 "apps/desktop/tests/$probe.py"
done
```

以上步骤依表中顺序分别对八份样本执行。每轮使用 180 个帧间隔。没有命中的查询没有末项，记录为 null。回调频率无法代表真实显示器呈现率。
