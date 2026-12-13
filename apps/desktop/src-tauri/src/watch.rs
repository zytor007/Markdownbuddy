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
//! # 网盘同步目录（T12e）
//!
//! OneDrive / 坚果云这类同步目录上的监听行为与本地盘不同（`docs/02` 的 W13）：
//! 内容可能由云端在不确定的时刻灌进来，`ReadDirectoryChangesW` 在这类目录上
//! 漏事件是已知行为。于是命中的路径**完全不注册 watcher**，改走定时轮询。
//!
//! 决策（"这条路径算不算同步目录"）不在这一层 —— 它在 [`crate::sync`]，
//! 那边是纯函数、有整套边界用例。这里只负责**接线**：把路径分成两堆，
//! 一堆交给 debouncer，一堆交给 [`Poller`]。
//!
//! ⚠️ 两条通道**互斥**，不是"watcher 兜底 + 轮询"。理由见 `sync.rs` 头注：
//! 两条路各发现一次变更 ⇒ 同一个事实报两遍。

use std::collections::hash_map::Entry as MapEntry;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, UNIX_EPOCH};

use notify::event::{AccessKind, AccessMode};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use notify_debouncer_mini::{
    DebounceEventResult, DebouncedEvent, DebouncedEventKind, Debouncer, new_debouncer_opt,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter as _};

use crate::error::IpcError;
use crate::sync::{self, SyncConfig};

/// 去抖窗口，毫秒。
///
/// 250ms 来自 `docs/02` 的 W13。太短会把一次保存拆成两三条，
/// 太长则让"文件刚被 AI 改完"的提示显得迟钝。
pub const DEBOUNCE_MS: u64 = 250;

/// 轮询周期，毫秒（T12e）。
///
/// 3 秒是"用户能接受的最坏感知延迟"与"不该把网盘目录 stat 出火花"之间的取舍：
/// 同步客户端本身的往返通常就是秒级，轮询比它快没有意义；而每个周期要对
/// 每个降级路径做一次 `stat`，路径数上限是标签数上限（12）。
///
/// ⚠️ 它必须**远大于** [`DEBOUNCE_MS`]：轮询比去抖还密的话，它就只是一个
/// 更贵、更不准的 watcher。这条关系有用例钉着。
pub const POLL_INTERVAL_MS: u64 = 3_000;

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

// A file watch can follow the old inode after an atomic save. Watch each
// containing directory once, then map only subscribed names back to tab paths.
#[derive(Default)]
struct WatchTargets {
    files: HashMap<PathBuf, Vec<PathBuf>>,
    directories: HashSet<PathBuf>,
}

impl WatchTargets {
    fn for_paths(paths: &[PathBuf]) -> Self {
        let mut targets = Self::default();
        for path in paths {
            if path.is_dir() {
                targets
                    .directories
                    .insert(path.canonicalize().unwrap_or_else(|_| path.clone()));
                continue;
            }
            let Some((parent, name)) = path.parent().zip(path.file_name()) else {
                continue;
            };
            let entry = parent
                .canonicalize()
                .unwrap_or_else(|_| parent.to_owned())
                .join(name);
            // A symlink may change either by replacement or by writing its target.
            if let Ok(resolved) = path.canonicalize()
                && resolved != entry
            {
                targets
                    .files
                    .entry(resolved)
                    .or_default()
                    .push(path.clone());
            }
            targets.files.entry(entry).or_default().push(path.clone());
        }
        targets
    }

    fn roots(&self) -> Vec<PathBuf> {
        self.directories
            .iter()
            .cloned()
            .chain(
                self.files
                    .keys()
                    .filter_map(|path| path.parent().map(Path::to_owned)),
            )
            .collect()
    }

    fn matching(&self, paths: Vec<PathBuf>) -> Vec<PathBuf> {
        let mut changed = HashSet::new();
        for path in paths {
            if let Some(names) = self.files.get(&path) {
                changed.extend(names.iter().cloned());
            }
            if path
                .parent()
                .is_some_and(|parent| self.directories.contains(parent))
            {
                changed.insert(path);
            }
        }
        changed.into_iter().collect()
    }
}

struct Inner {
    targets: Arc<Mutex<WatchTargets>>,
    /// 还没建 debouncer 时留着它。建好之后 `take()` 掉（闭包已经交给后台线程了）。
    ///
    /// 留着这一步是为了**不把"建不起来"变成启动失败**：平台后端资源耗尽这类事
    /// 不该让应用打不开，而它真正显形的时刻是用户打开文件的时候。
    on_change: Option<Box<dyn FnMut(Vec<PathBuf>) + Send>>,
    /// 还没建 poller 时留着它。与 `on_change` 是**同一个**广播动作的两个句柄。
    on_poll: Option<Box<dyn FnMut(Vec<PathBuf>) + Send>>,
    debouncer: Option<Debouncer<ChangeWatcher>>,
    /// 降级那一半的通道（T12e）。与 `debouncer` 同生共死。
    poller: Option<Poller>,
    /// 当前**已经**注册过 watcher 的路径。与 `debouncer` 同生共死。
    ///
    /// ⚠️ 它**只装走 watcher 的那一堆**。降级路径不进这里 —— 否则
    /// `plan()` 会在下一次同步时对它们算出"该注销"，而它们本来就没注册过。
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
        // 两条通道（去抖监听与轮询）要**同一个**广播动作，而一个 `FnMut`
        // 不能被两处同时拥有 ⇒ 包一层 `Arc<Mutex<_>>`，各拿一个句柄。
        //
        // 这层锁也顺手定义了"两条通道同时要报"时的先后。它们本来就不该同时报
        // （路径集合互斥，见 `split`），所以这里不需要更强的保证。
        let shared = Arc::new(Mutex::new(on_change));
        let targets = Arc::new(Mutex::new(WatchTargets::default()));
        let active = Arc::clone(&targets);
        let mut notify = shared_caller(Arc::clone(&shared));

        Self {
            inner: Mutex::new(Inner {
                targets,
                on_change: Some(Box::new(move |events| {
                    // A pending batch may outlive an unwatch or a switch to polling.
                    let paths = active
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .matching(events);
                    if !paths.is_empty() {
                        notify(paths);
                    }
                })),
                on_poll: Some(Box::new(shared_caller(shared))),
                debouncer: None,
                poller: None,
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
    pub fn set_paths(
        &self,
        paths: &[PathBuf],
        config: &SyncConfig,
    ) -> Result<sync::WatchPlanWire, IpcError> {
        // 拆分是**纯函数**（`crate::sync::plan_watch`），发生在拿锁之前 ——
        // 于是"这条路径该走哪条通道"这件事的判据全在那边，这里只管接线。
        // ⚠️ **不要**在这一层再写一份差不多的分类：两份口径迟早会分叉。
        let plan = sync::plan_watch(paths, config);
        let targets = WatchTargets::for_paths(&plan.watched);
        let roots = targets.roots();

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

        if inner.poller.is_none() {
            let on_poll = inner.on_poll.take().ok_or_else(|| {
                IpcError::new(
                    "watch_unavailable",
                    "the poller could not be created earlier in this session",
                )
            })?;
            inner.poller = Some(Poller::new(
                Duration::from_millis(POLL_INTERVAL_MS),
                on_poll,
            ));
        }

        let (start, stop) = plan_diff(&inner.watched, &roots);
        *inner
            .targets
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = targets;
        let mut registered: HashSet<_> = roots.into_iter().collect();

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
                    registered.remove(path);
                    // ⚠️ **刻意不整体失败**：一个文件监听不上（多半是刚被删掉或挪走）
                    // 不该让其它标签的监听一起失效。真正要紧的那件事 ——
                    // "这个文件现在读不到了" —— 会在前端下一次读盘时变成一条
                    // 错误横幅，那才是用户需要看到的信号。
                    eprintln!("无法监听 {}：{error}", path.display());
                }
            }
        }

        inner.watched = registered;

        if let Some(poller) = inner.poller.as_ref() {
            poller.set_paths(plan.polled.clone());
        }

        // 给前端的是**线上形状**：`serde` 对非 UTF-8 的 `PathBuf` 会报错，
        // 而一次 `watch_set` 失败会连累整批监听同步（理由详见 `sync::WatchPlan::wire`）。
        Ok(plan.wire())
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

// AnyContinuous is an intermediate notification. The library keeps the path
// pending and emits Any once the last write has settled.
fn settled_paths(events: Vec<DebouncedEvent>) -> Vec<PathBuf> {
    events
        .into_iter()
        .filter(|event| event.kind == DebouncedEventKind::Any)
        .map(|event| event.path)
        .collect()
}

// Linux inotify reports OPEN even for the app's own read after a change.
// Filter it before debouncer-mini loses the event kind, otherwise every
// refresh opens the file and schedules another full refresh 250 ms later.
struct ChangeWatcher(RecommendedWatcher);

fn is_read_access(kind: EventKind) -> bool {
    matches!(
        kind,
        EventKind::Access(
            AccessKind::Open(_) | AccessKind::Read | AccessKind::Close(AccessMode::Read)
        )
    )
}

impl Watcher for ChangeWatcher {
    fn new<F: notify::EventHandler>(
        mut handler: F,
        config: notify::Config,
    ) -> notify::Result<Self> {
        RecommendedWatcher::new(
            move |event: notify::Result<notify::Event>| {
                if event
                    .as_ref()
                    .is_ok_and(|e| is_read_access(e.kind) && !e.need_rescan())
                {
                    return;
                }
                handler.handle_event(event);
            },
            config,
        )
        .map(Self)
    }

    fn watch(&mut self, path: &Path, mode: RecursiveMode) -> notify::Result<()> {
        self.0.watch(path, mode)
    }

    fn unwatch(&mut self, path: &Path) -> notify::Result<()> {
        self.0.unwatch(path)
    }

    fn kind() -> notify::WatcherKind {
        RecommendedWatcher::kind()
    }
}

/// 造一个去抖监听器，把每批变化交给 `on_change`。
///
/// 窗口做成参数是为了让测试能用短窗口（用例不该为了等去抖而慢下来）。
///
/// # 错误
///
/// 平台后端建不起来时返回 `watch_unavailable`。
fn debouncer<F>(window: Duration, mut on_change: F) -> Result<Debouncer<ChangeWatcher>, IpcError>
where
    F: FnMut(Vec<PathBuf>) + Send + 'static,
{
    let config = notify_debouncer_mini::Config::default().with_timeout(window);
    new_debouncer_opt(config, move |result: DebounceEventResult| {
        // 监听错误在这一层**没有可做的补救**：文件没了、权限没了、后端抽风。
        // 前端下一次读盘会撞上同一个问题并在那里变成一条真正的错误横幅，
        // 所以这里只丢给 stderr，不编一个"监听出错"的状态出来 ——
        // 那会是一条没有动作、也没有文案归宿的横幅。
        let Ok(events) = result else {
            return;
        };

        let paths = settled_paths(events);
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
fn plan_diff(current: &HashSet<PathBuf>, next: &[PathBuf]) -> (Vec<PathBuf>, Vec<PathBuf>) {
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

/// 把同一个广播动作包成一个可被两处持有的 `'static` 闭包。
fn shared_caller<F>(shared: Arc<Mutex<F>>) -> impl FnMut(Vec<PathBuf>) + Send + 'static
where
    F: FnMut(Vec<PathBuf>) + Send + 'static,
{
    move |paths| {
        // 锁中毒说明别处 panic 过。**不吞掉这次广播**：`into_inner` 拿到的
        // 闭包仍然可用（它没有"坏到不能用"的中间态），而丢掉一次广播
        // 恰好就是本批要防的那种"静默漏报"。
        match shared.lock() {
            Ok(mut call) => call(paths),
            Err(poisoned) => poisoned.into_inner()(paths),
        }
    }
}

// ── 轮询通道（T12e） ────────────────────────────────────────────────────

/// 一份"文件变了吗"的指纹。
///
/// 只有长度与修改时间 —— 不读内容。理由和本模块头注那条一样：这里一个字节
/// 都不该读，内容永远由 `md-fs` 打开。长度 + mtime 足以发现"文件被换过了"，
/// 而**读半个文件**的风险正好由 [`poll_step`] 的"等稳定"消掉。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Fingerprint {
    /// 字节数。
    pub len: u64,
    /// 修改时间的 Unix 毫秒。
    pub modified_ms: u64,
}

/// 一条路径在轮询账本里的状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct PollEntry {
    /// 上一次看到的指纹。
    seen: Fingerprint,
    /// 这个指纹**结算**过了吗。
    ///
    /// 两种情形都算结算：
    ///
    /// * 它是我们开始看这个文件时的**基线** —— 用户刚打开一个标签，
    ///   那不是一次变更（少了这一档，每开一个标签都会立刻弹一条
    ///   "文件被别的程序改过了"）
    /// * 它是上一次**已经报出去**的变更
    ///
    /// 只有"变了、但还没结算"的那一档，才会在下一个周期报出去 ——
    /// 那就是"等稳定"，也是"轮询读到半个文件"的挡板。
    settled: bool,
}

/// 轮询的一步：对一遍账本，返回**已经稳定下来**的变更路径。
///
/// 抽成纯函数（读指纹由调用方注入）是为了能裸测三种时序：首次见到、
/// 还在变、稳定了。用真的文件与时序去测这三档，用例会变成一场和调度器的赌博。
fn poll_step<R>(
    ledger: &mut HashMap<PathBuf, PollEntry>,
    paths: &[PathBuf],
    mut read: R,
) -> Vec<PathBuf>
where
    R: FnMut(&Path) -> Option<Fingerprint>,
{
    // 不再轮询的路径要把账本一起清掉：留着它，下次再打开同一个文件时
    // "上一次的指纹"会让第一步就被判成变更 —— 而那一步本该只记账。
    ledger.retain(|path, _| paths.contains(path));

    let mut changed = Vec::new();

    for path in paths {
        let Some(fingerprint) = read(path) else {
            // 读不到（文件没了、或云端正在换占位符）⇒ 清掉记录。
            // 清掉而不是"记成一个空值"：它下次出现时应当按**首次**处理，
            // 而不是报一次"它变成了空文件"。
            ledger.remove(path);
            continue;
        };

        match ledger.entry(path.clone()) {
            MapEntry::Vacant(slot) => {
                // ⚠️ 第一次见到**只记账、不报变更**。否则每打开一个标签
                // 都会立刻弹一条"文件被别的程序改过了"。
                slot.insert(PollEntry {
                    seen: fingerprint,
                    settled: true,
                });
            }
            MapEntry::Occupied(mut slot) => {
                let entry = slot.get_mut();
                if entry.seen == fingerprint {
                    // 账本没变：要么是我们刚记下的基线，要么是同一个变更已经报过。
                    // 两种都不该再报。
                    if !entry.settled {
                        entry.settled = true;
                        changed.push(path.clone());
                    }
                } else {
                    // 还在变 —— 先记账、标成未结算，等下个周期再看。
                    entry.seen = fingerprint;
                    entry.settled = false;
                }
            }
        }
    }

    changed
}

/// 读一份指纹。读不动（不存在 / 不是普通文件）⇒ `None`。
fn fingerprint(path: &Path) -> Option<Fingerprint> {
    let metadata = std::fs::metadata(path).ok()?;
    if !metadata.is_file() {
        return None;
    }

    let modified_ms = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .and_then(|elapsed| u64::try_from(elapsed.as_millis()).ok())
        .unwrap_or_default();

    Some(Fingerprint {
        len: metadata.len(),
        modified_ms,
    })
}

/// 轮询通道共享给后台线程的那一块。
struct PollShared {
    /// 后台线程是否还该活着。`stop()` 置假。
    alive: AtomicBool,
    /// 当前要轮询的路径。`set_paths` 整体替换。
    paths: Mutex<Vec<PathBuf>>,
}

/// 降级路径的轮询器：一条后台线程，按固定周期 `stat` 一批路径。
///
/// 它报出去的**只有路径**，与 debouncer 完全同款 —— "变成了什么"由前端
/// 读一遍盘拿。两条通道因此在前端汇成同一条路（`App.tsx` → `refreshExternal`），
/// 于是"降级"对上层是**透明**的，只有状态栏那一条提示是新的。
pub struct Poller {
    shared: Arc<PollShared>,
    handle: Option<JoinHandle<()>>,
}

impl std::fmt::Debug for Poller {
    /// 只报"现在轮询哪些路径"。线程句柄打不出有意义的东西。
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let paths = self.shared.paths.lock().map(|paths| paths.clone());
        match paths {
            Ok(paths) => formatter
                .debug_struct("Poller")
                .field("paths", &paths)
                .finish(),
            Err(_) => formatter.debug_struct("Poller").finish_non_exhaustive(),
        }
    }
}

impl Poller {
    /// 起一条轮询线程。`interval` 是周期 —— 做成参数是为了让用例用短周期
    /// （真实用例不该为了等一个周期而慢下来，理由同 [`debouncer`] 的窗口）。
    pub fn new<F>(interval: Duration, mut on_change: F) -> Self
    where
        F: FnMut(Vec<PathBuf>) + Send + 'static,
    {
        let shared = Arc::new(PollShared {
            alive: AtomicBool::new(true),
            paths: Mutex::new(Vec::new()),
        });
        let worker = Arc::clone(&shared);

        let handle = std::thread::spawn(move || {
            let mut ledger: HashMap<PathBuf, PollEntry> = HashMap::new();

            loop {
                if !sleep_while_alive(&worker, interval) {
                    return;
                }

                let paths = match worker.paths.lock() {
                    Ok(current) => current.clone(),
                    // 锁中毒说明别处 panic 过。**不退出**：退出等于静默关掉轮询，
                    // 而那正是本批要防的那件事。这个锁保护的是一个 `Vec<PathBuf>`，
                    // 没有"坏到不能用"的中间态，`into_inner` 拿到的就是真值。
                    Err(poisoned) => poisoned.into_inner().clone(),
                };

                let changed = poll_step(&mut ledger, &paths, fingerprint);
                if !changed.is_empty() {
                    on_change(changed);
                }
            }
        });

        Self {
            shared,
            handle: Some(handle),
        }
    }

    /// 整体替换要轮询的路径（全量语义，与 [`WatchState::set_paths`] 同款）。
    pub fn set_paths(&self, paths: Vec<PathBuf>) {
        match self.shared.paths.lock() {
            Ok(mut current) => *current = paths,
            Err(poisoned) => *poisoned.into_inner() = paths,
        }
    }

    /// 停掉后台线程并等它退出。
    pub fn stop(&mut self) {
        self.shared.alive.store(false, Ordering::Relaxed);
        if let Some(handle) = self.handle.take() {
            // 线程已经死了也返回 `Err`，那不是需要处理的事。
            let _ = handle.join();
        }
    }
}

impl Drop for Poller {
    /// `WatchState` 被丢掉时线程一起收掉。
    ///
    /// 产品里 `WatchState` 活在托管状态上、跟着进程走，这条几乎不会执行；
    /// 但用例里每个 `WatchState` 都会走到这里 —— 少了它，一次 `cargo test`
    /// 会留下一堆还在 `stat` 临时目录的后台线程。
    fn drop(&mut self) {
        self.stop();
    }
}

/// 睡 `total`，但每 20ms 醒一次看"该不该退出"。
///
/// 直接 `thread::sleep(total)` 会让 [`Poller::stop`] 的 `join` 卡满一整个周期
/// （产品里是 3 秒）—— 退出应用时那 3 秒是白等的。
fn sleep_while_alive(shared: &PollShared, total: Duration) -> bool {
    const SLICE: Duration = Duration::from_millis(20);
    let deadline = Instant::now() + total;

    loop {
        if !shared.alive.load(Ordering::Relaxed) {
            return false;
        }

        let now = Instant::now();
        if now >= deadline {
            return true;
        }

        std::thread::sleep(SLICE.min(deadline - now));
    }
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

    /// 测试里用的轮询周期。比产品的 3 秒短得多 —— 理由同 [`TEST_WINDOW`]。
    /// 用例要等**两个**周期（第一个记账、第二个才报），所以别调得太长。
    const TEST_POLL: Duration = Duration::from_millis(60);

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
        if let Ok(paths) = receiver.recv_timeout(Duration::from_millis(600)) {
            panic!("{why}: {paths:?}");
        }
    }

    /// 反复改一个文件，直到轮询把它报出来。
    ///
    /// ⚠️ **不**用"睡固定时长再改一次"那种写法：那会把用例的正确性押在
    /// "第一拍什么时候来"这个调度事实上 —— 实测第一拍真的会迟到（那次改动
    /// 于是成了基线，报告永远等不到）。轮询的正确语义是"**看的过程中**变了
    /// 就报"，所以用例该做的是持续制造变更，直到某一次落在看的过程里。
    fn write_until_reported(
        file: &Path,
        receiver: &mpsc::Receiver<Vec<PathBuf>>,
        marker: &str,
    ) -> Vec<PathBuf> {
        for round in 0..60 {
            std::fs::write(file, format!("{marker} {round}")).unwrap();
            if let Ok(paths) = receiver.recv_timeout(TEST_POLL * 4) {
                return paths;
            }
        }
        panic!("轮询在 60 轮里一次都没报出 {marker}");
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

        let (start, stop) = plan_diff(&current, &paths_of(&["/notes/b.md", "/notes/c.md"]));

        assert_eq!(start, paths_of(&["/notes/c.md"]), "只该新注册 c");
        assert_eq!(stop, paths_of(&["/notes/a.md"]), "只该注销 a");
    }

    #[test]
    fn plan_is_a_no_op_when_nothing_changed() {
        let current = set_of(&["/notes/a.md"]);

        let (start, stop) = plan_diff(&current, &paths_of(&["/notes/a.md"]));

        assert!(start.is_empty(), "同一个集合不该反复注册 —— 那会报两遍");
        assert!(stop.is_empty());
    }

    #[test]
    fn plan_watches_a_path_once_even_when_two_tabs_share_it() {
        let (start, _) = plan_diff(&HashSet::new(), &paths_of(&["/notes/a.md", "/notes/a.md"]));

        assert_eq!(start, paths_of(&["/notes/a.md"]));
    }

    #[test]
    fn plan_from_empty_registers_everything_and_stops_nothing() {
        let (start, stop) = plan_diff(&HashSet::new(), &paths_of(&["/notes/a.md", "/notes/b.md"]));

        assert_eq!(start, paths_of(&["/notes/a.md", "/notes/b.md"]));
        assert!(stop.is_empty());
    }

    #[test]
    fn plan_to_empty_stops_everything_and_registers_nothing() {
        let (start, stop) = plan_diff(&set_of(&["/notes/a.md"]), &[]);

        assert!(start.is_empty());
        assert_eq!(stop, paths_of(&["/notes/a.md"]));
    }

    // ── debouncer：库那一层的去抖确实在 ──────────────────────────────────

    #[test]
    fn opening_a_document_is_not_a_change_but_finishing_a_write_is() {
        for access in [
            AccessKind::Open(AccessMode::Any),
            AccessKind::Read,
            AccessKind::Close(AccessMode::Read),
        ] {
            assert!(is_read_access(EventKind::Access(access)));
        }
        assert!(!is_read_access(EventKind::Access(AccessKind::Close(
            AccessMode::Write
        ))));
        assert!(!is_read_access(EventKind::Modify(
            notify::event::ModifyKind::Any
        )));
    }

    #[test]
    fn reading_after_a_change_does_not_trigger_another_refresh() {
        let dir = TempDir::new("watch-readback");
        let file = dir.join("document.md");
        std::fs::write(&file, "initial").unwrap();
        let (sender, receiver) = mpsc::channel();
        let mut listener = debouncer(TEST_WINDOW, move |paths| {
            let _ = sender.send(paths);
        })
        .unwrap();
        listener
            .watcher()
            .watch(dir.path(), RecursiveMode::NonRecursive)
            .unwrap();
        std::fs::write(&file, "changed").unwrap();
        assert!(
            recv(&receiver)
                .iter()
                .any(|path| path.ends_with("document.md"))
        );
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "changed");
        expect_quiet(
            &receiver,
            "reading a change must not schedule another change",
        );
        std::fs::write(&file, "changed again").unwrap();
        assert!(
            recv(&receiver)
                .iter()
                .any(|path| path.ends_with("document.md"))
        );
    }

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
        // Isolate writes from creation events in the raw debouncer test.
        let file = dir.join("a.md");
        std::fs::write(&file, "initial").unwrap();
        let (sender, receiver) = mpsc::channel();
        let mut debouncer = debouncer(TEST_WINDOW, move |paths| {
            let _ = sender.send(paths);
        })
        .unwrap();

        debouncer
            .watcher()
            .watch(&file, RecursiveMode::NonRecursive)
            .unwrap();

        // 五次写全部落在去抖窗口之内 —— 这就是"一次保存触发一串事件"的缩影。
        for round in 0..5 {
            std::fs::write(&file, format!("round {round}")).unwrap();
        }

        let paths = recv(&receiver);
        assert_eq!(paths.len(), 1);
        assert_eq!(
            paths.first().unwrap().canonicalize().unwrap(),
            file.canonicalize().unwrap()
        );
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
    fn only_settled_changes_trigger_disk_reads() {
        let pending = DebouncedEvent::new("a.md".into(), DebouncedEventKind::AnyContinuous);
        let final_event = DebouncedEvent::new("b.md".into(), DebouncedEventKind::Any);
        assert!(settled_paths(vec![pending.clone()]).is_empty());
        assert_eq!(
            settled_paths(vec![pending, final_event]),
            paths_of(&["b.md"])
        );
    }

    #[test]
    fn atomic_replacements_keep_reporting_only_open_documents() {
        let dir = TempDir::new("watch-rename");
        let active = dir.join("active.md");
        let removed = dir.join("closed.md");
        std::fs::write(&active, "initial").unwrap();
        let (state, receiver) = watching();
        let config = SyncConfig::default();
        state
            .set_paths(&[active.clone(), removed.clone()], &config)
            .unwrap();
        std::fs::write(&removed, "pending").unwrap();
        state
            .set_paths(std::slice::from_ref(&active), &config)
            .unwrap();
        for revision in ["one", "two"] {
            std::fs::write(&removed, "unrelated").unwrap();
            let temp = dir.join("save.tmp");
            std::fs::write(&temp, revision).unwrap();
            std::fs::rename(temp, &active).unwrap();
            assert_eq!(recv(&receiver), vec![active.clone()]);
            expect_quiet(&receiver, "only the open document should be reported once");
        }
    }

    #[test]
    fn set_paths_makes_a_path_actually_watched() {
        // 这一条是"依赖反转"换来的：早先 `set_paths` 要一个 `AppHandle`，
        // 于是"加进去的路径真的在看着吗"只能靠跑整个应用来验。
        let dir = TempDir::new("watch-state-add");
        let (state, receiver) = watching();

        state
            .set_paths(&[dir.path().to_path_buf()], &SyncConfig::default())
            .unwrap();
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

        state
            .set_paths(&[dir.path().to_path_buf()], &SyncConfig::default())
            .unwrap();
        std::fs::write(dir.join("a.md"), "first").unwrap();
        recv(&receiver);

        state.set_paths(&[], &SyncConfig::default()).unwrap();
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

        state.set_paths(&paths, &SyncConfig::default()).unwrap();
        state.set_paths(&paths, &SyncConfig::default()).unwrap();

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
            .set_paths(
                &[
                    dir.path().join("never-existed.md"),
                    dir.path().to_path_buf(),
                ],
                &SyncConfig::default(),
            )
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

        state
            .set_paths(&[dir.path().to_path_buf()], &SyncConfig::default())
            .unwrap();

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

    // ── poll_step：三种时序（纯函数，注入指纹） ──────────────────────────

    /// 造一个"按剧本回答指纹"的读函数。
    ///
    /// 用剧本而不是真文件，是因为这三档（基线 / 还在变 / 稳定了）说的是
    /// **时序**，用真文件去测就变成一场和调度器的赌博。
    fn scripted(answers: Vec<Option<Fingerprint>>) -> impl FnMut(&Path) -> Option<Fingerprint> {
        let mut remaining = answers.into_iter();
        move |_path| remaining.next().unwrap_or(None)
    }

    /// 剧本里的一格：长度与"修改时间"都用同一个数，用例里读起来更短。
    ///
    /// 返回 `Option` 是**刻意**的（clippy 会说这个包装多余）：它与
    /// [`poll_step`] 要的读函数同型，于是同一个剧本能同时表达"读得到"与
    /// "读不到"两种格子。
    #[allow(clippy::unnecessary_wraps)]
    fn print(len: u64) -> Option<Fingerprint> {
        Some(Fingerprint {
            len,
            modified_ms: len,
        })
    }

    #[test]
    fn poll_step_records_the_first_sighting_as_the_baseline() {
        // ⚠️ 本模块最要紧的一条：**第一次见到不算变更**，它是基线。
        // 少了它，每打开一个标签都会立刻弹一条"文件被别的程序改过了"。
        let mut ledger = HashMap::new();
        let paths = paths_of(&["/a.md"]);

        let changed = poll_step(&mut ledger, &paths, scripted(vec![print(10)]));

        assert!(changed.is_empty(), "首次见到不该报变更");
        assert_eq!(ledger.len(), 1, "但要记账");
        assert_eq!(
            ledger.get(Path::new("/a.md")).map(|entry| entry.settled),
            Some(true)
        );
    }

    #[test]
    fn poll_step_never_reports_an_untouched_file() {
        // 基线立好之后，指纹一直不动就**永远**不报。少了这条，一个把
        // "稳定"实现成"下一个周期还没变就报"的版本会让每条路径在打开两拍
        // 之后各报一次 —— 而那正是"一惊一乍"。
        let mut ledger = HashMap::new();
        let paths = paths_of(&["/a.md"]);

        for _ in 0..5 {
            let changed = poll_step(&mut ledger, &paths, scripted(vec![print(10)]));
            assert!(changed.is_empty(), "文件没动过就该一直安静");
        }
    }

    #[test]
    fn poll_step_waits_for_a_fingerprint_that_stops_moving() {
        // 同步客户端正在灌内容时，每个周期看到的指纹都不一样 ⇒ 一个都不报。
        // 这条挡的就是"轮询读到半个文件"。
        let mut ledger = HashMap::new();
        let paths = paths_of(&["/a.md"]);

        // 第一拍立基线，之后每一拍看到的都是**新**指纹 ⇒ 一个都不报。
        let baseline = poll_step(&mut ledger, &paths, scripted(vec![print(10)]));
        let second = poll_step(&mut ledger, &paths, scripted(vec![print(20)]));
        let third = poll_step(&mut ledger, &paths, scripted(vec![print(30)]));
        let fourth = poll_step(&mut ledger, &paths, scripted(vec![print(40)]));

        assert!(baseline.is_empty() && second.is_empty() && third.is_empty() && fourth.is_empty());
    }

    #[test]
    fn poll_step_reports_once_the_new_fingerprint_settles() {
        let mut ledger = HashMap::new();
        let paths = paths_of(&["/a.md"]);

        // 立基线 → 变了（未结算）→ 还是同一个新指纹（结算，报）。
        poll_step(&mut ledger, &paths, scripted(vec![print(10)]));
        let moved = poll_step(&mut ledger, &paths, scripted(vec![print(20)]));
        let settled = poll_step(&mut ledger, &paths, scripted(vec![print(20)]));

        assert!(moved.is_empty(), "刚变的那一周期还不该报");
        assert_eq!(settled, paths);
    }

    #[test]
    fn poll_step_does_not_report_the_same_fingerprint_twice() {
        let mut ledger = HashMap::new();
        let paths = paths_of(&["/a.md"]);

        poll_step(&mut ledger, &paths, scripted(vec![print(10)]));
        poll_step(&mut ledger, &paths, scripted(vec![print(20)]));
        poll_step(&mut ledger, &paths, scripted(vec![print(20)]));
        let again = poll_step(&mut ledger, &paths, scripted(vec![print(20)]));

        assert!(again.is_empty(), "同一个指纹只该报一次");
    }

    #[test]
    fn poll_step_reports_a_second_change_after_the_first_was_reported() {
        // 报过之后又变了：仍要走"变了 → 稳定 → 报"三步。
        // 少了这条，一个"报过之后就再也不报"的实现也能让上面几条绿。
        let mut ledger = HashMap::new();
        let paths = paths_of(&["/a.md"]);

        poll_step(&mut ledger, &paths, scripted(vec![print(10)]));
        poll_step(&mut ledger, &paths, scripted(vec![print(20)]));
        assert_eq!(
            poll_step(&mut ledger, &paths, scripted(vec![print(20)])),
            paths
        );

        let moved = poll_step(&mut ledger, &paths, scripted(vec![print(30)]));
        let settled = poll_step(&mut ledger, &paths, scripted(vec![print(30)]));

        assert!(moved.is_empty(), "第二次刚变的那一周期还不该报");
        assert_eq!(settled, paths);
    }

    #[test]
    fn poll_step_forgets_a_path_it_cannot_read() {
        // 读不到 ⇒ 清掉记录。留着它会让文件再出现时报一次"变成了空"。
        let mut ledger = HashMap::new();
        let paths = paths_of(&["/a.md"]);

        poll_step(&mut ledger, &paths, scripted(vec![print(10)]));
        poll_step(&mut ledger, &paths, scripted(vec![None]));

        assert!(ledger.is_empty(), "读不到的路径要从账本里清掉");
    }

    #[test]
    fn poll_step_treats_a_path_that_came_back_as_a_first_sighting() {
        let mut ledger = HashMap::new();
        let paths = paths_of(&["/a.md"]);

        poll_step(&mut ledger, &paths, scripted(vec![print(10)]));
        poll_step(&mut ledger, &paths, scripted(vec![None]));
        let came_back = poll_step(&mut ledger, &paths, scripted(vec![print(10)]));

        assert!(came_back.is_empty(), "重新出现的路径该按首次处理");
    }

    #[test]
    fn poll_step_drops_the_ledger_entry_of_a_path_that_left_the_list() {
        // 不再轮询的路径要把账本一起清掉：留着它，下次再打开同一个文件时
        // "上一次的指纹"会让第一步就被判成变更。
        let mut ledger = HashMap::new();
        poll_step(
            &mut ledger,
            &paths_of(&["/a.md"]),
            scripted(vec![print(10)]),
        );

        poll_step(&mut ledger, &[], scripted(vec![]));
        assert!(ledger.is_empty());

        let reopened = poll_step(
            &mut ledger,
            &paths_of(&["/a.md"]),
            scripted(vec![print(10)]),
        );
        assert!(reopened.is_empty(), "重新打开该按首次处理");
    }

    #[test]
    fn poll_step_keeps_the_paths_apart() {
        // 两条路径的指纹各自记账，不能串味 —— 少了这条，一个把这批指纹
        // 混成一个的实现也能让单路径的用例全绿。
        let mut ledger = HashMap::new();
        let paths = paths_of(&["/a.md", "/b.md"]);
        // 剧本按**路径**分，不按读取次数分 —— 一次 `poll_step` 会为每条路径
        // 各读一次，按次数写的剧本会让两条路径读到对方的值，那正好把
        // "串味"这件事测反了。
        //
        // a 一直不动（它的基线之后没有变更），b 从第二拍起变成 20。
        let per_round = paths.len();
        let mut round = 0_usize;
        let mut read = move |path: &Path| {
            let current = round / per_round;
            round += 1;
            if path.ends_with("b.md") && current > 0 {
                print(20)
            } else {
                print(10)
            }
        };

        // 第一拍：两条都立基线。
        assert!(poll_step(&mut ledger, &paths, &mut read).is_empty());
        // 第二拍：b 变了（未结算），a 没动。
        assert!(poll_step(&mut ledger, &paths, &mut read).is_empty());
        // 第三拍：b 的指纹稳定下来 ⇒ 只报 b —— a 从头到尾没动过，不该被带上。
        let settled = poll_step(&mut ledger, &paths, &mut read);
        assert_eq!(settled, paths_of(&["/b.md"]), "只该报真的变过的那一条");
    }

    // ── POLL_INTERVAL_MS：与去抖的关系 ──────────────────────────────────

    #[test]
    fn the_poll_interval_is_much_longer_than_the_debounce_window() {
        // 轮询比去抖还密的话，它就只是一个更贵、更不准的 watcher。
        // 这条钉住的是**关系**，不是某个具体数字 —— 两个常量各自怎么调都可以，
        // 但小巫不能大过巫。
        // 两个常量都是编译期常量，clippy 会说"这条断言的值是常数"。
        // **刻意**留着运行时断言：它要的是"改坏了会红"，而 clippy 建议的
        // `const { assert!(..) }` 会让它变成构建失败 —— 那样它就不会出现在
        // 用例计数里，一个"关系被破坏"的信号也就从验收记录上消失了。
        #[allow(clippy::assertions_on_constants)]
        {
            assert!(
                POLL_INTERVAL_MS >= DEBOUNCE_MS * 4,
                "轮询周期 {POLL_INTERVAL_MS}ms 太接近去抖窗口 {DEBOUNCE_MS}ms 了"
            );
        }
    }

    // ── Poller：整条路（真文件 + 短周期） ───────────────────────────────

    #[test]
    fn the_poller_reports_a_change_after_it_settles() {
        let dir = TempDir::new("poll-report");
        let file = dir.join("a.md");
        std::fs::write(&file, "first").unwrap();

        let (sender, receiver) = mpsc::channel();
        let poller = Poller::new(TEST_POLL, move |paths| {
            let _ = sender.send(paths);
        });
        poller.set_paths(vec![file.clone()]);

        let reported = write_until_reported(&file, &receiver, "change");

        assert!(
            reported.iter().any(|path| path.ends_with("a.md")),
            "轮询该报出被改过的那个文件，实际是 {reported:?}"
        );
        // 报过之后不许再报同一件事 —— 少了这条，一个"每个周期都报一次"的
        // 实现也能让上面那句绿。
        expect_quiet(&receiver, "同一个变更只该报一次");
    }

    #[test]
    fn the_poller_stays_quiet_when_nothing_changed() {
        let dir = TempDir::new("poll-quiet");
        let file = dir.join("a.md");
        std::fs::write(&file, "stable").unwrap();

        let (sender, receiver) = mpsc::channel();
        let poller = Poller::new(TEST_POLL, move |paths| {
            let _ = sender.send(paths);
        });
        poller.set_paths(vec![file.clone()]);

        // 等足够多个周期，然后确认一声不吭。少了这条，一个"每个周期都报一次"
        // 的实现也能让上面那条绿。
        expect_quiet(&receiver, "文件没动过就不该报");
    }

    #[test]
    fn the_poller_reports_the_paths_it_was_last_given() {
        // 全量语义：`set_paths` 传什么就是什么。
        let dir = TempDir::new("poll-replace");
        let first = dir.join("a.md");
        let second = dir.join("b.md");
        std::fs::write(&first, "a").unwrap();
        std::fs::write(&second, "b").unwrap();

        let (sender, receiver) = mpsc::channel();
        let poller = Poller::new(TEST_POLL, move |paths| {
            let _ = sender.send(paths);
        });

        poller.set_paths(vec![first.clone()]);
        // 先让 `first` 被看上一会儿，再整份换成 `second` —— 全量语义。
        std::thread::sleep(TEST_POLL * 2);
        poller.set_paths(vec![second.clone()]);

        let reported = write_until_reported(&second, &receiver, "b");

        assert!(reported.iter().any(|path| path.ends_with("b.md")));
        assert!(
            !reported.iter().any(|path| path.ends_with("a.md")),
            "换掉之前那条路径不该出现在报告里"
        );
    }

    #[test]
    fn the_poller_stops_reporting_after_stop() {
        let dir = TempDir::new("poll-stop");
        let file = dir.join("a.md");
        std::fs::write(&file, "first").unwrap();

        let (sender, receiver) = mpsc::channel();
        let mut poller = Poller::new(TEST_POLL, move |paths| {
            let _ = sender.send(paths);
        });
        poller.set_paths(vec![file.clone()]);
        write_until_reported(&file, &receiver, "before-stop");

        poller.stop();

        std::fs::write(&file, "after stop").unwrap();
        expect_quiet(&receiver, "停掉之后不该再报");
    }

    // ── set_paths：两条通道的接线 ────────────────────────────────────────

    #[test]
    fn set_paths_reports_which_channel_each_path_took() {
        let dir = TempDir::new("watch-plan");
        let cloud = dir.join("cloud");
        let local = dir.join("local");
        std::fs::create_dir_all(&cloud).unwrap();
        std::fs::create_dir_all(&local).unwrap();

        let config = SyncConfig::from_raw(None, &[cloud.display().to_string()]);
        let (state, _receiver) = watching();

        let plan = state
            .set_paths(&[cloud.clone(), local.clone()], &config)
            .unwrap();

        assert_eq!(plan.polled, vec![cloud.display().to_string()]);
        assert_eq!(plan.watched, vec![local.display().to_string()]);
    }

    #[test]
    fn set_paths_leaves_the_degraded_paths_off_the_watcher() {
        // ⚠️ 本批最要紧的一条**接线**判据：降级路径上写东西，watcher 那一路
        // 一声不吭。报了就说明两条通道都在看着同一个目录 —— 而那正是
        // "同一个事实报两遍"的来源。
        let dir = TempDir::new("watch-degraded");
        let cloud = dir.join("cloud");
        let local = dir.join("local");
        std::fs::create_dir_all(&cloud).unwrap();
        std::fs::create_dir_all(&local).unwrap();

        let config = SyncConfig::from_raw(None, &[cloud.display().to_string()]);
        let (state, receiver) = watching();
        state
            .set_paths(&[cloud.clone(), local.clone()], &config)
            .unwrap();

        std::fs::write(cloud.join("a.md"), "x").unwrap();
        expect_quiet(&receiver, "降级为轮询的目录不该再被 watcher 看着");

        // 普通目录照旧要真的在看 —— 少了这一半，一个"什么都不注册"的实现
        // 也能让上面那句绿。
        std::fs::write(local.join("b.md"), "y").unwrap();
        assert!(
            recv(&receiver).iter().any(|path| path.ends_with("b.md")),
            "没降级的目录仍然要看"
        );
    }

    #[test]
    fn set_paths_moves_a_path_between_the_channels_when_the_config_changes() {
        // 用户在设置里把那个目录加成同步目录之后，它就该从 watcher 挪到轮询 ——
        // 而且 `inner.watched` 也要跟着少一个，否则 [`plan_diff`] 下次会去
        // 注销一个从没注册过的路径（无害，但说明账本是错的）。
        let dir = TempDir::new("watch-move");
        let plain = SyncConfig::default();
        let degraded = SyncConfig::from_raw(None, &[dir.path().display().to_string()]);
        let (state, receiver) = watching();

        state
            .set_paths(&[dir.path().to_path_buf()], &plain)
            .unwrap();
        state
            .set_paths(&[dir.path().to_path_buf()], &degraded)
            .unwrap();

        std::fs::write(dir.join("a.md"), "x").unwrap();
        expect_quiet(&receiver, "挪到轮询之后 watcher 不该再报这个目录");
    }
}
