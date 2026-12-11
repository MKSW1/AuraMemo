# AuraMemo · 声迹

<p>
  <a href="https://github.com/MKSW1/AuraMemo/releases/latest"><img src="https://img.shields.io/badge/Release-1.1.23-F26522?style=for-the-badge&logo=github&logoColor=white" alt="Release"></a>
  <a href="https://github.com/MKSW1/AuraMemo/releases/latest"><img src="https://img.shields.io/badge/Android-1.1.23-3DDC84?style=for-the-badge&logo=android&logoColor=white" alt="Android"></a>
  <a href="https://github.com/MKSW1/AuraMemo/releases/latest"><img src="https://img.shields.io/badge/Windows-1.1.20-0078D4?style=for-the-badge&logo=windows11&logoColor=white" alt="Windows"></a>
  <a href="https://github.com/MKSW1/AuraMemo"><img src="https://img.shields.io/badge/Web-HTML5-E34F26?style=for-the-badge&logo=html5&logoColor=white" alt="Web"></a>
</p>

<p>
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A522.5-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node">
  <img src="https://img.shields.io/badge/SQLite-node%3Asqlite-003B57?style=for-the-badge&logo=sqlite&logoColor=white" alt="SQLite">
  <img src="https://img.shields.io/badge/Electron-45-47848F?style=for-the-badge&logo=electron&logoColor=white" alt="Electron">
  <img src="https://img.shields.io/badge/QQ%E9%9F%B3%E4%B9%90-API-31C27C?style=for-the-badge&logo=tencentqq&logoColor=white" alt="QQ Music">
</p>

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-2EA44F?style=for-the-badge&logo=opensourceinitiative&logoColor=white" alt="License"></a>
  <a href="https://github.com/MKSW1/AuraMemo/stargazers"><img src="https://img.shields.io/github/stars/MKSW1/AuraMemo?style=for-the-badge&logo=github&color=181717" alt="Stars"></a>
  <a href="https://github.com/MKSW1/AuraMemo/releases"><img src="https://img.shields.io/github/downloads/MKSW1/AuraMemo/total?style=for-the-badge&logo=github&color=FF6A00" alt="Downloads"></a>
  <a href="https://github.com/MKSW1/AuraMemo/commits/main"><img src="https://img.shields.io/github/last-commit/MKSW1/AuraMemo?style=for-the-badge&logo=git&color=8B5CF6" alt="Last commit"></a>
</p>

> 把情绪写进音乐里。一套「情绪音乐手账」：深色液态玻璃 + 星核首页 + 万花筒播放器，
> 同一份 Web 源码同时跑在浏览器、Android WebView 与 Electron 桌面端。

## 下载

| 平台 | 文件 | 版本 | 大小 | 说明 |
| --- | --- | --- | --- | --- |
| Android | **[AuraMemo-1.1.23.apk](https://github.com/MKSW1/AuraMemo/releases/download/v1.1.23/AuraMemo-1.1.23.apk)** | 1.1.23 / versionCode 44 | 10.4 MB | minSdk 24 / targetSdk 34，支持覆盖升级 |
| Windows | **[AuraMemo-Setup-1.1.20.exe](https://github.com/MKSW1/AuraMemo/releases/download/v1.1.23/AuraMemo-Setup-1.1.20.exe)** | 1.1.20 | 116.3 MB | 每机器安装到 `C:\Program Files\AuraMemo`，需 UAC |
| Windows | **[AuraMemo-1.1.20-x64.exe](https://github.com/MKSW1/AuraMemo/releases/download/v1.1.23/AuraMemo-1.1.20-x64.exe)** | 1.1.20 | 105.7 MB | 免安装便携版 |

全部产物与校验信息见 **[Releases · v1.1.23](https://github.com/MKSW1/AuraMemo/releases/tag/v1.1.23)**。

> 桌面端安装包版本号仍是 1.1.20，但它运行时加载线上站点，1.1.21–1.1.23 的播放与歌单修复刷新页面即可生效，无需重装。
> 安装包没有代码签名证书，首次运行会触发 SmartScreen 提示。

<details>
<summary>SHA-256 校验</summary>

```text
5F7E0C7F57B9563DAB8575A9D397A49EF7778D7BB22E3FF05A79003A3F6EC602  AuraMemo-1.1.23.apk
E511CD3A0955A5377D736CD9AA06A4F91AA323EE3C0980643F3753F862A9A025  AuraMemo-Setup-1.1.20.exe
76B6059F6B1CA07F61A64593EFC4853DA45C6D339FAC2704C5BD58E32AFA195E  AuraMemo-1.1.20-x64.exe
```

</details>

## 功能

- **星核首页**：视频背景 + WebGL 万花筒舞台，播放 / 搜索 / 曲库三键胶囊，全库搜索与播放模式切换。
- **液态播放器**：全屏万花筒唱片、实时频谱、歌词滚动、循环 / 随机、播放队列；切页不断音、进度与歌词跨页保活。
- **情绪手账**：文字 / 照片 / 歌曲三合一记录，社区动态、点赞、收藏与自建歌单。
- **账号与云端**：邮箱注册 + SMTP 激活、SQLite 持久化、跨设备恢复收藏 / 歌单 / 手账 / 播放进度 / 主题。
- **曲库与 QQ 音乐**：内置曲目、云端搜索、每日推荐、第三方歌单导入；QQ 曲目按 `songmid` 实时换票，同源代理透传 Range。
- **双端壳**：Android 同源 WebView（前台播放服务、MediaSession、通知栏控制、高刷分档）；Electron 无边框液态玻璃窗口 + 离线兜底页。
- **双主题**：深色 / 浅色液态玻璃，支持系统跟随与「减少动效」。

## 技术栈

| 层 | 选型 |
| --- | --- |
| 前端 | 原生 HTML / CSS / JavaScript，无框架；Three.js（本地 vendor）做星核舞台 |
| 服务端 | Node.js ≥ 22.5，零框架 `node:http` + `node:sqlite`（实验 API） |
| 数据 | SQLite 单文件，`libraries` / `user_states` / `songs` / `users` / `sessions` |
| 邮件 | Nodemailer + QQ SMTP，注册激活链接 24 小时有效 |
| Android | 自建 `build.ps1`：aapt2 → javac → d8 → zipalign → apksigner |
| Windows | Electron 45 + electron-builder 26，NSIS 安装版与 portable 便携版 |
| 音乐 | 自建 `QQMusicApi` 桥（独立进程 3300）+ CDP 登录桥 + 同源音频代理 |

## 快速开始

```powershell
git clone https://github.com/MKSW1/AuraMemo.git
cd AuraMemo
npm install
npm start
```

打开 `http://127.0.0.1:8765/`。默认使用 `database/auramemo.db`，首次启动会自动建表。

可选环境变量：

| 变量 | 默认值 | 作用 |
| --- | --- | --- |
| `PORT` | `8765` | 站点与 API 端口 |
| `AURAMEMO_DB` | `database/auramemo.db` | SQLite 路径，可传绝对路径 |
| `QQ_API_BASE` | `http://127.0.0.1:3300` | QQ 音乐桥地址 |

### 可选的 QQ 音乐桥

QQ 搜索、歌单导入、登录态需要独立进程 [jsososo/QQMusicApi](https://github.com/jsososo/QQMusicApi)（GPL-3.0，因此**没有**并入本仓库）：

```powershell
git clone https://github.com/jsososo/QQMusicApi.git QQMusicApi
cd QQMusicApi
npm install
npm start          # 监听 3300
```

不启动桥时，内置曲库、收藏、自建歌单、手账与本地账号功能不受影响，只是云端搜索不可用。

> 本项目对上游做了两处必要补丁，否则长时间播放会出现音频 `403`：
> `util/globalCookie.js` 用 `fs` 读 `data/cookie.json`（原文件漏了 `require('jsonfile')`，重启后登录态变空）；
> `routes/song.js` 让 `_t` / `fresh` 真正绕过 `song/url` 的缓存并把缓存上限压到 10 分钟（原实现 90 分钟，会把过期 vkey 反复发出来）。

## 目录结构

```text
AuraMemo/
├─ index.html            # 星核首页
├─ liquid.html           # 液态声场
├─ pages/                # 发现 / 社区 / 手账 / 收藏 / 歌单 / 个人 / 登录 / 播放器 / 管理
├─ assets/
│  ├─ css/               # 设计系统：玻璃、液态、首页、播放器、浅色精修
│  ├─ js/                # 播放器内核 aura-audio、路由、账号、手账
│  ├─ media/             # SVG 字标与静态素材
│  └─ vendor/            # 本地 Three.js 等依赖
├─ server/
│  ├─ server.mjs         # 零框架 HTTP 服务：账号 / 库同步 / 曲库 / 音频代理 / 静态站
│  └─ qq-login-bridge.mjs# CDP 登录桥：读 QQ Cookie 并同步给 3300
├─ BuildApp/             # Android 壳工程、图标主稿、build.ps1
├─ Buildexe/             # Electron 工程（main / preload / 打包配置）
├─ sw.js                 # Service Worker：HTML 网络优先、CSS/JS 网络优先
└─ package.json
```

`database/`、`QQMusicApi/`、`dist/`、`install_package/`、签名文件均已在 `.gitignore` 中排除：数据库含账号与 SMTP 授权码，签名 keystore 更不能公开。

## 构建

### Android

```powershell
cd BuildApp
$env:PATH='C:\Program Files\Java\jdk-17\bin;C:\Windows\System32;C:\Windows;'+$env:PATH
.\build.ps1
```

脚本会复制站点到 `assets/www`，再走 `aapt2 compile/link` → `javac` → `d8` → 写入 APK → `zipalign` → `apksigner`，产物在 `BuildApp/output/`。

> `BuildApp/keystore/auramemo-release.jks` 不在仓库里。自己构建时请生成并长期保存，否则新 APK 无法覆盖安装旧版本。

### Windows

```powershell
cd Buildexe
npm install
npm run dist
```

electron-builder 输出到根目录 `dist/`：`AuraMemo-Setup-<version>.exe` 与 `AuraMemo-<version>-x64.exe`。

## 接口速览

同源接口都由 `server/server.mjs` 提供，前端只依赖这一层：

| 接口 | 方法 | 说明 |
| --- | --- | --- |
| `/api/health` | GET | 健康检查与版本 |
| `/api/auth/*` | POST/GET | 注册、激活、登录、登出、`me`、资料更新 |
| `/api/library` | GET/PUT | 收藏 / 歌单快照，单份上限 10 MB |
| `/api/state` | GET/PUT | 播放进度、主题、听歌设备聚合 |
| `/api/songs` | GET | 服务端曲库 |
| `/api/playlists/import` | POST | 第三方歌单导入 |
| `/api/qq/api/*` | ANY | 转发到 3300（剔除 host / cookie 等头） |
| `/api/audio/qq` | GET | QQ 音频同源代理：透传 Range，vkey 失效自动按 `mid` 换票重试 |

音频代理的约定：地址过期返回 `403 AUDIO_EXPIRED`，重新解析仍无地址返回 `403 AUDIO_NO_RIGHTS`（无版权 / 需要会员），上游故障才是 `502`。

## 数据与隐私

- 所有用户数据留在本地 `database/auramemo.db`，不上传到任何第三方；QQ Cookie 只存在 `QQMusicApi/data/`。
- 仓库不包含：数据库、QQ 登录配置、SMTP 授权码、APK 签名 keystore、安装包与 APK。
- `database/qq-browser-profile/` 里的 `LOG`、`000003.log` 是 Chromium LevelDB 数据，不是运行日志，删除会掉登录态。

## 已知限制

- 桌面端安装包停留在 1.1.20，与 APK 1.1.23 不同步；站点侧修复无需重打包。
- 无代码签名证书，Windows 首次运行有 SmartScreen 提示；安装到 `Program Files` 需要管理员权限。
- QQ 曲目受版权与会员策略限制，部分歌曲会返回 `AUDIO_NO_RIGHTS`。
- 未在真机上跑完整 UI 自动化，Android 侧以构建、签名校验与包内路径核对为主。

## 更新日志

逐版本记录见 **[CHANGELOG.md](CHANGELOG.md)**。近期重点：

- **1.1.23**：修复首页推荐「打开播放器但不播放」，播放器页复用完整查找链。
- **1.1.22**：歌单 / 收藏不再依赖过期临时地址，按 `songmid` 或「歌名 + 歌手」实时换票。
- **1.1.21**：安卓端改走 128k MP3 + 同源音频代理，修复 `code 4` 与双重超时提示。

## 致谢

- QQ 音乐接口桥：[jsososo/QQMusicApi](https://github.com/jsososo/QQMusicApi)（GPL-3.0，独立进程，未包含在本仓库）。
- 图标与视觉为项目自制；星核舞台基于 Three.js。

## License

代码以 [MIT](LICENSE) 发布。第三方依赖与 QQMusicApi 遵循其各自许可证。
