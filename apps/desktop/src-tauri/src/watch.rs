//! 文件监听（T9e）。
//!
//! 目的只有一个：**别人改了我们正打开着的文件时，让用户知道**。
//! 典型场景是 AI 代理在后台写同一个文件（`docs/01` 把它列成 P0）。
//!
//! # 这一层只回答一个问题
//!
//! 「**哪个路径**在刚才这一小段时间里被碰过」。
//!
//! 它**不**回答"变成了什么"、也**不**回答"该怎么办"：
//!
//! * 变成什么 —— 前端收到事件后自己读一遍盘（`read_document`），
//!   拿到的是和打开文档时同一份快照。
//! * 该怎么办 —— 是不是我们自己刚存的那一次写入？本地有没有未保存改动？
//!   该直接接受还是拦住？这些判据全在 `shell/external.ts` 与 `store` 里。
//!
//! 这样切分的理由是本仓那条老规矩：**判据先纯数据、后接线**。
//! 上面那两个问题都是纯函数能回答的，写在这里就只能靠跑整个应用来验证。
//!
//! # 去抖交给库，不在外壳里手写
//!
//! 一次保存会触发一串事件：写内容 → 改 mtime → 原子替换的 rename。
//! 去抖 250ms（`docs/02` 的 W13）之后，同一个文件只报一次。
//!
//! ⚠️ 这一段**刻意**用 `notify-debouncer-mini` 而不是自己写：
//! 手写去抖就是第二个没人测过的实现，而它的失败方式是"偶尔报两次"
//! —— 恰好是最难在测试里抓住、又最容易让用户觉得"这软件一惊一乍"的那种。
//!
//! # 依赖反转：`WatchState::new` 收一个闭包，不收 `AppHandle`
//!
//! 这是为了让 [`WatchState::set_paths`] **能测**。
//!
//! 早先的写法是 `set_paths(&self, app: &AppHandle, paths)`，内部拿 `app.emit`
//! 广播 —— 那让"加进去的路径真的在看着吗、移出去的真的不看了吗"这两条判据
//! 只能靠跑整个应用来验（`AppHandle` 在普通单测里造不出来）。
//!
//! 换成闭包之后，测试用一条 channel 当广播口，再往真实临时目录里写文件，
//! 整条路都能裸测 —— 而产品侧要传的只是一个 `app.emit` 的封装
//! （[`broadcaster`]）。事件名与载荷形状仍然只在这一层出现。
//!
//! # 与 `md-fs` 的边界
//!
//! 这里**一个字节都不读**。监听只需要路径，内容永远由 `md-fs` 打开。
//! 于是"永不损坏用户文件"那套字节级测试守着的仍然只有一份实现。
//!
//! # 网盘同步目录
//!
//! OneDrive / 坚果云这类同步目录上的监听行为与本地盘不同（`docs/02` 的 W13），
//! 本批**刻意不做**降级 —— 那是 T12 的事。这里如实记一笔，
//! 免得后来的人以为"监听一定可靠"。

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{DebounceEventResult, Debouncer, new_debouncer};
use serde::Serialize;
use tauri::{AppHandle, Emitter as _};

use crate::error::IpcError;

/// 去抖窗口，毫秒。
///
/// 250ms 来自 `docs/02` 的 W13。太短会把一次保存拆成两三条，
/// 太长则让"文件刚被 AI 改完"的提示显得迟钝。
pub const DEBOUNCE_MS: u64 = 250;

/// 变化事件名。前端 `ipc/index.ts` 的 `onDocumentChanged` 监听它。
pub const CHANGE_EVENT: &str = "document:changed";

/// 一次去抖之后报给前端的载荷。
///
/// 只有路径，**没有内容**。理由见模块头注：内容由前端读一遍盘拿，
/// 那份快照里带着编码、行尾、字节数 —— 在这里拼一份只会是第二份口径。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeEvent {
    /// 这一批里被碰过的路径（已去重，顺序不保证）。
    pub paths: Vec<String>,
}

/// 打开着的文件的监听器集合。
///
/// 一个应用一份，挂在 Tauri 的 managed state 上（见 `lib.rs` 的 `setup`）。
///
/// # 为什么是"一个 watcher + 一个路径集合"而不是"每个路径一个 watcher"
///
/// 底层后端本来就是一个句柄能看多个路径（inotify / FSEvents /
/// `ReadDirectoryChangesW` 都是），一个路径开一个只会多出几份线程与句柄。
/// 标签数量变化时也只需要补差集，不必全部推倒重建 ——
/// 重建会让所有路径重新注册，那正是"同一次变化报两遍"的常见来源。
pub struct WatchState {
    inner: Mutex<Inner>,
}

struct Inner {
    /// 还没建 debouncer 时留着它。建好之后 `take()` 掉（闭包已经交给后台线程了）。
    ///
    /// 留着这一步是为了**不把"建不起来"变成启动失败**：平台后端资源耗尽这类事
    /// 不该让应用打不开，而它真正显形的时刻是用户打开文件的时候。
    on_change: Option<Box<dyn FnMut(Vec<PathBuf>) + Send>>,
    debouncer: Option<Debouncer<RecommendedWatcher>>,
    /// 当前**已经**注册过的路径。与 `debouncer` 同生共死。
    watched: HashSet<PathBuf>,
}

impl std::fmt::Debug for WatchState {
    /// 只报"现在看着哪些路径"。
    ///
    /// `Debouncer` 里是平台句柄与后台线程，打不出有意义的东西；
    /// 而排查问题时想看的恰恰是那份路径清单。
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let watched = self.inner.lock().map(|inner| inner.watched.clone());
        match watched {
            Ok(paths) => formatter
                .debug_struct("WatchState")
                .field("watched", &paths)
                .finish(),
            // 锁中毒说明别处 panic 了。这里**不** unwrap —— 报错路径上的二次 panic
            // 会把真正的现场埋掉。
            Err(_) => formatter.debug_struct("WatchState").finish_non_exhaustive(),
        }
    }
}

impl WatchState {
    /// 造一个监听集合。`on_change` 在去抖之后收到一批路径。
    ///
    /// 闭包而不是 `AppHandle` —— 理由见模块头注的"依赖反转"一节。
    /// 产品侧传 [`broadcaster`] 就行。
    pub fn new<F>(on_change: F) -> Self
    where
        F: FnMut(Vec<PathBuf>) + Send + 'static,
    {
        Self {
            inner: Mutex::new(Inner {
                on_change: Some(Box::new(on_change)),
                debouncer: None,
                watched: HashSet::new(),
            }),
        }
    }

    /// 让监听集合与 `paths` 完全一致。
    ///
    /// **全量**语义：传什么就是什么（与 `session_set_tabs` 同一条规矩）。
    /// 前端在标签集合变化时整份传一次即可，不必自己算增删 ——
    /// 差集在 [`plan`] 里算，那里有测试。
    ///
    /// 传空数组是合法的，含义是"现在没有打开的文件"，此时监听器留着但不看任何路径
    /// （下次打开文件时省掉一次重建）。
    ///
    /// # 错误
    ///
    /// 只在"平台后端建不起来"时返回错误（`watch_unavailable`）。
    /// 单个路径注册失败**不算**失败 —— 见下面的注释。
    pub fn set_paths(&self, paths: &[PathBuf]) -> Result<(), IpcError> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| IpcError::new("watch_unavailable", "the watcher lock was poisoned"))?;

        if inner.debouncer.is_none() {
            let on_change = inner.on_change.take().ok_or_else(|| {
                // 走到这里说明**上**一次创建就失败了（闭包已经被 take 走并丢掉）。
                // 同一台机器上重试也不会成功，所以直接报出来。
                IpcError::new(
                    "watch_unavailable",
                    "the file watcher could not be created earlier in this session",
                )
            })?;
            inner.debouncer = Some(debouncer(Duration::from_millis(DEBOUNCE_MS), on_change)?);
        }

        let (start, stop) = plan(&inner.watched, paths);

        {
            // 借用只活在这个块里 —— 出了块才能改 `inner.watched`。
            let debouncer = inner
                .debouncer
                .as_mut()
                .ok_or_else(|| IpcError::new("watch_unavailable", "the watcher was not created"))?;
            let watcher = debouncer.watcher();

            for path in &stop {
                // 停不掉只意味着它本来就没在监听（文件被删了、或系统把它丢了）。
                // 这不是用户能做什么的事，也不该让整次同步失败。
                let _ = watcher.unwatch(path);
            }

            for path in &start {
                if let Err(error) = watcher.watch(path, RecursiveMode::NonRecursive) {
                    // ⚠️ **刻意不整体失败**：一个文件监听不上（多半是刚被删掉或挪走）
                    // 不该让其它标签的监听一起失效。真正要紧的那件事 ——
                    // "这个文件现在读不到了" —— 会在前端下一次读盘时变成一条
                    // 错误横幅，那才是用户需要看到的信号。
                    eprintln!("无法监听 {}：{error}", path.display());
                }
            }
        }

        inner.watched = paths.iter().cloned().collect();
        Ok(())
    }
}

/// 把一批路径广播给前端。
///
/// 交给 [`WatchState::new`] 用。放在这里而不是 `lib.rs`，是因为**事件名与载荷
/// 形状是这一层的事** —— 装配层不该知道 `ChangeEvent` 长什么样。
pub fn broadcaster(app: &AppHandle) -> impl FnMut(Vec<PathBuf>) + Send + 'static {
    let app = app.clone();

    move |paths| {
        let event = ChangeEvent {
            paths: paths
                .iter()
                .map(|path| path.display().to_string())
                .collect(),
        };

        // 广播失败只意味着"这次变化没告诉前端"。没有补救手段，
        // 也**不该**让监听线程因此退出 —— 下一次变化还要照报。
        let _ = app.emit(CHANGE_EVENT, event);
    }
}

/// 造一个去抖监听器，把每批变化交给 `on_change`。
///
/// 窗口做成参数是为了让测试能用短窗口（用例不该为了等去抖而慢下来）。
///
/// # 错误
///
/// 平台后端建不起来时返回 `watch_unavailable`。
pub fn debouncer<F>(
    window: Duration,
    mut on_change: F,
) -> Result<Debouncer<RecommendedWatcher>, IpcError>
where
    F: FnMut(Vec<PathBuf>) + Send + 'static,
{
    new_debouncer(window, move |result: DebounceEventResult| {
        // 监听错误在这一层**没有可做的补救**：文件没了、权限没了、后端抽风。
        // 前端下一次读盘会撞上同一个问题并在那里变成一条真正的错误横幅，
        // 所以这里只丢给 stderr，不编一个"监听出错"的状态出来 ——
        // 那会是一条没有动作、也没有文案归宿的横幅。
        let Ok(events) = result else {
            return;
        };

        let paths: Vec<PathBuf> = events.into_iter().map(|event| event.path).collect();

        // ⚠️ 空批次这个守卫**刻意留着**，尽管库目前不会交空批次出来：
        // 它挡住的是一次"广播一个空数组"—— 前端会为此白读一轮盘。
        // **如实记一笔**：这一行没有测试钉着（造不出"库交空批次"这个输入），
        // 它靠的是"库不会这么做"这个假设。突变清单里标为已知无判据。
        if !paths.is_empty() {
            on_change(paths);
        }
    })
    .map_err(|error| IpcError::new("watch_unavailable", error.to_string()))
}

/// 算出"这次要新监听哪些、要停掉哪些"。
///
/// 抽成纯函数是为了能裸测：真实的 `watch` / `unwatch` 要碰文件系统与平台后端，
/// 而这段代码里唯一会悄悄错的地方就是**差集算得对不对**。
///
/// 返回 `(要注册的, 要注销的)`，两者都不含交集，且 `要注册的` 按 `next` 的顺序
/// —— 顺序确定才好断言。
fn plan(current: &HashSet<PathBuf>, next: &[PathBuf]) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let mut start = Vec::new();
    let mut seen = HashSet::new();

    for path in next {
        // 同一个文件被两个标签打开时只监听一次：监听问的是"这个路径变了"，
        // 与打开它的标签有几个无关。去重靠 `seen`，因为 `start` 是个 Vec。
        if !current.contains(path) && seen.insert(path.clone()) {
            start.push(path.clone());
        }
    }

    let stop = current
        .iter()
        .filter(|path| !next.contains(path))
        .cloned()
        .collect();

    (start, stop)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

    use super::*;
    use md_fs::testutil::TempDir;
    use std::sync::mpsc;

    /// 测试里用的去抖窗口。比产品的 250ms 短得多 —— 用例不该为了等去抖而慢下来。
    /// 连写几次的总时长仍然远小于它，所以"合并成一批"这条判据照样成立。
    const TEST_WINDOW: Duration = Duration::from_millis(120);

    fn paths_of(names: &[&str]) -> Vec<PathBuf> {
        names.iter().map(PathBuf::from).collect()
    }

    fn set_of(names: &[&str]) -> HashSet<PathBuf> {
        names.iter().map(PathBuf::from).collect()
    }

    /// 收下一批路径；超时就算失败。
    fn recv(receiver: &mpsc::Receiver<Vec<PathBuf>>) -> Vec<PathBuf> {
        receiver
            .recv_timeout(Duration::from_secs(10))
            .expect("应当收到一批变化")
    }

    /// 确认接下来一小段时间里**没有**新的批次。
    fn expect_quiet(receiver: &mpsc::Receiver<Vec<PathBuf>>, why: &str) {
        assert!(
            receiver.recv_timeout(Duration::from_millis(600)).is_err(),
            "{why}"
        );
    }

    /// 造一个把批次送进 channel 的监听集合。
    fn watching() -> (WatchState, mpsc::Receiver<Vec<PathBuf>>) {
        let (sender, receiver) = mpsc::channel();
        let state = WatchState::new(move |paths| {
            let _ = sender.send(paths);
        });
        (state, receiver)
    }

    // ── plan：差集 ───────────────────────────────────────────────────────

    #[test]
    fn plan_registers_the_new_paths_and_stops_the_ones_that_left() {
        let current = set_of(&["/notes/a.md", "/notes/b.md"]);

        let (start, stop) = plan(&current, &paths_of(&["/notes/b.md", "/notes/c.md"]));

        assert_eq!(start, paths_of(&["/notes/c.md"]), "只该新注册 c");
        assert_eq!(stop, paths_of(&["/notes/a.md"]), "只该注销 a");
    }

    #[test]
    fn plan_is_a_no_op_when_nothing_changed() {
        let current = set_of(&["/notes/a.md"]);

        let (start, stop) = plan(&current, &paths_of(&["/notes/a.md"]));

        assert!(start.is_empty(), "同一个集合不该反复注册 —— 那会报两遍");
        assert!(stop.is_empty());
    }

    #[test]
    fn plan_watches_a_path_once_even_when_two_tabs_share_it() {
        let (start, _) = plan(&HashSet::new(), &paths_of(&["/notes/a.md", "/notes/a.md"]));

        assert_eq!(start, paths_of(&["/notes/a.md"]));
    }

    #[test]
    fn plan_from_empty_registers_everything_and_stops_nothing() {
        let (start, stop) = plan(&HashSet::new(), &paths_of(&["/notes/a.md", "/notes/b.md"]));

        assert_eq!(start, paths_of(&["/notes/a.md", "/notes/b.md"]));
        assert!(stop.is_empty());
    }

    #[test]
    fn plan_to_empty_stops_everything_and_registers_nothing() {
        let (start, stop) = plan(&set_of(&["/notes/a.md"]), &[]);

        assert!(start.is_empty());
        assert_eq!(stop, paths_of(&["/notes/a.md"]));
    }

    // ── debouncer：库那一层的去抖确实在 ──────────────────────────────────

    #[test]
    fn a_write_is_reported_with_its_path() {
        let dir = TempDir::new("watch-report");
        let (sender, receiver) = mpsc::channel();
        let mut debouncer = debouncer(TEST_WINDOW, move |paths| {
            let _ = sender.send(paths);
        })
        .unwrap();

        debouncer
            .watcher()
            .watch(dir.path(), RecursiveMode::NonRecursive)
            .unwrap();

        std::fs::write(dir.join("a.md"), "hello").unwrap();

        let reported = recv(&receiver);
        assert!(
            reported.iter().any(|path| path.ends_with("a.md")),
            "报出来的路径里应当有 a.md，实际是 {reported:?}"
        );
    }

    #[test]
    fn a_burst_of_writes_collapses_into_a_single_report() {
        let dir = TempDir::new("watch-burst");
        let (sender, receiver) = mpsc::channel();
        let mut debouncer = debouncer(TEST_WINDOW, move |paths| {
            let _ = sender.send(paths);
        })
        .unwrap();

        debouncer
            .watcher()
            .watch(dir.path(), RecursiveMode::NonRecursive)
            .unwrap();

        // 五次写全部落在去抖窗口之内 —— 这就是"一次保存触发一串事件"的缩影。
        for round in 0..5 {
            std::fs::write(dir.join("a.md"), format!("round {round}")).unwrap();
        }

        recv(&receiver);
        expect_quiet(&receiver, "一串写入应当合并成一批");
    }

    #[test]
    fn unwatching_stops_the_reports() {
        let dir = TempDir::new("watch-unwatch");
        let (sender, receiver) = mpsc::channel();
        let mut debouncer = debouncer(TEST_WINDOW, move |paths| {
            let _ = sender.send(paths);
        })
        .unwrap();

        debouncer
            .watcher()
            .watch(dir.path(), RecursiveMode::NonRecursive)
            .unwrap();

        std::fs::write(dir.join("a.md"), "first").unwrap();
        recv(&receiver);

        debouncer.watcher().unwatch(dir.path()).unwrap();

        std::fs::write(dir.join("a.md"), "second").unwrap();

        expect_quiet(&receiver, "注销之后不该再收到这个目录的变化");
    }

    // ── WatchState：整条路（这才是"接线对不对"的判据）────────────────────

    #[test]
    fn set_paths_makes_a_path_actually_watched() {
        // 这一条是"依赖反转"换来的：早先 `set_paths` 要一个 `AppHandle`，
        // 于是"加进去的路径真的在看着吗"只能靠跑整个应用来验。
        let dir = TempDir::new("watch-state-add");
        let (state, receiver) = watching();

        state.set_paths(&[dir.path().to_path_buf()]).unwrap();
        std::fs::write(dir.join("a.md"), "hello").unwrap();

        assert!(
            recv(&receiver).iter().any(|path| path.ends_with("a.md")),
            "set_paths 加进去的目录必须真的被看着"
        );
    }

    #[test]
    fn set_paths_stops_watching_the_paths_that_left() {
        let dir = TempDir::new("watch-state-drop");
        let (state, receiver) = watching();

        state.set_paths(&[dir.path().to_path_buf()]).unwrap();
        std::fs::write(dir.join("a.md"), "first").unwrap();
        recv(&receiver);

        state.set_paths(&[]).unwrap();
        std::fs::write(dir.join("a.md"), "second").unwrap();

        expect_quiet(&receiver, "移出集合的路径不该再报");
    }

    #[test]
    fn set_paths_is_idempotent_for_the_same_set() {
        // 同一份集合传两次不该产生第二批事件：`plan` 返回两个空 vec，
        // 于是既没有重复注册、也没有误注销。
        let dir = TempDir::new("watch-state-idempotent");
        let (state, receiver) = watching();
        let paths = vec![dir.path().to_path_buf()];

        state.set_paths(&paths).unwrap();
        state.set_paths(&paths).unwrap();

        std::fs::write(dir.join("a.md"), "hello").unwrap();

        recv(&receiver);
        expect_quiet(&receiver, "重复同步不该让同一次变化报两遍");
    }

    #[test]
    fn set_paths_survives_a_path_that_cannot_be_watched() {
        // 一个不存在的路径注册不上 —— 那不该让整次同步失败，
        // 否则一个刚被删掉的标签会连累其它标签的监听。
        let dir = TempDir::new("watch-state-missing");
        let (state, receiver) = watching();

        state
            .set_paths(&[
                dir.path().join("never-existed.md"),
                dir.path().to_path_buf(),
            ])
            .expect("有路径注册不上时不该整体报错");

        std::fs::write(dir.join("a.md"), "hello").unwrap();

        assert!(
            recv(&receiver).iter().any(|path| path.ends_with("a.md")),
            "另一个路径仍然要在看着"
        );
    }

    #[test]
    fn set_paths_uses_the_production_debounce_window() {
        // 这条**刻意**走 `set_paths`（于是用的是产品的 [`DEBOUNCE_MS`]），
        // 而不是 `debouncer(TEST_WINDOW, …)` —— 它钉的是"生产路径上的窗口确实在生效"。
        //
        // 少了它，把 `DEBOUNCE_MS` 改成 0 不会有任何用例变红：上面那几条
        // `debouncer` 用例都自己传了短窗口，而 `set_paths` 的其它用例只写一次文件。
        let dir = TempDir::new("watch-state-debounce");
        let (state, receiver) = watching();

        state.set_paths(&[dir.path().to_path_buf()]).unwrap();

        let started = std::time::Instant::now();
        for round in 0..5 {
            std::fs::write(dir.join("a.md"), format!("round {round}")).unwrap();
        }
        let elapsed = started.elapsed();
        let window = Duration::from_millis(DEBOUNCE_MS);

        // ⚠️ 这是一条**前提断言**，不是产品断言。这条用例要验的是"落在同一个去抖
        // 窗口里的多次写会被合并成一批"；如果连写五次本身就跨出了窗口，那么"报了
        // 两批"完全正常 —— 而去抖到底有没有生效**根本没被测到**。
        //
        // 加它是因为它真的红过一次（2026-09-20，T11c 收口时跑全量测试，机器被
        // cargo 的并行测试占满）：当时的失败信息是下面那句"生产窗口下连写五次也该
        // 只报一批"，看不出是产品坏了还是测试跑在慢机器上。**前提不成立时要说清
        // 前提**，否则下一次还是要去猜。
        assert!(
            elapsed * 2 < window,
            "连写五次花了 {elapsed:?}，已经追平去抖窗口 {window:?} —— 这条用例的前提\
             （五次写落在同一个窗口里）不成立。不是产品坏了：等机器空下来再跑一次。"
        );

        recv(&receiver);
        expect_quiet(&receiver, "生产窗口下连写五次也该只报一批");
    }
}
