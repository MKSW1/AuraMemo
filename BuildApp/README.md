# BuildApp · AuraMemo Android 壳

> 2026-12-03 发布 1.1.23：`output/` 最新为 `AuraMemo-1.1.23.apk`；修复发现页推荐卡片点击后“打开播放器但不播放”，补齐最近播放/歌单快照查找，并把卡片完整曲目对象交给播放器。`build/` 与 `app/src/main/assets/www/` 为构建中间目录，下次构建自动重建。完整更新日志见 [`../CHANGELOG.md`](../CHANGELOG.md)。

## 产物

```text
output/AuraMemo-1.1.23.apk
```

- 包名：`com.auramemo.app`
- 应用名：声迹 AuraMemo
- versionCode 44 / versionName 1.1.23
- 作者：cpx
- minSdk 24 / targetSdk 34
- 大小：10,865,233 字节（10.36 MB）
- SHA-256：`5F7E0C7F57B9563DAB8575A9D397A49EF7778D7BB22E3FF05A79003A3F6EC602`
- 启动地址：`https://media.hc833a1c8.nyat.app:14791/`
- 图标源图：`icon-source/aura-icon-rounded.png`（圆角版）；mipmap 五档 + `drawable-nodpi/ic_launcher_foreground.png`，自适应背景 `#F7F5F1`

## 1.1.23 · 首页推荐点歌不再“打开播放器但不播放”（2026-12-03）

- 发现页 `trackCard` 把完整曲目对象记入 `cardTracks`，`playAndOpen` 优先 `A.player.playExternal(track, { queue: 'all' })`；主推卡、情绪卡也直接传对象，不再只传 id。
- `A.player.findTrack` 增加 `A.store.recentTracks()` 与 `A.store.playlists()` 快照查找，顺序为 `A.data.byId` → `ext` → `A.qq.cached` → `localQueue` → `lastTrack` → `favoriteTracks` → 最近播放 → 歌单快照。
- 播放器页 `bootPage` 在 `A.data.byId` / `A.qq.cached` 为空时复用 `A.player.findTrack`；`autoplay=1` 时播放器状态为播放但 `<audio>` 实际暂停则补一次 `A.audio.play()`，不重新 load。
- 验证：清空 `A.tracks` 与 QQ 会话缓存后，点击真实首页卡片、最近播放快照 `HEAVEN`（`qq_001kud7r18wwNE`）与未注册对象 `烟花易冷`（`qq_004emQMs09Z1lz`）均能跨页进入播放器并播放到 8–9 秒以上，`readyState=4`、`error=null`。
- 版本号 1.1.23 / versionCode 44，资源 v185；SW `auramemo-shell-20261203v185`。

## 1.1.22 · 歌单/收藏按歌曲身份重新解析（2026-12-02）

- `A.player.findTrack` 增加 `localQueue` 查找：歌单/收藏交给播放器的题录快照即使还没注册进 `A.tracks`，点击也能被取到，不再“点了没反应”。
- QQ 曲目每次显式播放都先刷新地址：有 `qqMid` 按 mid 取 `type=128` M500 MP3；mid 失效、缺 mediaMid 或只有旧题录时，按“歌名 + 歌手”重新搜索，用 `_pickImportedMatch` 选最匹配结果。
- 搜索与取址均带 fresh 时间戳，绕过服务端搜索 3 分钟缓存和 `/song/url` 45 秒缓存，使用当前服务端 Cookie。
- 旧 `streamUrl` 只在刷新全部失败时兜底；刷新期间保留播放意图，成功后自动继续播放。
- 版本号 1.1.22 / versionCode 43，资源 v184。

## 1.1.20 · 圆角图标（2026-12-02）

- 传统启动图标改为 squircle 连续圆角：指数 4.2 的超椭圆蒙版，4 倍超采样后 LANCZOS 下采样；mdpi 48 / hdpi 72 / xhdpi 96 / xxhdpi 144 / xxxhdpi 192 五档同步。
- 保留暖纸底与水墨 A：顶部 `#FCF9F3` 到底部 `#EFE8DD` 纵向渐变，水墨主体约占画布 82%，四角透明。
- 自适应图标结构未改：`mipmap-anydpi-v26/ic_launcher.xml` 继续使用 `@color/icon_bg` + `@drawable/ic_launcher_foreground`，由厂商启动器套用遮罩。
- 版本号 1.1.20 / versionCode 41，签名与 1.1.15 相同，可覆盖升级。

## 1.1.19 · 修复更新后自建歌单丢失（2026-12-01）

- `migrateLegacyTracks()` 不再按 `pl.ids` 过滤歌单，改为只清理 `pl.tracks` 中的旧曲目；空歌单、自建歌单与导入歌单均保留。
- Service Worker 缓存版本 `auramemo-shell-20261201v176`，与网页资源 v176 对齐。

## 1.1.18 · 版本号统一（2026-12-01）

- versionCode 39 / versionName 1.1.18，签名与 1.1.15 相同，可直接覆盖升级。
- 图标未改动：水墨 A 字标，mipmap 五档（48/72/96/144/192，与历史包逐字节一致）与自适应前景按原稿重新导出；`icon_bg` 仍为 `#F7F5F1`。
- Service Worker 缓存版本 `auramemo-shell-20261201v175`，网页 favicon 继续使用 `assets/media/aura-mark.svg`。

## 1.1.15 · 后台续播、音量缓存与播放器动效

- 单曲循环改由原生 `<audio loop>` 接管，WebView 退后台时不再卡在曲尾；`ended` 兜底与回前台 `reconcileEnd()` 同时保留。
- 音量新增设备级缓存 `auramemo.volume.v1`，启动优先回读，滑动即时落盘。
- 播放器底栏按参考稿重做：循环圆片（1 / ∞）、上一首、粉色播放、下一首、队列圆片，暖金进度条 + 发光滑钮；「加入歌单」进入播放选项弹层。
- 唱片 22s 中速自转 + 柔光呼吸 + 同心圆环，花瓣 52s，舞台 18s 轨道环；低性能档自动减负。
- 个人页统计卡改为差分更新，消除浅色下概率性闪烁；累计听歌按 0 分钟 / 小数小时 / 整数小时 / 千分位分档并缩放字号，1000h+ 不溢出。
- 资源查询串 `20261129v169`，Service Worker `auramemo-shell-20261129v169`；签名与 1.1.14 相同，versionCode 38 可直接覆盖升级。
## 1.1.14 · 浅色可读性与登录白边

- 浅色发现页/社区页的免登录云端货架改为暖调深玻璃，曲名 `#fff6ea`、副标题 `rgba(255,246,234,.66)`，不再“黑底黑字”。
- 浅色主题关闭 `.glass::before` 白色描边；登录输入框改暖奶油填充 + 细棕边，包裹层 14px 圆角 + `overflow:hidden`，卡片与输入框不再漏白边。
- 资源查询串 `20261129v168`，Service Worker `auramemo-shell-20261129v168`；签名与 1.1.13 相同，versionCode 37 可直接覆盖升级。

## 1.1.13 · 深色顶部、登录页与默认主题

- 发现页/社区页深色整页滚动时，状态栏区域加环境色磨砂层，正文不再从状态栏下穿出；浅色模式不加层。
- 登录页手机端返回键回到普通文档流，`AURAMEMO` 字标不再被胶囊压住；登录卡片使用 `calc(100% - 32px)` 宽度，并补安全区底部留白。
- 进入遮罩文字固定为浅色，修复浅色主题下深色玻璃上文字几乎不可见。
- 首次启动默认深色，升级用户只重置一次；手动切浅色后仍正常记住。
- 资源查询串 `20261129v167`，Service Worker `auramemo-shell-20261129v167`；签名与 1.1.12 相同，versionCode 36 可直接覆盖升级。

## 1.1.12 · 隐藏两页侧边滚动条

- 手账页与个人页的 `main.page` 独立滚动区设置 `scrollbar-width:none`、`-ms-overflow-style:none`，并隐藏 WebKit 滚动条；滑动、滚轮、键盘滚动保持可用。
- 页面右侧不再出现灰白色滑轨，和发现页、社区页一致。
- 资源查询串 `20261129v166`，Service Worker `auramemo-shell-20261129v166`；签名与 1.1.11 相同，versionCode 35 可直接覆盖升级。

## 1.1.11 · 顶部观感统一

- 手账页、个人页移除状态栏下的奶油色实条，改用滚动容器顶部渐变遮罩；顶部保留页面自身环境底色，顶栏胶囊悬浮，与发现页观感一致。
- 个人页 `.shell` 底部 padding 作用域收窄到 `main.page`，不再影响 `.topbar .shell`，顶栏图标与头像恢复垂直居中；三页顶栏子元素坐标一致。
- 资源查询串 `20261129v165`，Service Worker `auramemo-shell-20261129v165`；签名与 1.1.10 相同，versionCode 34 可直接覆盖升级。

## 1.1.10 · 浅色顶栏、个人页溢出与手账适配

- 浅色顶栏改实色奶油渐变并移除 `backdrop-filter`，个人页/手账页顶部补实色遮条；删除个人页底部 26px 渐隐，修复内部滚动时文字透底、闪烁和底部压暗。
- 个人页移动端网格 `1fr` 改 `minmax(0,1fr)`，网格子项补 `min-width:0`；360px 下页面横向溢出从 393 收到 360，右侧卡片不再裁切。
- 手账页移动端改独立滚动区并在迷你播放器上沿收口；标题单行、状态单行、情绪 6 列单行、歌曲行前置，底部歌曲行和按钮不再被遮挡。
- 资源查询串 `20261129v164`，Service Worker `auramemo-shell-20261129v164`；签名与 1.1.9 相同，versionCode 33 可直接覆盖升级。

## 1.1.9 · 播放器进度 tick 跨页保活

- `aura-player.js`：300ms 进度 `setInterval` 改为 `startTickTimer()`，通过 `A.router.untracked()` 注册，不再被 `aura-router` 换页 cleanup 清除；`P.remount()` 也会补启。
- 修复从发现页/首页进入播放器后进度条、当前时间、歌词、唱片动画停住，只有暂停/播放才刷新一次的问题；多次页面往返与远端 HTTPS Android UA 链路均通过 20 秒以上长播验证。
- 资源查询串 `20261129v163`，Service Worker `auramemo-shell-20261129v163`；签名与 1.1.8 相同，versionCode 32 可直接覆盖升级。

## 1.1.8 · 播放页音频/进度/歌词/动画同步修复

- `aura-data.js`：`lyricTimes` 对缺失 `lyrics`/`lyricLines` 的曲目返回空数组，修复导入歌单 184 首全部无歌词字段时 `renderTrack` 中途抛错。
- `player.html`：先刷新进度/时长/播放图标，再渲染歌词与队列；`emotion`、`tags`、艺术家、专辑、BPM 全部兜底；`aura:playstate` 同步当前时间；空歌词不再残留上一首。
- 资源查询串 `20261129v161`，Service Worker `auramemo-shell-20261129v161`；签名与 1.1.7 相同，versionCode 31 可直接覆盖升级。

## 1.1.7 · 全量数据持久化、星核首帧、Liquid 旋转与播放器星芒

- 账号快照继续覆盖手账/动态/播放器/设置，收藏与歌单由 `/api/library` 同步；播放器初始化新增 Cookie 探测与云端 hydrate 等待，清空浏览器后不再用默认进度覆盖云端。
- 浅色个人页完成标题/列表/暖纸底精修，并修复移动顶栏被 `.shell` 底部留白误撑高的问题；浅色星核标题改深墨绿。
- 星核 `canvas` 首帧隐藏并在两帧后淡入，深/浅、手机/桌面均无黑屏闪影；Liquid 中心封面在 `.paused` 状态仍持续 52s 自转。
- 播放器新增透明霓虹星芒与柔光曼陀罗双层，全屏星芒背景；手机约 4 倍唱片直径，桌面分栏并适配 1024/1366/1440，浅深色可读。
- 网页查询串 `20261128v157`，Service Worker 缓存名 `auramemo-shell-20261128v157`；签名与 1.1.6 相同，versionCode 30 可直接覆盖升级。

## 1.1.6 · Vivo 播放即暂停修复

- `aura-player.js`：`pendingGesture` 的捕获续播跳过播放按钮、歌单行和迷你播放器；同一次点击不会再先 `resume()` 再被 `toggle()` 暂停。`P.toggle` 增加 260ms 双击防抖与自动续播后的 420ms 保护，起播 900ms 内忽略原生 pause 广播。
- `AuraPlaybackService.java`：不再请求 `AUDIOFOCUS_GAIN`，移除“失去焦点就广播 pause”的链路；WebView 媒体元素自行持有音频焦点。`pause` 只在 `playing=true` 时转播，并忽略起播 1.2 秒内 MediaSession 的启动回调。
- 网页查询串 `20261127v151`，Service Worker 缓存名 `auramemo-shell-20261127v151`；签名与 1.1.5 相同，versionCode 29 可直接覆盖升级。

## 1.1.5 · 个人页遮挡、头像与听歌统计持久化

- 个人页移动端改为独立滚动区，内容在迷你播放器上沿收口；播放器动态写入 `body.has-mini` 与真实 `--mini-h`，歌单列表不再被 fixed 播放器压住。
- 新增 `auramemo.avatar.v1` 独立头像键；主状态写入失败、退出登录或清空主状态后仍能恢复头像。邮箱账号同步服务端 `avatar_data`，`/auth/me` 换设备可取回。
- 服务端 `PATCH /api/auth/me` 改为缺省字段保留原值，只换头像不会清空签名；已用临时账号验证头像-only 与签名-only 两条 PATCH。
- 新增 `auramemo.listen.v1` 独立听歌统计键；启动按 total 水位合并，暂停/切后台/离开页面强制 flush。计时窗口兼容后台长间隔，seek 不会计入听歌。
- 网页查询串 `20261127v150`，Service Worker 缓存名 `auramemo-shell-20261127v150`；签名与 1.1.4 相同，versionCode 28 可直接覆盖升级。

## 1.1.4 · 歌单选择器云端搜索

- `U.pickTracksForPlaylist` 改为“本地全歌单 + QQ 云端”双搜索：全部歌单、收藏、最近播放作为本地池，输入 300ms 防抖后调用 `A.qq.search`；云端结果按标题精确度优先排序。
- 补齐云端加载态、空态、分组标题、游客登录提示和请求竞态保护；云端曲选中后仍走原 `A.store.addToPlaylist`，连续添加不会重复。
- 原曲《惊鸿一面》在 QQ 接口存在但属于付费曲目，`/song/url` 返回 400；可播放的翻唱/DJ 版本能正常返回。此问题不是曲库数据缺失。
- AuraMemo 的云端搜索使用服务器 `QQMusicApi` 的 Cookie，不会自动继承手机 QQ 音乐客户端的 SVIP；需要在服务器侧 QQ 登录窗口用对应账号登录并同步 Cookie。
- 网页查询串 `20261127v146`，Service Worker 缓存名 `auramemo-shell-20261127v146`；签名与 1.1.3 相同，versionCode 27 可直接覆盖升级。

## 1.1.3 · 云端音乐 code 4 与激活链接修复

- 播放失败时改为优先请求 `/song/url?id=…&type=128` 获取 `M500…mp3`，仍失败才回退批量地址；重试成功后同步播放器 UI，避免界面停在暂停态。
- 所有 `http://*.qq.com` 播放地址升级为 HTTPS；移除 `<audio>` 的强制 `crossOrigin`，避免混合内容与 206 Range 缺 CORS 头再次触发 code 4。
- 激活成功后保留 token，重复点同一封邮件提示“邮箱已经激活”；同邮箱重复注册或重发邮件复用未过期 token，旧邮件链接不再被新邮件作废。
- 网页查询串 `20261127v145`，Service Worker 缓存名 `auramemo-shell-20261127v145`；签名与 1.1.2 相同，versionCode 26 可直接覆盖升级。

## 1.1.2 · 单曲收敛、音频连续与星核按需渲染

- 删除 12 首内置合成声景，APK 只保留本地 `We Never · SugarPro`；旧 `w01–p04` 状态由 `aura-store` 自动迁移。
- 流媒体曲目不再创建 Web Audio 图，直接走 `<audio>`；`index.html ↔ liquid.html` 改为同文档路由，切页复用同一个 `<audio>` 元素，修复回星核时的音乐空档。
- 星核保留原有粒子/Bloom/FXAA/构图，增加 `compileAsync`、暂停静止按需渲染和暂停 30fps 策略；主题切换主动标脏重绘。
- 静态 HTML/CSS/JS/字体/Three.js/背景视频/`We Never` MP3 全部由 `assets/www` 读取；仅 `/api/*`、`/database/*`、`/QQMusicApi/*` 回源。
- APK 从 56.95 MB 精简到 **9.72 MB**；删除 `花田错`、`鸭梨大` 与 We Never WAV。
- 签名与 1.1.1 相同，versionCode 25 可直接覆盖升级。

## 1.1.1 · 头像文件选择器修复

- WebView 的 `onShowFileChooser` 原来固定只过滤 JSON/TXT，忽略页面的 `accept="image/*"`，导致头像选择器看不到图片。
- 现在按 `accept` 解析 MIME：图片走 `ACTION_GET_CONTENT`，其他文件走 `ACTION_OPEN_DOCUMENT`，并持久化可读的 content URI 授权。
- 不引入 `MANAGE_EXTERNAL_STORAGE` 或读取整个存储的权限，继续使用系统文件选择器授权。
- versionCode 24，签名与 1.1.0 相同，可直接覆盖升级。

## 1.1.0 · 内置声景音频修复

- 同步项目根 `20261127v143` 的音频修复：移除持续白噪声、噪声打击和白噪声卷积混响，改用干净延迟混响。
- 调度提前量提升到 8 秒，音符结束后回收音频节点；修复首次播放进度停在 `0:00` 的边界问题。
- APK 内保留 `We Never`、`花田错`、`鸭梨大` 与背景视频，避免重新打包时丢失本地媒体。
- 签名与 1.0.9 相同，versionCode 23 可直接覆盖升级。

## 1.0.1 · 收藏、歌单与体感优化

- 新增独立「我的收藏」页与「我的歌单」页；收藏支持搜索、情绪筛选、整张播放、取消收藏和加入歌单。
- 支持用户新建歌单、重命名、删除、移除单曲、整张队列播放；播放器新增「加入歌单」入口，游客云端曲仍受登录门禁。
- 发现页主推改为「每日推荐」：《熔金日落》固定为主推；云端可用时优先云端每日曲，每日货架按日期轮换，最多 8 首。
- 修复「减少动效」在低配设备自动开启且无法关闭的问题：开关点击即时持久化，显式关闭后不再被设备分档覆盖；右上角关闭按钮正常退出。
- 页面切换改为预取 + 轻遮罩；切页瞬间暂停背景视频，退后台暂停装饰视频，减少 GPU 抢用。
- 高刷策略改为同分辨率 60–120Hz 取最高档，无高刷回退 60Hz；频谱按设备档位限制 30/42/60fps，不跟随 120Hz 画满。
- 新应用图标：白纸底水墨 A + 细线圆环，含自适应图标与 5 档 mipmap；不叠加自定义启动图。
- 发现页「云端为你 · 换一批」改为关键词轮换 + QQ 搜索页码轮换，并在按钮上显示加载态与结果提示，不再重复同一批推荐。
- 第三方歌单导入取消普通账号/游客门禁；本机导入的个人歌单保留在曲库并可播放，公共云端曲库仍需登录。
- 歌单页「按最近更新」改为可点击排序控件，可在最近更新与名称排序间切换，并补齐歌单页的普通账号导入入口。
- QQ 音乐分享页（i2.y.qq.com / y.qq.com）可直接识别 id 导入；WebView 补齐文件选择回调，JSON/TXT 上传不再无响应。
- 导入歌单同步写入“我的歌单”并迁移旧版仅存于曲库抽屉的记录；用户状态增加 30 秒镜像备份，收藏/歌单不会因读取异常整批丢失。
- 声迹曲库抽屉移除“导入第三方歌单 +”按钮，导入入口保留在发现页与歌单页。
- QQ 播放地址按每批 10 首获取，500 首歌单也不会把 QQMusicApi 的 /song/urls 打崩；文本清单按“歌名 - 歌手”解析，歌手名中的连字符（如 i-dle）不再被误拆。

## 1.2.6 · 账号功能与播放连续性

- 个人中心「收藏的声景」统计卡可点击定位收藏列表；收藏云端曲目时保存最小题录快照，冷启动后仍能看到并恢复播放。
- 登录用户可在个人中心导入 QQ / 网易云歌单，支持链接、JSON、TXT 文件或每行「歌名 - 歌手」的文本清单；JSON 带 `streamUrl` 直链时不依赖 QQ 登录即可播放。
- 发现页与首页曲库抽屉新增「云端为你」：按收藏情绪选择关键词，拉取 QQ 音乐可播放曲目并使用专辑真实封面；游客不展示。
- 播放器持久化最后曲目、进度和播放/暂停状态；Activity 退后台时主动补落盘，冷启动按上次进度恢复。Android WebView 已关闭媒体手势限制，APK 内可自动续播。
- 安卓 MediaSession / 通知补上专辑封面 URI、时长和进度，支持锁屏/媒体岛拖动进度；厂商的媒体岛入口仍由系统按 MediaSession 展示。
- 前端按原生低内存标记、核心数、内存与 DPR 自动分 low / mid / high 档；低端机降模糊、减频谱柱与粒子的采样开销，保留唱片主体。


## 构建

环境：

- Android SDK：`C:\Users\28917\AppData\Local\Android\Sdk`
- Build Tools：`build-tools\34.0.0`
- JDK：`C:\Program Files\Java\jdk-17`

在 `BuildApp` 目录执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\build.ps1
```

脚本会依次完成：

1. 把项目根目录的 HTML、`pages/`、`assets/`、`sw.js` 与 `database/media/reference-space.mp4` 复制到 `app/src/main/assets/www`；
2. `aapt2 compile` 编译资源；
3. `aapt2 link` 生成 `R.java` 与基础 APK；
4. `javac` 编译 Java（Java 8 字节码）；
5. `d8` 生成 `classes.dex`；
6. 把 `classes.dex` 与 `assets/www/**` 写入 APK（资源名强制使用 `/`，避免 Windows 反斜杠导致 Android 读不到）；
7. `zipalign` 4 字节对齐；
8. `apksigner` 签名并校验。

首次构建会自动生成：

```text
keystore/auramemo-release.jks
```

签名口令写在 `build.ps1` 顶部。该 keystore 是后续升级的凭据，**不要删除**；丢失后新包无法覆盖安装旧包。

## 为什么用 WebView 壳 + 内置静态资源

AuraMemo 是持续更新的 Web App，QQ 共享曲库、登录页、播放器与星核动画都在服务端页面里。APK 做两件事：

- **内置静态壳**：HTML / CSS / JS / WebP / Three.js / 背景视频 / 拉丁字体从 APK 直接读取，不再通过隧道下载 2 MB+ 素材；
- **保留动态能力**：`/api/*`、`/database/*`、`/QQMusicApi/*` 保持 HTTPS；内置音频从 APK 读取，未内置的用户上传音频仍回源，登录态、QQ Cookie 不受影响。

其他约束：

- 固定使用 HTTPS 隧道，规避 Sakura Frp 对 HTTP 的 501 拦截；
- 禁止明文流量、文件访问、缩放和多窗口，减少攻击面；
- 开启硬件加速、`offscreenPreRaster`、渲染进程优先级，降低滚动/动画掉帧；
- 播放器页手机宽度关闭 `filter + mix-blend-mode + backdrop-filter` 的高成本组合，改为普通混合与实色玻璃，解决闪屏。

## 1.2.5 新增

- **未登录云端门禁**：`GET /api/songs` 现在要求有效登录会话，未登录直接返回 `401 LOGIN_REQUIRED`；游客内存里的服务端曲库缓存会在页面脚本就绪时清掉。发现页「云端曲库」货架只显示登录解锁卡片，不再展示或播放云端曲目；点击会进入登录页。
- **全链路拦截**：播放器 `playTrack()` 遇到 `server` / `qq_import` / `qq_*` 云端曲目时先校验账号，游客只会看到「登录后才能试听云端曲库」并跳转登录；搜索框、QQ 云端结果和第三方歌单导入同样对游客关闭。游客仍可正常试听内置声景。
- **页面切换动画**：路由遮罩改挂到 `<html>`，body 被替换时不会闪黑；旧页退场与新页浮起重叠，播放状态不中断。
- **白色播放图标**：主播放键改成深色液态玻璃底 + 纯白图标，播放中显示白色暂停双杠，暂停时显示白色三角形；迷你播放条按钮也统一为白色图标。
- **资源版本**：静态资源版本提到 `20261125f`，Service Worker 缓存同步升级，避免 WebView 或浏览器继续命中旧 CSS。

## 1.2.4 新增

- **免登录浏览**：登录页增加游客入口，游客可以浏览页面并试听内置声景；云端曲库仍需登录（1.2.5 起在接口、货架、播放器、搜索四处统一收紧）。
- **页面切换动画**与**白色播放图标**在 1.2.5 继续保留。

## 1.2.3 新增

- **液态声场曲库抽屉修复**：手机窄屏下抽屉底部“去发现更多”不再被隐藏；列表获得独立滚动区，打开时不会把底部按钮挤出屏幕；关闭后恢复原滚动位置与 1:1 视口，固定导航/播放条不再错位。所有页面 viewport 锁定 `maximum-scale=1`，关闭抽屉后不会残留双指缩放。
- **后台驻留**：`AuraPlaybackService` 是 `mediaPlayback` 前台服务，持有 `MediaSession`、常驻媒体通知、`PARTIAL_WAKE_LOCK` 和音频焦点；切后台/锁屏时 WebView 音频继续播放，通知栏与耳机按键可上一首、播放/暂停、下一首。播放状态以 WebView 内 JS 为准，原生只转发控制。
- **高帧率**：星核主循环上限从 60fps 改为 144fps；窗口层会把系统显示模式切到该屏支持的最高刷新率（120/144Hz），并保留 FXAA、`uDetail=1` 和更高 Bloom 分辨率，由自适应分辨率兜底；手机端减少背景尘埃粒子与胶片颗粒、暗角，优先保证刻纹清晰和稳定帧率。
- **只留音乐**：星核程序化低频、噪声床、chime、resonance 全部关闭，`btnSound` 隐藏，`KeyM` 不再切换；页面上只有歌曲播放和频谱。
- **本地素材**：HTML / CSS / JS / WebP / Three.js / 视频 / 拉丁字体 / 内置 `We Never` MP3 全部打进 `assets/www`；`shouldInterceptRequest` 直接读 APK 资源并给 CSS/JS/字体/视频加长缓存响应头，避免每次进页面重新解压。中文标题回退系统宋体/Noto Serif CJK。
- **第三方歌单**：发现页与星核曲库抽屉都有「导入第三方歌单 +」，支持网易云歌单链接、QQ 音乐歌单链接、`.json` 歌单 URL 或直接粘贴 JSON；服务端归一化题录，前端按 QQ `songmid` 或「歌名 + 歌手」匹配可播放曲目，导入结果只保存在当前浏览器 localStorage，不写回公共曲库。
- **注意**：QQ 私密歌单需要本机 QQ 音乐登录态；公网 QQ 歌单详情可能返回 `check privacy error!`，此时换网易云链接或 JSON 导入。

## 注意

- 首次打开和登录仍需要隧道中的 AuraMemo 服务在线；静态壳在离线时也能先显示。
- 首次安装需允许「安装未知来源应用」。
- 当前环境没有连接 Android 真机/模拟器，已完成静态构建、签名校验与 APK 内 `assets/www` 路径核对，未做真机安装截图。



